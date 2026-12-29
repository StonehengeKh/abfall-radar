import assert from 'node:assert/strict';
import { CollectionEventListResponseSchema as FrozenCalendar } from '../src/contract/baseline/ar-009/collection-events';
import { calendarKey, planCalendar, readCalendar } from '../src/sources/calendars';
import { inspectSource, runSource, selectTargets } from '../src/sources/operations';
import { headHints } from '../src/sources/read-budget';
import { publish, readHead, readHeads } from '../src/sources/store';
import { migrate } from './migrate';
import { startApi } from './postgres/api';
import { type Cluster, withCluster } from './postgres/cluster';
import { calendar, event, fixture, march, moved, original, sourceFor } from './postgres/fixtures';
import { exerciseHousehold } from './postgres/household';
import { exerciseTransactions } from './postgres/transactions';

const source = sourceFor();
const key = calendarKey(source.area);
const t1 = '2027-02-08T08:00:00Z';
const t2 = '2027-02-08T09:00:00Z';
const replay = '2027-02-09T08:00:00Z';
const feb12 = '2027-02-12',
  feb14 = '2027-02-14';
const wide = [feb12, '2027-03-05'] as const;
const only27 = new Map([['calendar-2027', { kind: 'annual' } as const]]);
const initialise = async ({ reader, migration, writer, readUrl }: Cluster) => {
  const server = await startApi(t1, { readUrl });
  try {
    await server.get(feb12, feb12, 503);
    await migrate(migration);
    await migrate(migration);
    assert.equal(await readHead(reader, key), undefined);
    await assert.rejects(migrate(reader), /schema owner/);
    await assert.rejects(migrate(writer), /schema owner/);
    await assert.rejects(reader.query('INSERT INTO ar_source.declaration DEFAULT VALUES'), {
      code: '42501',
    });
    await assert.rejects(writer.query('UPDATE ar_source.declaration SET revision=3'), {
      code: '42501',
    });
    await server.get(feb12, feb12, 503);
    for (const sql of [
      'DELETE FROM ar_source.publication',
      'INSERT INTO ar_source.discovery DEFAULT VALUES',
      'INSERT INTO ar_source.refresh_run DEFAULT VALUES',
      'INSERT INTO ar_source.observation DEFAULT VALUES',
      'UPDATE ar_source.migration SET version=2',
    ]) {
      await assert.rejects(reader.query(sql), { code: '42501' });
    }
    for (const sql of [
      'CREATE TABLE ar_source.wrong(id int)',
      'CREATE SCHEMA wrong',
      'DELETE FROM ar_source.observation',
      'DELETE FROM ar_source.discovery',
      'UPDATE ar_source.refresh_run SET phase=phase',
      'UPDATE ar_source.publication SET version=2',
      'INSERT INTO ar_source.migration DEFAULT VALUES',
    ]) {
      await assert.rejects(writer.query(sql), { code: '42501' });
    }
    await migration.query(
      "INSERT INTO ar_source.migration(version,checksum) VALUES(4,repeat('0',64))",
    );
    await server.get(feb12, feb12, 503);
    await assert.rejects(migrate(migration));
    await migration.query('DELETE FROM ar_source.migration WHERE version=4');
    const checksum = (
      await migration.query('SELECT checksum FROM ar_source.migration WHERE version=1')
    ).rows[0].checksum;
    await migration.query("UPDATE ar_source.migration SET checksum=repeat('0',64) WHERE version=1");
    await server.get(feb12, feb12, 503);
    await assert.rejects(migrate(migration));
    await migration.query('UPDATE ar_source.migration SET checksum=$1 WHERE version=1', [checksum]);
    // Simulate unavailable storage, then restore the grant without a restart.
    await migration.query('REVOKE SELECT ON ar_source.observation FROM ar_source_reader');
    const down = await server.get(feb12, feb12, 503);
    assert.doesNotMatch(await down.text(), /postgres|ar_source|reader|localhost|database/i);
    await migration.query('GRANT SELECT ON ar_source.observation TO ar_source_reader');
    const p = await planCalendar(writer, source, fixture(t1, original));
    assert.equal((await publish(writer, p)).version, 1);
    const answer = await server.events('2026-12-01', '2027-03-05');
    assert.deepEqual(
      answer.data.map((e) => e.date),
      ['2026-12-29', ...wide],
    );
    assert.equal(answer.meta.publication?.version, 1);
    const frozen = await fetch(
      server.address +
        '/api/v1/providers/koblenz-servicebetrieb/service-areas/koblenz-neuendorf/collection-events?from=2027-02-08&to=2027-05-09',
    );
    assert.equal(FrozenCalendar.parse(await frozen.json()).data.length, 2);
    console.log(
      'PASS migration, repeat, empty and incompatible DB, roles, first publication, December continuity',
    );
  } finally {
    await server.close();
  }
};

// Hold a real pre-commit SQL result across publication. Requests arriving
// after commit must not join that read, even while the old result is in
// transit. Repeat for a warm conditional lookup and a cold population.
const acrossPublication = async (
  reader: Cluster['reader'],
  commit: () => Promise<void>,
  warm: boolean,
) => {
  let unlock!: () => void;
  let signal!: () => void;
  const hold = new Promise<void>((resolve) => {
    unlock = resolve;
  });
  const dispatched = new Promise<void>((resolve) => {
    signal = resolve;
  });
  let block = false;
  const load = headHints(reader, {
    query: async (pool, keys) => {
      const response = await readHeads(pool, keys);
      if (block) {
        signal();
        await hold;
      }
      return response;
    },
  });
  const read = () => load(reader, key);
  const before = await readHead(reader, key);
  assert(before);
  if (warm) assert.deepEqual(await read(), before);
  block = true;
  const pending = read();
  await dispatched;
  try {
    await commit();
    block = false;
    const current = read();
    unlock();
    const prior = await pending;
    assert.deepEqual(prior, before);
    const result = await current;
    assert(result && result.generation > before.generation);
    assert.deepEqual(result, await readHead(reader, key));
    assert.equal(await read(), result);
  } finally {
    unlock();
  }
};

const verifyReplay = async ({ writer, reader, readUrl }: Cluster) => {
  const a = await startApi(t2, { readUrl });
  try {
    const first = await readHead(reader, key);
    assert.equal((await a.events(...wide)).data[0]?.date, feb12);
    const local = await startApi(t2, { local: original });
    try {
      assert.deepEqual(
        (await local.events(...wide)).meta.revisions,
        (await a.events(...wide)).meta.revisions,
      );
    } finally {
      await local.close();
    }
    const runtime = fixture(t2, moved);
    const dry = await planCalendar(reader, source, runtime, only27);
    assert.equal(dry.changes.find((c) => c.action === 'corrected')?.reason, `${feb12} -> ${feb14}`);
    assert.deepEqual(await readHead(reader, key), first);
    await acrossPublication(
      reader,
      async () => {
        assert.equal(
          (await publish(writer, await planCalendar(writer, source, runtime, only27))).version,
          2,
        );
      },
      false,
    );
    const next = await readHead(reader, key);
    assert.deepEqual(next?.resources[0], first?.resources[0]);
    assert.equal((await a.events(...wide)).data[0]?.date, feb14);
    const b = await startApi(replay, { readUrl });
    try {
      const late = await planCalendar(writer, source, fixture(replay, original), only27);
      assert.equal(late.resources.at(-1)?.reason, 'revision-regressed');
      assert.equal((await publish(writer, late)).version, 2);
      const head = await readHead(reader, key);
      assert.deepEqual(head?.resources.at(-1)?.accepted, next?.resources.at(-1)?.accepted);
      assert.equal(head?.acceptedAt, next?.acceptedAt);
      assert.deepEqual((await b.events(feb12)).data, []);
      const current = await b.events(feb14);
      assert.equal(current.meta.freshness, 'stale');
      assert.equal(current.meta.retrievedAt, new Date(t2).toISOString());
      assert.equal(current.data[0]?.date, feb14);
      assert.deepEqual(
        (await b.events('2027-02-09', '2027-05-10')).data.map((e) => e.date),
        [feb14, wide[1]],
      );
      assert.equal((await a.events(feb14)).data[0]?.date, feb14);
      const readAt = (iso: string) =>
        readCalendar(reader, source, { from: feb14, to: feb14 }, { now: () => new Date(iso) });
      assert.equal((await readAt('2027-02-15T09:00:00Z')).events.length, 1);
      assert.equal((await readAt('2027-02-15T09:00:00.001Z')).periods[0]?.state, 'invalid');
      console.log('PASS V across processes, stale and expiry, two readers, immutable dry run');
    } finally {
      await b.close();
    }
  } finally {
    await a.close();
  }
};

const refreshHistory = async ({ reader, writer, readUrl }: Cluster) => {
  let minute = 0;
  const time = () => new Date(Date.parse(replay) + 60000 * ++minute).toISOString();
  const run = async (body: string | number) => {
    const plan = await planCalendar(writer, source, fixture(time(), body), only27);
    return publish(writer, plan);
  };
  const resource = async () => (await readHead(reader, key))?.resources.at(-1);
  const lastAccepted = (await resource())?.accepted;
  for (const body of ['not a calendar', calendar(), 206, 304]) {
    const result = await run(body);
    assert.equal(result.version, 2);
    assert.deepEqual((await resource())?.accepted, lastAccepted);
    assert((await resource())?.pending);
  }
  const target = selectTargets([
    '--area',
    source.area.serviceAreaId,
    '--edition',
    'calendar-2027',
  ])[0];
  assert(target);
  const status = await inspectSource(reader, target, fixture(time(), moved).clock);
  const dry = await runSource(reader, target, fixture(time(), moved), 'check');
  assert.equal(dry.publication, null);
  assert.deepEqual(await inspectSource(reader, target, fixture(time(), moved).clock), status);
  const restore = await runSource(writer, target, fixture(time(), moved), 'refresh');
  assert.equal(restore.publication?.changed, false);
  assert.equal(restore.attention, false);
  const conditional = fixture(time(), 304);
  const headers: string[] = [];
  const validated = await planCalendar(
    writer,
    source,
    {
      ...conditional,
      fetch: async (url, init) => {
        headers.push(new Headers(init?.headers).get('if-none-match') ?? '');
        return conditional.fetch(url, init);
      },
    },
    only27,
  );
  assert.deepEqual(headers, ['"fixture"']);
  assert.equal((await publish(writer, validated)).version, 2);
  assert.equal((await resource())?.accepted?.checkedAt, validated.attemptedAt);
  assert.equal((await resource())?.accepted?.content, lastAccepted?.content);
  assert.equal((await run(moved)).version, 2);
  assert.equal(
    (await run(calendar(event('x', feb14, 'Altpapier', 1, undefined, 'CANCELLED'), march))).version,
    3,
  );
  const server = await startApi('2027-02-09T10:00:00Z', { readUrl });
  try {
    assert.deepEqual((await server.events(feb14)).data, []);
    assert.equal((await run(moved)).version, 3);
    assert.deepEqual((await server.events(feb14)).data, []);
    const confirmed = event('x', feb14, 'Altpapier', 2);
    assert.equal((await run(calendar(confirmed, march))).version, 4);
    assert.equal((await server.events(feb14)).data.length, 1);
    assert.equal((await run(calendar(march))).outcome, 'review');
    await server.get(feb14, feb14, 502);
    assert.equal((await server.events(wide[1])).data.length, 1);
    await run(calendar(confirmed, march));
    assert.equal((await run(calendar(event('x', feb12, 'Altpapier', 2), march))).outcome, 'review');
    await server.get(feb14, feb14, 502);
    await server.get(feb12, feb12, 502);
    assert.equal((await server.events(wide[1])).data.length, 1);
    assert.equal(
      (await run(calendar(event('x', feb14, 'Altpapier', 3), march))).outcome,
      'published',
    );
    assert.equal((await server.events(feb14)).data.length, 1);
    const oldCheck = (await resource())?.accepted?.coverageAt;
    const patch = new Map([['calendar-2027', { kind: 'patch' } as const]]);
    const add = await planCalendar(
      writer,
      source,
      fixture(time(), calendar(event('z', feb14, 'Gelber Sack'))),
      patch,
    );
    await publish(writer, add);
    assert.equal((await resource())?.accepted?.coverageAt, oldCheck);
    assert.deepEqual(
      (await server.events(...wide)).data.map((e) => e.date),
      [feb14, feb14, wide[1]],
    );
    const replacement = new Map([
      [
        'calendar-2027',
        {
          kind: 'replacement',
          period: { from: feb14, to: feb14 },
          types: ['paper'],
          revision: { sequence: 4, lastModified: undefined },
        } as const,
      ],
    ]);
    const remove = await planCalendar(writer, source, fixture(time(), calendar()), replacement);
    assert.equal(remove.changes.filter((c) => c.action === 'cancelled').length, 1);
    await acrossPublication(
      reader,
      async () => {
        await publish(writer, remove);
      },
      true,
    );
    const answer = await server.events(...wide);
    assert.deepEqual(
      answer.data.map((e) => e.date),
      [feb14, wide[1]],
    );
    assert.notEqual(answer.data[0]?.wasteType, 'paper');
    assert.equal((await run(moved)).outcome, 'review');
    assert.notEqual((await server.events(feb14)).data[0]?.wasteType, 'paper');
    console.log(
      'PASS rejected candidates, 304, status, check, cancellation, reinstatement, omission, dispute, positive patch, scoped empty replacement',
    );
  } finally {
    await server.close();
  }
};

await withCluster(async (db) => {
  await initialise(db);
  await verifyReplay(db);
  await refreshHistory(db);
  await exerciseTransactions(db);
  await exerciseHousehold(db);
});

await import('./postgres/upgrade');
await import('./postgres/releases');
await import('./postgres/batch');
await import('./postgres/scheduling');
await import('./postgres/operations');
await import('./postgres/reminder-load');
console.log('PASS mandatory PostgreSQL integration checks');
