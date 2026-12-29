import assert from 'node:assert/strict';
import { types } from 'pg';
import { calendarKey, planCalendar } from '../../src/sources/calendars';
import { openPool } from '../../src/sources/postgres';
import { headHints } from '../../src/sources/read-budget';
import { registration } from '../../src/sources/registration';
import { publish, readHead, readHeads } from '../../src/sources/store';
import type { Cluster } from './cluster';
import { calendar, event, fixture, sourceFor } from './fixtures';

// Count the actual jsonb fields before parsing. Keep this parser local to
// the disposable reader, so even regressions returning unused state count.
export const verifyReadTraffic = async ({ readUrl, writer, reader }: Cluster) => {
  const meter = openPool(readUrl);
  let bytes = 0;
  let payloads = 0;
  meter.on('connect', (client) => {
    client.setTypeParser(types.builtins.JSONB, (raw: string): unknown => {
      bytes += Buffer.byteLength(raw);
      const value: unknown = JSON.parse(raw);
      if (value && typeof value === 'object' && 'state' in value && value.state) payloads++;
      return value;
    });
  });
  const calls: { bytes: number; payloads: number }[] = [];
  let onChange: (() => Promise<void>) | undefined;
  const load = headHints(meter, {
    query: async (pool, keys) => {
      bytes = 0;
      payloads = 0;
      const result = await readHeads(pool, keys);
      calls.push({ bytes, payloads });
      if (result.includes(null)) await onChange?.();
      return result;
    },
  });
  const source = sourceFor();
  const key = calendarKey(source.area);
  const keys = registration.areas.map(calendarKey).filter((k) => k.scope !== key.scope);
  // Put the changed scope outside the first payload slice.
  keys.push(key);
  const read = async () => {
    calls.length = 0;
    const results = await Promise.all(keys.map((k) => load(meter, k)));
    assert(results.every((h) => h?.state));
    return results;
  };
  const full = () => calls.reduce((n, c) => n + c.payloads, 0);
  try {
    const cold = await read();
    const total = calls.reduce((n, c) => n + c.bytes, 0);
    assert.equal(full(), keys.length);
    assert(total > 2_000_000);
    assert(calls.every((c) => c.payloads <= 6 && c.bytes < 1_000_000));
    const warm = await read();
    assert(warm.every((h, i) => h === cold[i]));
    assert.equal(calls.length, 1);
    assert.equal(full(), 0);
    assert(bytes < total / 100);
    // An unsuccessful check advances generation, not publication.
    const failed = await planCalendar(writer, source, fixture('2027-01-01T17:00:00Z', 503, 503));
    assert.equal((await publish(writer, failed)).changed, false);
    const rechecked = (await read()).at(-1);
    assert.equal(full(), 0);
    assert.deepEqual(rechecked, await readHead(reader, key));
    assert.equal(rechecked?.state, cold.at(-1)?.state);
    assert.notEqual(rechecked?.generation, cold.at(-1)?.generation);

    const change = async (day: string, revision: number) => {
      const update = await planCalendar(
        writer,
        source,
        fixture('2027-01-01T17:01:00Z', calendar(event('2027-0', day, 'Gelber Sack', revision))),
        new Map([['calendar-2027', { kind: 'patch' }]]),
      );
      assert((await publish(writer, update)).changed);
    };
    await change('2027-01-03', 1);
    // Commit another correction after the conditional SELECT, before the
    // payload SELECT. The latter must reconstruct a single, current head.
    let crossed = 0;
    onChange = async () => {
      crossed++;
      await change('2027-01-04', 2);
    };
    const corrected = await read();
    assert.equal(crossed, 1);
    assert.equal(corrected.at(-1)?.version, 3);
    assert.equal(full(), 1);
    assert(corrected.slice(0, -1).every((h, i) => h === cold[i]));
    assert.deepEqual(corrected.at(-1), await readHead(reader, key));
    assert.notEqual(corrected.at(-1)?.fingerprint, rechecked?.fingerprint);
    console.log(
      'PASS bounded cold payloads, idle-independent confirmation, metadata and one changed area',
    );
  } finally {
    await meter.end();
  }
};
