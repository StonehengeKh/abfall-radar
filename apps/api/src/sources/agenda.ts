import { declaredValidity } from '@abfall-radar/data-providers';
import {
  catalogueKey,
  type DiscoverySource,
  FRESH_TTL_MS,
} from '@abfall-radar/data-providers/node';
import type { Pool } from 'pg';
import { calendarRelease } from './calendar-release';
import { decodeCalendar } from './calendar-state';
import { type CalendarSource, planCalendar, projectCalendar } from './calendars';
import { householdCode, planHousehold, storedHousehold } from './household';
import { householdCoverage, keyFor, type Target } from './operations';
import {
  continuousThrough,
  eligibility,
  localDay,
  type RefreshPolicy,
  scheduleResult,
} from './policy';
import { registration } from './registration';
import { compareRelease, type Plan, type Resource, readHead, StalePublication } from './store';
import type { Attempt } from './transport';

export interface RefreshProvider {
  provider: string;
  city: string;
  policy: RefreshPolicy;
  watches: readonly DiscoverySource[];
  targets: readonly Target[];
}
export const registered: RefreshProvider = {
  provider: registration.provider,
  city: registration.household.definition.cityId,
  policy: registration.policy,
  watches: registration.watches,
  targets: [
    { kind: 'household' },
    ...registration.areas.map((area) => ({
      kind: 'area' as const,
      source: { area, mapping: registration.mapping },
    })),
  ],
};

const periods = (
  source: CalendarSource,
  state: ReturnType<typeof decodeCalendar>,
  resources: Resource[],
  now: Date,
) =>
  source.area.editions.length
    ? projectCalendar(source, state, resources, declaredValidity(source.area), now).periods
    : [];

export const projected = (target: Target, plan: Plan, now: Date) =>
  target.kind === 'household'
    ? householdCoverage(registration.household.definition.editions)
    : periods(target.source, decodeCalendar(target.source.area, plan.state), plan.resources, now);

export const activePolicy = (target: Target, policy: RefreshPolicy) =>
  target.kind === 'household' && policy.householdRefreshMs !== undefined
    ? { ...policy, refreshMs: policy.householdRefreshMs }
    : policy;

export const assess = async (pool: Pool, target: Target, policy: RefreshPolicy, now: Date) => {
  const key = keyFor(target);
  const head = await readHead(pool, key);
  const release = target.kind === 'area' ? calendarRelease(target.source, head) : undefined;
  const code = release?.code ?? householdCode();
  const status = compareRelease(head?.declaration, code);
  const today = localDay(now, policy.timeZone);
  const calendar = release ? periods(release.visible, release.state, release.resources, now) : [];
  const rules = !release && head ? storedHousehold(head).rules.editions : [];
  const age = head ? now.getTime() - Date.parse(head.completedAt) : Infinity;
  const verified = release
    ? calendar.filter((p) => p.state === 'fresh')
    : age >= 0 && age < FRESH_TTL_MS
      ? rules.filter((e) => e.verification === 'verified').map((e) => e.coverage)
      : [];
  const through = continuousThrough(today, verified);
  const resources = release?.resources ?? head?.resources ?? [];
  const ids =
    target.kind === 'area'
      ? target.source.area.editions.map((e) => e.editionId)
      : ['page', ...registration.household.definition.editions.map((e) => e.editionId)];
  const deadlines = ids.map((id) => {
    const item = resources.find((r) => r.id === id);
    return { id, ...eligibility(item, now, 'active', activePolicy(target, policy), false) };
  });
  return {
    target,
    key,
    head,
    resources,
    through,
    deadlines,
    code,
    status,
    coverage: release ? calendar : householdCoverage(rules),
  };
};
export type Assessment = Awaited<ReturnType<typeof assess>>;
export const isDue = ({ status, deadlines }: Assessment) =>
  status !== 'current' || deadlines.some((d) => d.due);

export const prepare = async (
  pool: Pool,
  a: Assessment,
  attempt: Attempt,
  policy: RefreshPolicy,
  matches: ReadonlySet<string> | undefined,
  conflicts: ReadonlySet<string>,
  embargoes: ReadonlyMap<string, string>,
  random: () => number,
) => {
  const { target, head, status, resources } = a;
  const due = new Set(a.deadlines.filter((d) => d.due).map((d) => d.id));
  // Rule attestations combine a page with independent tables. Recheck the
  // group together, honouring any embargo on one member. A skipped member
  // cannot provide new evidence for a combined verification.
  const held = new Map(
    resources
      .filter((r) => r.retryAt && Date.parse(r.retryAt) > attempt.clock.now().getTime())
      .map((r) => [r.url, r]),
  );
  const missing: string[] = [];
  let plan: Plan;
  if (target.kind === 'household') {
    const runtime = {
      clock: attempt.clock,
      fetch: ((input, init) =>
        held.has(String(input)) || embargoes.has(String(input))
          ? Promise.resolve(
              new Response(null, {
                status: 503,
                headers: { 'retry-after': embargoes.get(String(input)) ?? '' },
              }),
            )
          : attempt.fetch(input, init)) satisfies Attempt['fetch'],
    };
    plan = await planHousehold(pool, runtime);
  } else {
    for (const e of target.source.area.editions) {
      if (!due.has(e.editionId)) continue;
      if (
        conflicts.has(catalogueKey(e)) ||
        (matches &&
          !matches.has(catalogueKey(e)) &&
          !resources.some((r) => r.id === e.editionId && r.accepted))
      ) {
        missing.push(e.editionId);
        due.delete(e.editionId);
      }
    }
    // Never admit a newly configured location solely on an HTTP success.
    if (missing.length && !due.size) return { blocked: missing };
    // Declaration-only transitions may have no due bytes. Carry the
    // compatible resources through the same atomic publication path.
    plan = await planCalendar(
      pool,
      target.source,
      attempt,
      new Map([...due].map((id) => [id, { kind: 'annual' as const }])),
    );
  }
  if (plan.base !== (head?.generation ?? 0)) throw new StalePublication();
  plan.resources = plan.resources.map((r) => {
    if (target.kind === 'area' && !due.has(r.id)) return r;
    const old = resources.find((p) => p.id === r.id && p.url === r.url);
    if (target.kind === 'household' && held.has(r.url) && old) {
      const retained =
        status === 'current'
          ? old
          : {
              ...r,
              attemptedAt: old.attemptedAt,
              nextDue: old.nextDue,
              retryAt: old.retryAt,
              retryAfter: old.retryAfter,
            };
      return { ...retained, ...(r.checks ? { checks: r.checks } : {}) };
    }
    return scheduleResult(
      r,
      old,
      attempt.clock.now(),
      'active',
      activePolicy(target, policy),
      false,
      random,
      attempt.deadline(r.url) ?? embargoes.get(r.url),
    );
  });
  return { plan, blocked: missing.length ? missing : undefined };
};
