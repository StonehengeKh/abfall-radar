import { declaredValidity } from '@abfall-radar/data-providers';
import { type Clock, FRESH_TTL_MS, STALE_IF_ERROR_MAX_MS } from '@abfall-radar/data-providers/node';
import type { Pool } from 'pg';
import { calendarKey, readCalendar } from './calendars';
import { localDay } from './policy';
import { registration } from './registration';
import { checkSchema, type HeadReader, readHead, SchemaError } from './store';

const unavailable = { ready: false, status: 'storage_unavailable' } as const;

// Probe indexed heads, not the history. Confirm one usable schedule through
// the production projection. Other scopes' freshness is a degradation signal,
// not a promise that every day in every schedule is available.
export const readiness = async (pool: Pool, clock: Clock, load: HeadReader = readHead) => {
  try {
    await checkSchema(pool, false);
    const areas = new Map(registration.areas.map((area) => [calendarKey(area).scope, area]));
    const now = clock.now();
    const { rows } = await pool.query<{ scope: string; healthy: boolean; candidate: boolean }>(
      `
      SELECT s.scope,
        o.outcome IN ('published','unchanged') AND o.version IS NOT NULL
          AND jsonb_array_length(o.resources)=s.expected AND
          (SELECT bool_and((r->'accepted'->>'coverageAt' > $3 AND r->'accepted'->>'coverageAt' <= $4) IS TRUE)
           FROM jsonb_array_elements(o.resources) r) AS healthy,
        o.version IS NOT NULL AND EXISTS (SELECT FROM jsonb_array_elements(o.resources) r
           WHERE r->'accepted'->>'coverageAt' BETWEEN $5 AND $4) AS candidate
      FROM unnest($2::text[], $6::integer[]) s(scope,expected)
      LEFT JOIN LATERAL (
        SELECT version,resources,outcome FROM ar_source.observation
        WHERE provider=$1 AND scope=s.scope ORDER BY generation DESC LIMIT 1
      ) o ON true ORDER BY healthy DESC NULLS LAST`,
      [
        registration.provider,
        [...areas.keys(), 'household'],
        new Date(now.getTime() - FRESH_TTL_MS).toISOString(),
        now.toISOString(),
        new Date(now.getTime() - STALE_IF_ERROR_MAX_MS).toISOString(),
        [...areas.values()]
          .map((area) => area.editions.length)
          .concat(1 + registration.household.definition.editions.length),
      ],
    );
    let degraded = rows.some((row) => !row.healthy);
    for (const row of rows) {
      const area = areas.get(row.scope);
      if (!area || !row.candidate) continue;
      try {
        const today = localDay(now, area.timeZone);
        const validity = declaredValidity(area);
        if (validity.to < today) continue;
        const result = await readCalendar(
          pool,
          { area, mapping: registration.mapping },
          { from: today > validity.from ? today : validity.from, to: validity.to },
          clock,
          load,
        );
        if (result.periods.some((p) => p.state === 'fresh' || p.state === 'stale'))
          return { ready: true, status: degraded ? 'degraded' : 'ready' };
        degraded = true;
      } catch (error) {
        if (error instanceof SchemaError || (error instanceof Error && 'code' in error))
          throw error;
        degraded = true;
      }
    }
    return { ready: false, status: 'no_usable_calendar' };
  } catch (error) {
    if (
      error instanceof SchemaError ||
      (error instanceof Error &&
        'code' in error &&
        ['42P01', '42501', '42703'].includes(String(error.code)))
    )
      return { ready: false, status: 'schema_or_role' };
    return unavailable;
  }
};
