import assert from 'node:assert/strict';
import { calendarKey, planCalendar, readCalendar } from '../../src/sources/calendars';
import { openPool } from '../../src/sources/postgres';
import { publish, readHead, StalePublication } from '../../src/sources/store';
import type { Cluster } from './cluster';
import { calendar, event, fixture, march, sourceFor } from './fixtures';

export const exerciseTransactions = async ({
  writer,
  reader,
  writeUrl,
  migration,
  admin,
}: Cluster) => {
  const source = sourceFor();
  const key = calendarKey(source.area);
  const second = openPool(writeUrl);
  const now = '2027-02-10T09:00:00Z';
  const file = (sequence: number) =>
    fixture(
      now,
      calendar(
        event('x', '2027-02-16', 'Altpapier', sequence),
        event('z', '2027-02-14', 'Gelber Sack'),
        march,
      ),
    );
  try {
    const late = await planCalendar(second, source, file(5));
    const next = await planCalendar(writer, source, file(6));
    await publish(writer, next);
    await assert.rejects(publish(second, late), StalePublication);
    const p = await planCalendar(writer, source, file(7));
    const q = await planCalendar(second, source, file(7));
    // Both contenders have completed parsing on exactly the same base.
    const results = await Promise.allSettled([publish(writer, p), publish(second, q)]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(
      results.filter((r) => r.status === 'rejected' && r.reason instanceof StalePublication).length,
      1,
    );
    assert.equal(
      (await publish(writer, await planCalendar(writer, source, file(7)))).changed,
      false,
    );
    const candidate = await planCalendar(writer, source, file(8));
    const before = await readHead(reader, key);
    const publications = async () =>
      (await reader.query('SELECT count(*) FROM ar_source.publication')).rows;
    const count = await publications();
    const install = async (body: string) => {
      await migration.query(`CREATE OR REPLACE FUNCTION ar_source.interrupt() RETURNS trigger LANGUAGE plpgsql AS
       $$ BEGIN ${body} RETURN NEW; END $$`);
    };
    await install("RAISE EXCEPTION 'fixture rollback';");
    await migration.query(
      'CREATE TRIGGER stop BEFORE INSERT ON ar_source.observation FOR EACH ROW EXECUTE FUNCTION ar_source.interrupt()',
    );
    await assert.rejects(publish(writer, candidate), /fixture rollback/);
    assert.deepEqual(await publications(), count);
    assert.deepEqual(await readHead(reader, key), before);
    await install('PERFORM pg_advisory_xact_lock(8271,99);');
    const barrier = await admin.connect();
    try {
      await barrier.query('SELECT pg_advisory_lock(8271,99)');
      const result = publish(second, candidate).then(
        () => false,
        () => true,
      );
      // Wait for this test connection to block inside the trigger, after the
      // first insert, before terminating its backend in our private cluster.
      const limit = Date.now() + 3000;
      let pid: number | undefined;
      while (!pid && Date.now() < limit) {
        const lock = await barrier.query<{ pid: number }>(
          "SELECT pid FROM pg_locks WHERE locktype='advisory' AND classid=8271 AND objid=99 AND NOT granted",
        );
        pid = lock.rows[0]?.pid;
      }
      assert(pid, 'writer did not reach publication barrier');
      assert.deepEqual(await readHead(reader, key), before);
      assert.deepEqual(await publications(), count);
      assert.equal(
        (await barrier.query('SELECT pg_terminate_backend($1) AS stopped', [pid])).rows[0].stopped,
        true,
      );
      assert.equal(await result, true);
    } finally {
      await barrier.query('SELECT pg_advisory_unlock_all()');
      barrier.release();
    }
    assert.deepEqual(await publications(), count);
    assert.deepEqual(await readHead(reader, key), before);
    await migration.query(
      'DROP TRIGGER stop ON ar_source.observation; DROP FUNCTION ar_source.interrupt()',
    );
    assert.equal((await publish(writer, candidate)).changed, true);
    assert.equal((await readHead(reader, key))?.generation, candidate.base + 1);
    console.log(
      'PASS competing sessions, late plan rejected, trigger rollback, in-flight reader, terminated writer, retry',
    );
  } finally {
    await second.end();
  }

  const prior = calendar(
    event('old', '2026-11-30', 'Gelber Sack'),
    event('o', '2026-12-29', 'Gelber Sack'),
  );
  const successor = calendar(
    event('old', '2026-12-01', 'Gelber Sack', 1),
    event('j', '2027-01-03'),
  );
  const range = { from: '2026-11-30', to: '2027-01-03' };
  const runtime = fixture(now, successor, prior);
  // Isolated area keys use the same registered fixture manifest. The test
  // narrows or overlaps its declared periods without changing the catalogue.
  for (const overlap of [false, true]) {
    const area = {
      ...source.area,
      serviceAreaId: overlap ? 'overlap' : 'gap',
      editions: source.area.editions.map((m, i) => ({
        ...m,
        serviceAreaId: overlap ? 'overlap' : 'gap',
        ...(i === 0
          ? { validTo: '2026-12-30' }
          : { validFrom: overlap ? '2026-12-15' : '2027-01-01' }),
      })),
    };
    const custom = { ...source, area };
    await publish(writer, await planCalendar(writer, custom, runtime));
    const result = await readCalendar(reader, custom, range, runtime.clock);
    assert.deepEqual(
      result.events.map((e) => e.date),
      ['2026-12-01', '2026-12-29', '2027-01-03'],
    );
    assert.equal(
      result.periods.some((p) => p.state === 'not_published'),
      !overlap,
    );
    const expired = await readCalendar(reader, custom, range, {
      now: () => new Date('2027-02-18T00:00Z'),
    });
    assert.equal(expired.events.length, 0);
    assert.equal(expired.periods[0]?.state, 'unavailable');
  }
  console.log('PASS cross-edition movement, overlap, gap, expiry');

  // A rolling endpoint keeps the same address for separate monthly editions.
  // Selection and admission use the declaration, never the URL as the key.
  const [old, newer] = source.area.editions;
  assert(old && newer);
  const rolling = {
    ...source,
    area: {
      ...source.area,
      serviceAreaId: 'rolling',
      editions: [
        { ...old, serviceAreaId: 'rolling', validFrom: '2026-12-01' },
        { ...newer, serviceAreaId: 'rolling', calendarUrl: old.calendarUrl, validTo: '2027-01-31' },
      ],
    },
  };
  const dec = fixture(now, 503, calendar(event('a', '2026-12-27')));
  const jan = fixture('2027-02-11T09:00:00Z', 503, calendar(event('b', '2027-01-04')));
  const first = await planCalendar(
    writer,
    rolling,
    dec,
    new Map([[old.editionId, { kind: 'annual' }]]),
  );
  await publish(writer, first);
  const next = await planCalendar(
    writer,
    rolling,
    jan,
    new Map([[newer.editionId, { kind: 'annual' }]]),
  );
  assert.deepEqual(next.resources[0], first.resources[0]);
  await publish(writer, next);
  const periods = await readCalendar(
    reader,
    rolling,
    { from: '2026-12-27', to: '2027-01-04' },
    jan.clock,
  );
  assert.deepEqual(
    periods.events.map((e) => e.date),
    ['2026-12-27', '2027-01-04'],
  );
  assert.deepEqual(
    periods.periods.map((p) => p.state),
    ['stale', 'fresh'],
  );
  console.log('PASS same URL, new month, distinct verification clocks');
};
