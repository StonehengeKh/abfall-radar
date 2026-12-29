import { randomUUID } from 'node:crypto';
import { catalogueKey } from '@abfall-radar/data-providers/node';
import type { Pool, PoolClient } from 'pg';
import {
  type Assessment,
  assess,
  isDue,
  prepare,
  projected,
  type RefreshProvider,
  registered,
} from './agenda';
import type { Runtime } from './calendars';
import { discover, latestDiscovery, saveDiscovery } from './discovery';
import { sourceFailure } from './failure';
import { details, keyFor } from './operations';
import { eligibility, localDay, nextCheck, shortHorizon } from './policy';
import { checkSchema, fingerprint, publish, SchemaError } from './store';
import { transport } from './transport';

export type Mode = 'status' | 'check' | 'refresh';
export interface Trigger {
  kind: 'manual' | 'schedule' | 'local';
  externalId: string;
}
export type Emit = (item: Record<string, unknown>) => void;
export class Busy extends Error {}

interface RunnerLocks {
  publisher: boolean;
  schema: boolean;
}

// Pool eviction starts asynchronous teardown. Confirm each acquired lock's
// release on its owning session before another sweep can follow this one.
const unlock = async (client: PoolClient, held: RunnerLocks) => {
  const { rows } = await client.query<RunnerLocks>(
    `SELECT CASE WHEN $1 THEN pg_advisory_unlock_shared(174102,1) ELSE true END AS schema,
            CASE WHEN $2 THEN pg_advisory_unlock(174102,5) ELSE true END AS publisher`,
    [held.schema, held.publisher],
  );
  if (!rows[0]?.schema || !rows[0].publisher) throw Error('Lost runner lock ownership.');
};

// Session ownership across the sweep, never a transaction across HTTP.
// Direct PostgreSQL/session pooling only. A severed connection drops both
// locks. Publication independently fences generation, release and time.
export const exclusive = async <T>(pool: Pool, fn: (verify: () => Promise<void>) => Promise<T>) => {
  const client = await pool.connect();
  try {
    const { rows } = await client.query<RunnerLocks>(
      `SELECT pg_try_advisory_lock(174102,5) AS publisher,
              pg_try_advisory_lock_shared(174102,1) AS schema`,
    );
    const held = rows[0];
    if (!held) throw Error('Missing runner lock result.');
    let result: T;
    try {
      if (!held.publisher || !held.schema) throw new Busy();
      await checkSchema(pool, true);
      result = await fn(async () => {
        try {
          await client.query('SELECT 1');
        } catch {
          throw new SchemaError('Lost runner session.');
        }
      });
    } catch (error) {
      await unlock(client, held).catch(() => console.warn('Runner lock cleanup failed.'));
      throw error;
    }
    await unlock(client, held);
    return result;
  } finally {
    client.release(true);
  }
};
const empty = () => ({
  due: 0,
  notDue: 0,
  unchanged: 0,
  published: 0,
  pendingReview: 0,
  advisory: 0,
  failed: 0,
  overdue: 0,
  blocked: 0,
});
type Counts = ReturnType<typeof empty>;

export const dueExit = (counts: Counts) =>
  counts.failed ? 1 : counts.pendingReview > counts.advisory || counts.blocked ? 2 : 0;

const sweep = async (
  pool: Pool,
  config: RefreshProvider,
  runtime: Runtime,
  mode: Mode,
  counts: Counts,
  emit: Emit,
  verify: () => Promise<void>,
  random: () => number,
) => {
  const { provider, city, policy, targets, watches } = config;
  const now = runtime.clock.now(),
    today = localDay(now, policy.timeZone);
  const work: Assessment[] = [];
  const report = (row: Record<string, unknown>) => emit({ provider, city, ...row });
  const failure = (scope: string, error: unknown) => {
    const code = sourceFailure(error);
    counts.failed++;
    report({ scope, error: { code } });
  };
  for (const target of targets) {
    const key = keyFor(target);
    try {
      if (key.provider !== provider) throw Error('Incorrect registration.');
      work.push(await assess(pool, target, policy, now));
    } catch (error) {
      failure(key.scope, error);
    }
  }
  const short =
    work.length !== targets.length || work.some((a) => shortHorizon(today, a.through, policy));
  const registration = fingerprint(
    work.map((a) => [a.key.scope, a.code.revision, a.code.fingerprint]),
  );
  const shared = new Set(watches.filter((w) => w.unconditional).map((w) => w.url));
  const visited = new Set<string>();
  for (const a of work)
    if (a.target.kind === 'area')
      for (const e of a.target.source.area.editions) {
        const u = new URL(e.calendarUrl);
        const path = u.origin + u.pathname;
        if (visited.has(path)) shared.add(path);
        visited.add(path);
      }
  const attempt = transport(runtime, shared);
  const conflicts = new Set<string>();
  const embargoes = new Map<string, string>();
  const hold = (url: string, deadline?: string) => {
    if (deadline && Date.parse(deadline) > now.getTime() && deadline > (embargoes.get(url) ?? ''))
      embargoes.set(url, deadline);
  };
  for (const a of work) for (const r of a.resources) hold(r.url, r.retryAfter);
  let matches = watches.some((w) => w.catalogue) ? new Set<string>() : undefined;
  for (const watch of watches) {
    const scope = `discovery:${watch.id}`;
    try {
      const { prior, generation } = await latestDiscovery(pool, provider, watch);
      // A reviewed location that has never been admitted gets another
      // listing opportunity without increasing the normal daily cadence.
      const awaiting = (matched: readonly string[] | undefined) =>
        watch.catalogue &&
        work.some(
          (a) =>
            a.target.kind === 'area' &&
            (a.status === 'activate' || a.status === 'current') &&
            a.target.source.area.editions.some(
              (e) =>
                !a.resources.some((r) => r.id === e.editionId && r.accepted) &&
                !matched?.includes(catalogueKey(e)),
            ),
        );
      const prompt = awaiting(prior?.matched);
      const admissionPolicy = { ...policy, refreshMs: policy.admissionMs ?? policy.refreshMs };
      const decision = eligibility(
        prior?.resource,
        now,
        prompt ? 'active' : watch.cadence,
        prompt ? admissionPolicy : policy,
        short,
      );
      hold(watch.url, prior?.resource.retryAfter);
      const due =
        !embargoes.has(watch.url) &&
        (decision.due || (registration !== prior?.registration && !prior?.resource.retryAt));
      counts[due ? 'due' : 'notDue']++;
      if (decision.overdue) counts.overdue++;
      const checked = due && mode !== 'status';
      const result = checked
        ? await discover(watch, prior, registration, attempt(), policy, short, random)
        : prior;
      if (
        checked &&
        result?.resource.accepted &&
        !result.resource.retryAt &&
        awaiting(result.matched)
      ) {
        result.resource.nextDue = new Date(
          nextCheck(result.resource.accepted.checkedAt, 'active', admissionPolicy, false),
        ).toISOString();
      }
      if (checked && result && mode === 'refresh') {
        await verify();
        await saveDiscovery(pool, provider, generation, result);
      }
      for (const path of result?.conflicts ?? []) conflicts.add(path);
      const item = result?.resource;
      hold(watch.url, item?.retryAfter);
      if (watch.catalogue && result?.registration === registration)
        matches = new Set(result.matched);
      const pending = !!(item?.pending || result?.issues.length);
      const failed = item?.status === 'failed';
      const advisory = !!(watch.advisory && pending && !failed && !item?.pending);
      if (pending) counts.pendingReview++;
      if (advisory) counts.advisory++;
      if (failed) counts.failed++;
      if (checked && !failed && !item?.pending && prior?.signature === result?.signature)
        counts.unchanged++;
      report({
        scope,
        due,
        checked,
        overdue: decision.overdue,
        nextDue: embargoes.get(watch.url) ?? (checked ? item?.nextDue : decision.nextDue),
        resources: item ? details([item]) : [],
        matched: result?.matched.length ?? 0,
        advisory,
        issues: result?.issues ?? [],
        candidate: pending ? result?.signature : null,
        changed: checked && prior?.signature !== result?.signature,
      });
    } catch (error) {
      failure(scope, error);
    }
  }
  for (const a of work) {
    const {
      head,
      key: { scope },
      status,
    } = a;
    try {
      const due = isDue(a);
      counts[due ? 'due' : 'notDue']++;
      const overdue = a.deadlines.some((d) => d.overdue);
      if (overdue) counts.overdue++;
      const blocked = status === 'older-release' || status === 'revision-reused';
      const result =
        due && !blocked && mode !== 'status'
          ? await prepare(pool, a, attempt(), policy, matches, conflicts, embargoes, random)
          : undefined;
      const plan = result?.plan;
      const resources = plan?.resources ?? a.resources;
      const changed = plan
        ? plan.state !== null && fingerprint(plan.state) !== head?.fingerprint
        : false;
      let publication: Awaited<ReturnType<typeof publish>> | undefined;
      if (plan && mode === 'refresh') {
        await verify();
        publication = await publish(pool, plan);
        if (publication.changed) counts.published++;
      }
      const review =
        !!resources.some((r) => r.pending) || !!plan?.changes.some((c) => c.action === 'review');
      const failed = resources.some((r) => r.status === 'failed');
      if (review) counts.pendingReview++;
      if (failed) counts.failed++;
      if (blocked || result?.blocked || (!plan && status !== 'current')) counts.blocked++;
      const retrieved =
        !!plan &&
        (a.deadlines.some((d) => d.due && !result?.blocked?.includes(d.id)) ||
          a.target.kind === 'household');
      if (retrieved && !changed && !review && !failed) counts.unchanged++;
      report({
        scope,
        due,
        overdue,
        checked: retrieved,
        throughBefore: a.through,
        deadlines: a.deadlines,
        declaration: {
          status,
          active: head?.declaration?.revision ?? null,
          proposed: a.code.revision,
        },
        blocked: blocked
          ? status
          : result?.blocked
            ? { reason: 'awaiting unambiguous listing', editions: result.blocked }
            : null,
        lastChange: publication?.changed ? plan?.completedAt : (head?.acceptedAt ?? null),
        version: publication?.version ?? head?.version ?? null,
        publication,
        plannedChange: changed,
        resources: details(resources),
        coverage: plan ? projected(a.target, plan, runtime.clock.now()) : a.coverage,
        changes: plan?.changes,
      });
    } catch (error) {
      failure(scope, error);
    }
  }
};

export const runDue = async (
  pool: Pool,
  runtime: Runtime,
  mode: Mode,
  trigger: Trigger,
  emit: Emit,
  providers: readonly RefreshProvider[] = [registered],
  random: () => number = Math.random,
) => {
  const id = randomUUID(),
    counts = empty();
  const record = async (phase: 'started' | 'completed') => {
    await pool.query(
      `INSERT INTO ar_source.refresh_run(id,phase,trigger_kind,external_id,recorded_at,counts)
 VALUES($1,$2,$3,$4,$5,$6)`,
      [
        id,
        phase,
        trigger.kind,
        trigger.externalId,
        runtime.clock.now(),
        phase === 'started' ? null : counts,
      ],
    );
  };
  const run = async (verify: () => Promise<void>) => {
    emit({
      id,
      trigger,
      mode,
      enabled: mode === 'status' ? process.env.SOURCE_REFRESH_ENABLED === 'true' : true,
    });
    if (mode === 'refresh') await record('started');
    if (mode === 'status')
      emit({
        recent: (
          await pool.query(
            'SELECT * FROM ar_source.refresh_run ORDER BY recorded_at DESC,phase ASC LIMIT 12',
          )
        ).rows,
      });
    for (const provider of providers)
      await sweep(pool, provider, runtime, mode, counts, emit, verify, random);
    if (mode === 'refresh') {
      await verify();
      await record('completed');
    }
    emit({ id, summary: counts });
    return counts;
  };
  if (mode === 'refresh') return exclusive(pool, run);
  await checkSchema(pool, false);
  return run(async () => {});
};
