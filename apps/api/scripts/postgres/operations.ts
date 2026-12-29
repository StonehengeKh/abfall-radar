import assert from 'node:assert/strict';
import { koblenzDiscovery } from '@abfall-radar/data-providers/node';
import { registered } from '../../src/sources/agenda';
import { calendarKey } from '../../src/sources/calendars';
import { sourceConfig } from '../../src/sources/config';
import { latestDiscovery } from '../../src/sources/discovery';
import { headHints } from '../../src/sources/read-budget';
import { Busy, dueExit, runDue } from '../../src/sources/runner';
import { readHead, readHeads } from '../../src/sources/store';
import { maintain } from '../maintain';
import { migrate } from '../migrate';
import { startApi } from './api';
import { withCluster } from './cluster';
import { fixture, original, sourceFor } from './fixtures';

const trigger = { kind: 'schedule' as const, externalId: 'checks' };
const source = sourceFor();
const at = '2026-12-01T18:00:00Z';
const old = new Date('2031-02-01');
const check = async (address: string, code: number, status: string) => {
  assert.equal((await fetch(`${address}/health`)).status, 200);
  const r = await fetch(`${address}/ready`);
  assert.equal(r.status, code);
  assert.deepEqual(await r.json(), { ready: code === 200, status });
};
assert.throws(() => sourceConfig({ NODE_ENV: 'production', SOURCE_STORAGE: 'postgres' }));
await withCluster(async (db) => {
  const api = await startApi(at, { readUrl: db.readUrl });
  const probe = (code: number, status: string) => check(api.address, code, status);
  try {
    await probe(503, 'schema_or_role');
    await migrate(db.migration);
    await probe(503, 'no_usable_calendar');
    await db.migration.query(
      "UPDATE ar_source.migration SET checksum=repeat('0',64) WHERE version=3",
    );
    await probe(503, 'schema_or_role');
    const { migrations } = await import('../../src/sources/postgres');
    await db.migration.query('UPDATE ar_source.migration SET checksum=$1 WHERE version=3', [
      migrations[2].checksum,
    ]);
    await probe(503, 'no_usable_calendar');
    const config = {
      ...registered,
      policy: { ...registered.policy, refreshMs: 7200000 },
      watches: [],
      targets: [{ kind: 'area' as const, source }],
    };
    for (const hour of ['02', '04', '06', '08', '10', '12', '14', '16']) {
      const counts = await runDue(
        db.writer,
        fixture(`2026-12-01T${hour}:00:00Z`, original),
        'refresh',
        trigger,
        () => {},
        [config],
      );
      assert.equal(dueExit(counts), 0);
    }
    await probe(200, 'degraded');
    const expired = await startApi('2026-12-09T18:00Z', { readUrl: db.readUrl });
    try {
      await check(expired.address, 503, 'no_usable_calendar');
    } finally {
      await expired.close();
    }
    await db.admin.query('ALTER ROLE ar_source_reader NOLOGIN');
    await db.admin.query(
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename='ar_source_reader'",
    );
    await probe(503, 'storage_unavailable');
    await db.admin.query('ALTER ROLE ar_source_reader LOGIN');
    await probe(200, 'degraded');
    const snapshot = () => readHead(db.reader, calendarKey(source.area));
    const head = await snapshot();
    let reads = 0;
    const load = headHints(db.reader, {
      query: (pool, keys) => {
        reads++;
        return readHeads(pool, keys);
      },
    });
    const get = () => load(db.reader, calendarKey(source.area));
    const together = await Promise.all(Array.from({ length: 8 }, get));
    assert.equal(reads, 1);
    assert.deepEqual(together[0], head);
    assert.equal(await get(), together[0]);
    assert.equal(reads, 2);
    const wrong = { ...calendarKey(source.area), provider: 'other' };
    const [same, other] = await Promise.all([get(), load(db.reader, wrong)]);
    assert.equal(same, together[0]);
    assert.equal(other, undefined);
    assert.equal(reads, 3);
    await db.migration.query('REVOKE SELECT ON ar_source.observation FROM ar_source_reader');
    await probe(503, 'schema_or_role');
    const denied = await api.get('2027-02-12', '2027-02-12', 503);
    const error = await denied.json();
    assert(error && typeof error === 'object' && 'code' in error);
    assert.equal(error.code, 'STORAGE_UNAVAILABLE');
    assert.equal(denied.headers.get('retry-after'), '1');
    await db.migration.query('GRANT SELECT ON ar_source.observation TO ar_source_reader');
    await probe(200, 'degraded');
    await api.get('2027-02-12');
    const counts = async () =>
      (await db.reader.query('SELECT count(*)::int AS n FROM ar_source.observation')).rows[0].n;
    const preview = await maintain(db.reader, 90, false, old);
    assert.equal(preview.observations, 6);
    assert.equal(preview.completedPairs, 6);
    assert.equal(await counts(), 8);
    await assert.rejects(maintain(db.writer, 90, true, old), /permission denied/);
    await db.migration.query(`CREATE FUNCTION ar_source.interrupt() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'fixture interruption'; END; $$;
      CREATE TRIGGER interrupt BEFORE DELETE ON ar_source.refresh_run
      FOR EACH STATEMENT EXECUTE FUNCTION ar_source.interrupt()`);
    await assert.rejects(maintain(db.migration, 90, true, old), /fixture interruption/);
    assert.equal(await counts(), 8);
    await db.migration.query('DROP TRIGGER interrupt ON ar_source.refresh_run');
    assert.deepEqual(await maintain(db.migration, 90, true, old), { ...preview, apply: true });
    assert.equal(await counts(), 2);
    assert.deepEqual(await snapshot(), head);
    assert.deepEqual(await maintain(db.migration, 90, true, old), {
      ...preview,
      apply: true,
      observations: 0,
      completedPairs: 0,
    });
    assert.equal((await api.events('2027-02-12')).data.length, 1);
    const { moved } = await import('./fixtures');
    const changed = await runDue(db.writer, fixture(at, moved), 'refresh', trigger, () => {}, [
      config,
    ]);
    assert.equal(changed.published, 1);
    assert.notEqual((await get())?.generation, head?.generation);
    assert.equal((await api.events('2027-02-12')).data.length, 0);
    assert.equal((await api.events('2027-02-14')).data.length, 1);
    console.log(
      'PASS readiness, schema, empty, degraded, expired, reader outage and recovery, bounded maintenance, rollback and repeated apply',
    );
  } finally {
    await api.close();
  }

  const press = koblenzDiscovery.find((w) => w.id === 'press');
  assert(press);
  const config = { ...registered, targets: [], watches: [press] };
  const run = async (day: number, fail = false) => {
    const stamp = `2030-03-0${day}T08:00:00Z`;
    const result = await runDue(
      db.writer,
      {
        clock: { now: () => new Date(stamp) },
        fetch: async (input) => {
          const body =
            String(input) === press.url
              ? '<article><a href="/presse/2029-01-01-notice/">item</a></article>'
              : fail
                ? ''
                : 'news';
          return new Response(`<main>${body}</main>`, { headers: { 'content-type': 'text/html' } });
        },
      },
      'refresh',
      trigger,
      () => {},
      [config],
    );
    assert.equal(dueExit(result), fail ? 1 : 0);
    assert.equal(result.pendingReview, 1);
    assert.equal(result.advisory, fail ? 0 : 1);
    return (await latestDiscovery(db.reader, config.provider, press)).prior;
  };
  const initial = await run(1);
  assert.equal((await run(2))?.signature, initial?.signature);
  const interrupted = await run(3, true);
  assert.equal(interrupted?.resource.accepted?.checkedAt, '2030-03-02T08:00:00.000Z');
  assert(interrupted?.issues.some((i) => i.includes('human review required')));
  assert.equal((await run(4))?.signature, initial?.signature);
  // One issue per source or several, from different periods. Review evidence
  // is in discovery. Even its previous revisions survive deleting old counters.
  const second = { ...press, id: 'second' };
  const inspected = async (day: number, resolved: boolean) => {
    const stamp = `2030-04-0${day}T08:00:00Z`;
    const watches = [press, second].map((w) =>
      resolved ? { ...w, inspect: async () => ({ matched: [], issues: [], evidence: [] }) } : w,
    );
    const result = await runDue(
      db.writer,
      {
        clock: { now: () => new Date(stamp) },
        fetch: async () =>
          new Response(
            '<main><article><a href="/presse/2029-01-01-notice/">item</a></article><article><a href="/presse/2030-04-01-second/">new</a></article></main>',
            { headers: { 'content-type': 'text/html' } },
          ),
      },
      'refresh',
      trigger,
      () => {},
      [{ ...config, watches }],
    );
    assert.equal(result.advisory, resolved ? 0 : 2);
  };
  await inspected(1, false);
  await inspected(2, false);
  const evidence = async () =>
    (await db.reader.query('SELECT * FROM ar_source.discovery ORDER BY resource,generation')).rows;
  const prior = await evidence();
  const preview = await maintain(db.reader, 90, false, old);
  // The previously protected last December success plus four advisory-only pairs.
  assert.equal(preview.completedPairs, 5);
  assert.deepEqual(await evidence(), prior);
  // A concurrent runner cannot start while maintenance owns the sweep lock.
  const lock = await db.migration.connect();
  try {
    await lock.query('BEGIN');
    await lock.query('SELECT pg_advisory_xact_lock(174102,5)');
    await assert.rejects(inspected(3, false), Busy);
  } finally {
    await lock.query('ROLLBACK');
    lock.release();
  }
  assert.deepEqual(await maintain(db.migration, 90, true, old), { ...preview, apply: true });
  assert.deepEqual(await evidence(), prior);
  assert.equal((await maintain(db.migration, 90, true, old)).completedPairs, 0);
  await inspected(3, true);
  assert.equal((await maintain(db.migration, 90, true, old)).completedPairs, 1);
  assert.equal(
    (
      await db.reader.query(
        'SELECT * FROM ar_source.refresh_run WHERE counts @> \'{"failed":1}\'::jsonb',
      )
    ).rowCount,
    1,
  );
  assert.deepEqual(
    (await evidence()).filter((r) => r.attempted_at < new Date('2030-04-03')),
    prior,
  );
  console.log(
    'PASS advisory status, repeated review, failed verification, prior pending evidence, recovery',
  );
});
