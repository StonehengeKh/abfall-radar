import type { Pool } from 'pg';
import { transaction } from '../src/sources/postgres';
import { checkSchema } from '../src/sources/store';

// One small transaction per invocation. Keep every transition, the last
// observation of each UTC day, and the later ordering witness for every
// edition. Never delete on the strength of the aggregate outcome alone.
const candidates = `
  SELECT a.provider,a.scope,a.generation FROM ar_source.observation a
  JOIN ar_source.observation b ON (b.provider,b.scope,b.generation)=(a.provider,a.scope,a.generation+1)
  WHERE a.outcome='unchanged' AND b.outcome='unchanged'
    AND a.version=b.version AND a.completed_at < $1
    AND (a.completed_at AT TIME ZONE 'UTC')::date=(b.completed_at AT TIME ZONE 'UTC')::date
    AND NOT EXISTS (SELECT FROM ar_source.declaration d
      WHERE (d.provider,d.scope,d.generation)=(a.provider,a.scope,a.generation))
    AND jsonb_array_length(a.resources)=jsonb_array_length(b.resources)
    AND NOT EXISTS (
      SELECT FROM jsonb_array_elements(a.resources) WITH ORDINALITY AS x(r,n)
      CROSS JOIN LATERAL (SELECT b.resources->(n::int-1) AS s) AS y
      WHERE (r->>'status'='unchanged' AND s->>'status'='unchanged'
        AND r->'pending'='null'::jsonb AND s->'pending'='null'::jsonb
        AND s->'accepted'->>'orderingAt'>=r->'accepted'->>'orderingAt'
        AND (r - ARRAY['attemptedAt','nextDue','accepted'])=(s - ARRAY['attemptedAt','nextDue','accepted'])
        AND ((r->'accepted') - ARRAY['orderingAt','checkedAt','coverageAt'])=
            ((s->'accepted') - ARRAY['orderingAt','checkedAt','coverageAt'])) IS NOT TRUE)
  ORDER BY a.provider,a.scope,a.generation LIMIT 1000`;
const runs = `
  SELECT c.id FROM ar_source.refresh_run c JOIN ar_source.refresh_run b USING(id)
  WHERE b.phase='started' AND c.phase='completed' AND c.recorded_at < $1
    -- Run rows only contain aggregate counters. Full review evidence has
    -- independent identity and permanent history in ar_source.discovery.
    AND c.counts @> '{"failed":0,"blocked":0,"published":0}'::jsonb
    AND (c.counts @> '{"pendingReview":0}'::jsonb OR
      (jsonb_typeof(c.counts->'advisory')='number' AND c.counts->'advisory'=c.counts->'pendingReview'))
    AND c.recorded_at < (SELECT max(recorded_at) FROM ar_source.refresh_run WHERE phase='completed')
  ORDER BY c.recorded_at,c.id LIMIT 1000`;

export const maintain = async (pool: Pool, days: number, apply: boolean, now = new Date()) => {
  if (!Number.isInteger(days) || days < 30 || days > 3650)
    throw Error('Retention must be 30–3650 days.');
  const cutoff = new Date(now.getTime() - days * 86400000);
  await checkSchema(pool, false);
  return transaction(pool, async (client) => {
    if (apply) {
      await client.query(
        'SELECT pg_advisory_xact_lock_shared(174102,1), pg_advisory_xact_lock(174102,5)',
      );
      await checkSchema(pool, false);
    } else await client.query('SET TRANSACTION READ ONLY');
    const observations = await client.query(
      apply
        ? `
      DELETE FROM ar_source.observation o USING (${candidates}) x
      WHERE (o.provider,o.scope,o.generation)=(x.provider,x.scope,x.generation)`
        : candidates,
      [cutoff],
    );
    const triggers = await client.query(
      apply ? `DELETE FROM ar_source.refresh_run WHERE id IN (${runs})` : runs,
      [cutoff],
    );
    return {
      apply,
      cutoff,
      observations: observations.rowCount,
      completedPairs: (triggers.rowCount ?? 0) / (apply ? 2 : 1),
    };
  });
};
