import assert from 'node:assert/strict';
import { KOBLENZ_HOUSEHOLD_EDITIONS } from '@abfall-radar/data-providers/node';
import { z } from 'zod';
import { HouseholdRulesSchema as FrozenHousehold } from '../../src/contract/baseline/ar-009-household-rules';
import { planHousehold, readHousehold } from '../../src/sources/household';
import { persistentReader } from '../../src/sources/reader';
import { publish } from '../../src/sources/store';
import { startApi } from './api';
import type { Cluster } from './cluster';

const responseSchema = z.object({ data: FrozenHousehold });
export const exerciseHousehold = async ({ writer, reader, readUrl }: Cluster) => {
  const now = '2026-12-23T09:00:00Z';
  const clock = { now: () => new Date(now) };
  const server = await startApi(now, { readUrl });
  const get = () =>
    fetch(`${server.address}/api/v1/providers/koblenz-servicebetrieb/household-rules`);
  try {
    assert.equal((await get()).status, 503);
    const offline = async () => new Response(null, { status: 503 });
    const first = await planHousehold(writer, { clock, fetch: offline });
    assert.equal((await publish(writer, first)).version, 1);
    const rules = await readHousehold(reader, clock);
    assert.deepEqual(
      rules.editions.map(({ checks: _checks, verification: _result, ...edition }) => edition),
      KOBLENZ_HOUSEHOLD_EDITIONS,
    );
    assert(
      rules.editions.every(
        (e) => e.announcementsReviewedThrough === '2026-09-23' && e.verification === 'unverified',
      ),
    );
    let stamp = Date.parse(now) + 6 * 3600000 - 1;
    const persistent = persistentReader(reader, { now: () => new Date(stamp) });
    assert.deepEqual(await persistent.householdRules(), rules);
    stamp++;
    await assert.rejects(persistent.householdRules(), { code: 'SOURCE_NOT_VERIFIED' });
    const response = await get();
    assert.equal(response.status, 200);
    const payload = await response.json();
    responseSchema.parse(payload);
    const mismatch = await planHousehold(writer, {
      clock,
      fetch: async () =>
        new Response('different image', { headers: { 'content-type': 'image/jpeg' } }),
    });
    assert.equal((await publish(writer, mismatch)).outcome, 'review');
    assert.equal(
      (await publish(writer, await planHousehold(writer, { clock, fetch: offline }))).version,
      1,
    );
    assert(
      (await readHousehold(reader, clock)).editions.every((e) => e.checks.table === 'changed'),
    );
    await assert.rejects(
      readHousehold(reader, { now: () => new Date('2026-12-23T15:00:00Z') }),
      /overdue/,
    );
    const beforeMidnight = '2027-01-03T22:30:00.000Z';
    await publish(
      writer,
      await planHousehold(writer, {
        clock: { now: () => new Date(beforeMidnight) },
        fetch: offline,
      }),
    );
    const afterMidnight = await startApi('2027-01-03T23:30:00Z', { readUrl });
    try {
      const rollover = await fetch(
        `${afterMidnight.address}/api/v1/providers/koblenz-servicebetrieb/household-rules`,
      );
      assert.equal(rollover.status, 200);
      const projected = responseSchema.parse(await rollover.json()).data;
      assert.equal(projected.revision, '2027.1');
      assert.equal(projected.checkedAt, beforeMidnight);
    } finally {
      await afterMidnight.close();
    }
    console.log(
      'PASS household provenance, approved review date, mismatch persists through outage, overdue checks',
    );
  } finally {
    await server.close();
  }
};
