import {
  DiscoveryProblem,
  type DiscoverySource,
  readBoundedText,
} from '@abfall-radar/data-providers/node';
import type { Pool } from 'pg';
import { z } from 'zod';
import { type RefreshPolicy, scheduleResult } from './policy';
import { checked, observeDownload } from './retrieval';
import { fingerprint, ResourceSchema, StalePublication } from './store';
import type { Attempt } from './transport';

const observed = z.strictObject({
  resource: ResourceSchema,
  projection: z.array(z.string().max(4096)).max(1000),
  matched: z.array(z.string().max(4096)).max(4000),
  conflicts: z.array(z.string().max(4096)).max(4000),
  issues: z.array(z.string().max(4096)).max(5000),
  signature: z.string().nullable(),
  registration: z.string(),
});
type Observation = z.infer<typeof observed>;
export const latestDiscovery = async (pool: Pool, provider: string, source: DiscoverySource) => {
  const { rows } = await pool.query<{ generation: number; result: unknown }>(
    'SELECT generation,result FROM ar_source.discovery WHERE provider=$1 AND resource=$2 ORDER BY generation DESC LIMIT 1',
    [provider, source.id],
  );
  const row = rows[0];
  const prior = row ? observed.parse(row.result) : undefined;
  if (prior && prior.resource.id !== source.id) throw Error('Mismatched discovery identity.');
  return {
    generation: row?.generation ?? 0,
    prior: prior?.resource.url === source.url ? prior : undefined,
  };
};
export const saveDiscovery = async (
  pool: Pool,
  provider: string,
  generation: number,
  result: Observation,
) => {
  const { id, attemptedAt, nextDue } = result.resource;
  const insert = await pool.query(
    `INSERT INTO ar_source.discovery(provider,resource,generation,attempted_at,due_at,result)
 VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
    [provider, id, generation + 1, attemptedAt, nextDue, JSON.stringify(observed.parse(result))],
  );
  if (!insert.rowCount) throw new StalePublication();
};
const read = async (r: Response, media: string) => {
  if (
    r.status !== 200 ||
    r.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== media
  ) {
    await r.body?.cancel();
    if (r.status === 429 || r.status >= 500) throw Error('unavailable');
    throw new DiscoveryProblem(`unexpected status or media (${r.status}, expected ${media})`);
  }
  return readBoundedText(r);
};

export const discover = async (
  source: DiscoverySource,
  prior: Observation | undefined,
  registration: string,
  runtime: Attempt,
  policy: RefreshPolicy,
  short: boolean,
  random: () => number,
): Promise<Observation> => {
  const { id, url, cadence } = source;
  const at = runtime.clock.now().toISOString();
  const prev = prior?.resource;
  const applicable =
    !source.unconditional &&
    prior?.registration === registration &&
    prev?.accepted &&
    !prev.pending &&
    prev.status !== 'failed'
      ? prev.accepted
      : undefined;
  const download = observeDownload(runtime.fetch, applicable);
  const base = [id, url, prev, at, 0] as const;
  let result: Observation;
  try {
    const response = await download.fetch(url);
    // A 304 saves parsing of this document only. Each listing page and
    // outstanding notice still has its own bytes, as do the calendar files.
    const projection =
      response.status === 304 && applicable && prior
        ? prior.projection
        : source.parse(await read(response, 'text/html'));
    const representation = download.representation();
    if (!representation) throw new DiscoveryProblem('missing representation');
    const {
      matched,
      conflicts = [],
      incomplete,
      issues,
      evidence,
    } = await source.inspect(
      projection,
      async (target, media) => {
        const u = new URL(target);
        if (
          u.origin !== new URL(url).origin ||
          u.protocol !== 'https:' ||
          u.username ||
          u.password ||
          u.hash
        )
          throw new DiscoveryProblem('invalid discovery child');
        return read(await runtime.fetch(u), media);
      },
      prior?.issues,
      prior?.projection,
    );
    const resource = checked(
      ...base,
      incomplete
        ? {
            failure: 'incomplete discovery children',
            review: false,
            observed: representation.content,
          }
        : {
            representation,
            completed: runtime.clock.now().toISOString(),
          },
    );
    // A valid index may mention a release we cannot admit. Checking the
    // index never verifies its links or advances a child verification date.
    result = {
      resource,
      registration,
      projection: incomplete ? (prior?.projection ?? []) : projection,
      matched,
      conflicts: [
        ...new Set([...conflicts, ...(prior?.conflicts ?? []).filter((k) => !matched.includes(k))]),
      ],
      issues,
      signature: fingerprint({ matched, conflicts, issues, evidence }),
    };
  } catch (error) {
    const review = error instanceof DiscoveryProblem;
    const observed = download.representation()?.content ?? null;
    const failure = review ? error.message : 'discovery request failed';
    const resource = checked(...base, { failure, review, observed });
    result = {
      resource,
      registration,
      projection: prior?.projection ?? [],
      matched: [],
      conflicts: prior?.conflicts ?? [],
      issues: prior?.issues ?? [],
      signature: review ? fingerprint({ failure, observed }) : (prior?.signature ?? null),
    };
  }
  result.resource = scheduleResult(
    result.resource,
    prev,
    runtime.clock.now(),
    cadence,
    policy,
    short,
    random,
    runtime.deadline(),
  );
  return result;
};
