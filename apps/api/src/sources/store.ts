import { createHash } from 'node:crypto';
import { HouseholdRuleChecksSchema } from '@abfall-radar/domain';
import type { Pool } from 'pg';
import { z } from 'zod';
import { expectedHistory, transaction } from './postgres';

export const digest = (data: string) => createHash('sha256').update(data).digest('hex');
// PostgreSQL jsonb does not preserve key order. Arrays have domain-defined order.
export const fingerprint = (value: unknown) =>
  digest(
    JSON.stringify(value, (_key, v: unknown) =>
      v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
        : v,
    ),
  );

const hash = z.string().regex(/^[0-9a-f]{64}$/);
const instant = z.iso.datetime();
const accepted = z.strictObject({
  content: hash,
  target: hash,
  etag: z.string().max(512).nullable(),
  modified: z.string().max(128).nullable(),
  checkedAt: instant,
  orderingAt: instant,
  // A positive patch can advance knowledge without reverifying the rest of a document.
  coverageAt: instant,
  whole: z.boolean(),
});
export const ResourceSchema = z.strictObject({
  id: z.string().min(1),
  url: z.url(),
  attemptedAt: instant,
  nextDue: instant,
  status: z.enum(['accepted', 'unchanged', 'failed', 'review']),
  reason: z.string().min(1),
  observed: hash.nullable(),
  accepted: accepted.nullable(),
  pending: z.string().nullable(),
  checks: HouseholdRuleChecksSchema.optional(),
  failures: z.int().nonnegative().optional(),
  retryAt: instant.optional(),
  retryAfter: instant.optional(),
});
export type Resource = z.infer<typeof ResourceSchema>;
export interface Scope {
  provider: string;
  scope: string;
}
export interface Change {
  action: 'declaration' | 'added' | 'corrected' | 'cancelled' | 'preserved' | 'review' | 'verified';
  subject: string;
  reason: string;
}
const declaration = z.strictObject({
  revision: z.int().positive(),
  fingerprint: hash,
  definition: z.record(z.string(), z.unknown()),
});
export type Declaration = z.infer<typeof declaration>;
export const reviewed = (revision: number, definition: Declaration['definition']): Declaration => ({
  revision,
  definition,
  fingerprint: fingerprint(definition),
});

export class DeclarationConflict extends Error {
  constructor(readonly problem: 'older-release' | 'revision-reused' | 'invalid-declaration') {
    super(problem);
  }
}
export const compareRelease = (
  active: Pick<Declaration, 'revision' | 'fingerprint'> | null | undefined,
  code: Declaration,
) => {
  if (!active || code.revision > active.revision) return 'activate';
  if (code.revision < active.revision) return 'older-release';
  return code.fingerprint === active.fingerprint ? 'current' : 'revision-reused';
};
export const requireRelease = (active: Parameters<typeof compareRelease>[0], code: Declaration) => {
  const result = compareRelease(active, code);
  if (result === 'older-release' || result === 'revision-reused')
    throw new DeclarationConflict(result);
  return result === 'activate';
};
export interface Plan extends Scope {
  declaration: Declaration;
  base: number;
  attemptedAt: string;
  completedAt: string;
  resources: Resource[];
  state: unknown;
  changes: Change[];
}
const rowSchema = z.strictObject({
  declaration: declaration.extend({ generation: z.int().positive() }).nullable(),
  generation: z.number().int().positive(),
  version: z.number().int().positive().nullable(),
  completedAt: instant,
  acceptedAt: instant.nullable(),
  fingerprint: hash.nullable(),
  state: z.unknown(),
  resources: z.array(ResourceSchema).min(1),
});
export type Head = z.infer<typeof rowSchema>;

const historyQuery =
  "SELECT array_agg(version::text || ':' || checksum ORDER BY version) FROM ar_source.migration";
export class SchemaError extends Error {}
const verifyHistory = (history: unknown, legacy = false, reader = false) => {
  const expected = legacy
    ? expectedHistory.slice(0, 1)
    : reader && Array.isArray(history) && history.length === 2
      ? expectedHistory.slice(0, 2)
      : expectedHistory;
  if (
    !Array.isArray(history) ||
    history.length !== expected.length ||
    expected.some((entry, i) => entry !== history[i])
  )
    throw new SchemaError('Source schema requires migration.');
};
export const checkSchema = async (pool: Pool, write: boolean) => {
  // Diagnose an old schema before resolving privileges on a missing relation.
  verifyHistory(
    (await pool.query<{ history: unknown }>(`SELECT (${historyQuery}) AS history`)).rows[0]
      ?.history,
  );
  const { rows } = await pool.query<{ history: unknown; allowed: boolean }>(
    `SELECT (${historyQuery}) AS history,
 bool_and(has_table_privilege(name,'SELECT') AND (NOT $1::boolean OR has_table_privilege(name,'INSERT'))) AS allowed
 FROM unnest(ARRAY['ar_source.observation','ar_source.publication','ar_source.declaration','ar_source.discovery','ar_source.refresh_run']) AS name`,
    [write],
  );
  verifyHistory(rows[0]?.history);
  if (!rows[0]?.allowed) throw new SchemaError('Missing source privileges.');
};

// One SQL statement sees a single committed MVCC snapshot. Even a missing
// scope checks the migration level before the reader accepts an empty result.
export type HeadReader = (pool: Pool, key: Scope) => Promise<Head | undefined>;
interface Lookup {
  key: Scope;
  previous: Head | undefined;
  checkOnly?: boolean;
}

export const readHead: HeadReader = async (pool, key) => {
  const [decode] = await readHeads(pool, [{ key, previous: undefined }]);
  if (!decode) throw Error('Missing source result.');
  return decode();
};

// Decode each result independently so malformed stored evidence in one area
// cannot poison the entire batch. WITH ORDINALITY keeps the lookup order.
// A null decoder means the caller requested a conditional check and must
// schedule a payload read. A missing scope has a decoder returning undefined.
export const readHeads = async (pool: Pool, lookups: readonly Lookup[]) => {
  // A bridge reader can run before migration 002. Only an exact 001
  // history may take that route. Missing relations on 002 fail closed.
  const query = (legacy: boolean) =>
    pool.query<{ history: unknown; head: unknown }>(
      `
 SELECT (${historyQuery}) AS history,
   (SELECT CASE WHEN o.generation=q.gen AND p.fingerprint=q.hash AND o.completed_at=q.completed
    THEN to_jsonb('unchanged'::text)
    WHEN q.check_only AND p.fingerprint IS DISTINCT FROM q.hash THEN to_jsonb('changed'::text)
    ELSE jsonb_build_object(
      'declaration',${
        legacy
          ? 'NULL::jsonb'
          : `(SELECT jsonb_build_object(
        'generation',generation,'revision',revision,'fingerprint',fingerprint,'definition',definition)
        FROM ar_source.declaration WHERE provider=q.provider AND scope=q.scope ORDER BY generation DESC LIMIT 1)`
      },
      'generation',o.generation,'version',o.version,'resources',o.resources,
      'completedAt',to_char(o.completed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'acceptedAt',to_char(p.accepted_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'fingerprint',p.fingerprint,
      'state',CASE WHEN p.fingerprint=q.hash THEN NULL ELSE p.state END) END
    FROM ar_source.observation o LEFT JOIN ar_source.publication p USING(provider,scope,version)
    WHERE o.provider=q.provider AND o.scope=q.scope ORDER BY generation DESC LIMIT 1) AS head
    FROM unnest($1::text[], $2::text[], $3::bigint[], $4::text[], $5::timestamptz[], $6::boolean[])
      WITH ORDINALITY AS q(provider,scope,gen,hash,completed,check_only,position)
    ORDER BY q.position`,
      [
        lookups.map(({ key }) => key.provider),
        lookups.map(({ key }) => key.scope),
        lookups.map(({ previous }) => (legacy ? null : previous?.generation)),
        lookups.map(({ previous }) => previous?.fingerprint),
        lookups.map(({ previous }) => previous?.completedAt),
        lookups.map(({ checkOnly }) => checkOnly ?? false),
      ],
    );
  let legacy = false;
  const { rows } = await query(false).catch((error: unknown) => {
    if (!(error instanceof Error && 'code' in error && error.code === '42P01')) throw error;
    legacy = true;
    return query(true);
  });
  const row = rows[0];
  if (!row || rows.length !== lookups.length) throw Error('No schema.');
  verifyHistory(row.history, legacy, true);
  return rows.map((result, index) =>
    result.head === 'changed' ? null : () => decodeHead(result.head, lookups[index]?.previous),
  );
};

const decodeHead = (value: unknown, previous?: Head): Head | undefined => {
  if (value === null) return undefined;
  // Observations are append-only. Every change (including declaration
  // activation or a failed check) inserts a new generation in the same commit.
  if (previous && value === 'unchanged') return previous;
  const head = rowSchema.parse(value);
  // A new check or activation can change every observation field while
  // retaining the immutable publication. Verify the assembled head as usual.
  if (head.state === null && head.fingerprint && head.fingerprint === previous?.fingerprint)
    head.state = previous.state;
  if (
    (head.declaration &&
      (head.declaration.generation > head.generation ||
        head.declaration.fingerprint !== fingerprint(head.declaration.definition))) ||
    new Set(head.resources.map((r) => r.id)).size !== head.resources.length ||
    head.resources.some(
      (r) =>
        Date.parse(r.attemptedAt) > Date.parse(head.completedAt) ||
        (r.accepted &&
          (Date.parse(r.accepted.checkedAt) > Date.parse(head.completedAt) ||
            Date.parse(r.accepted.coverageAt) > Date.parse(r.accepted.checkedAt) ||
            Date.parse(r.accepted.checkedAt) > Date.parse(r.accepted.orderingAt))) ||
        ((r.status === 'accepted' || r.status === 'unchanged') &&
          (!r.accepted || r.observed !== r.accepted.content)),
    ) ||
    (head.version === null
      ? head.state !== null
      : !head.state || !head.acceptedAt || fingerprint(head.state) !== head.fingerprint)
  )
    throw Error('Invalid source history.');
  return head;
};

// Only on first re-attestation after withdrawal or material invalidation.
// Keep the clock floor, never the old validator, bytes or verification.
export const lastOrderingAt = async (pool: Pool, key: Scope, id: string, base: number) => {
  const { rows } = await pool.query<{ stamp: unknown }>(
    `SELECT r->'accepted'->>'orderingAt' AS stamp
 FROM ar_source.observation o CROSS JOIN LATERAL jsonb_array_elements(o.resources) r
 WHERE o.provider=$1 AND o.scope=$2 AND o.generation<=$3 AND r->>'id'=$4
 AND r->'accepted'->>'orderingAt' IS NOT NULL
 ORDER BY o.generation DESC LIMIT 1`,
    [key.provider, key.scope, base, id],
  );
  return instant.parse(rows[0]?.stamp);
};

export const outcomeOf = (plan: Plan, changed: boolean) =>
  plan.resources.some((r) => r.pending !== null) || plan.changes.some((c) => c.action === 'review')
    ? 'review'
    : plan.resources.some((r) => r.status === 'failed')
      ? 'failed'
      : changed
        ? 'published'
        : 'unchanged';

export class StalePublication extends Error {
  constructor() {
    super('Source scope advanced. Discard this plan and retrieve again.');
  }
}

/** No lock during HTTP, parsing, verification or dry runs. Every writer uses
 * the same transaction key, including for the first publication of an area.
 * An observation changes the base even when its semantic version did not move. */
export const publish = async (pool: Pool, plan: Plan) => {
  const { provider, scope, attemptedAt, completedAt, resources } = plan;
  const code = declaration.parse(plan.declaration);
  if (fingerprint(code.definition) !== code.fingerprint)
    throw new DeclarationConflict('invalid-declaration');
  const state = JSON.stringify(plan.state);
  const identity = plan.state === null ? null : fingerprint(plan.state);
  const next = resources.map((r) => ResourceSchema.parse(r).nextDue).sort()[0];
  if (!next || new Set(resources.map((r) => r.id)).size !== resources.length)
    throw Error('Invalid resource set.');
  return transaction(pool, async (client) => {
    // No migration may cross publication, including one prepared before a deploy.
    try {
      await client.query('SELECT pg_advisory_xact_lock_shared(174102,1)');
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === '55P03')
        throw new SchemaError('Migration in progress.');
      throw error;
    }
    const schema = await client.query<{ history: unknown }>(`SELECT (${historyQuery}) AS history`);
    verifyHistory(schema.rows[0]?.history);
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      JSON.stringify([provider, scope]),
    ]);
    const current = await client.query<{
      generation: number;
      version: number | null;
      fingerprint: string | null;
      time: Date;
    }>(
      `
     SELECT o.generation,o.version,p.fingerprint,o.completed_at AS time
     FROM ar_source.observation o LEFT JOIN ar_source.publication p USING(provider,scope,version)
     WHERE o.provider=$1 AND o.scope=$2 ORDER BY generation DESC LIMIT 1`,
      [provider, scope],
    );
    const previous = current.rows[0];
    if (
      plan.base !== (previous?.generation ?? 0) ||
      (previous && previous.time.getTime() > Date.parse(attemptedAt))
    )
      throw new StalePublication();
    const active = await client.query<{ revision: number; fingerprint: string }>(
      `SELECT revision,fingerprint FROM ar_source.declaration
      WHERE provider=$1 AND scope=$2 ORDER BY generation DESC LIMIT 1`,
      [provider, scope],
    );
    const activate = requireRelease(active.rows[0], code);
    let version = previous?.version ?? null;
    const changed = identity !== (previous?.fingerprint ?? null);
    if (changed) {
      if (!identity) throw Error('Cannot remove an accepted state.');
      version = (version ?? 0) + 1;
      await client.query(
        `INSERT INTO ar_source.publication(provider,scope,version,accepted_at,fingerprint,state,changes)
       VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [provider, scope, version, completedAt, identity, state, JSON.stringify(plan.changes)],
      );
    }
    const outcome = outcomeOf(plan, changed);
    await client.query(
      `INSERT INTO ar_source.observation(provider,scope,generation,version,attempted_at,completed_at,due_at,outcome,resources)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        provider,
        scope,
        plan.base + 1,
        version,
        attemptedAt,
        completedAt,
        next,
        outcome,
        JSON.stringify(resources),
      ],
    );
    if (activate)
      await client.query(
        `INSERT INTO ar_source.declaration(provider,scope,revision,generation,fingerprint,definition,reason)
     VALUES($1,$2,$3,$4,$5,$6,'declaration')`,
        [
          provider,
          scope,
          code.revision,
          plan.base + 1,
          code.fingerprint,
          JSON.stringify(code.definition),
        ],
      );
    return { generation: plan.base + 1, version, changed, outcome };
  });
};
