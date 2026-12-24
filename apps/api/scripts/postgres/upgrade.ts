import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { calendarKey, planCalendar } from '../../src/sources/calendars';
import { planHousehold, readHousehold } from '../../src/sources/household';
import { migrations } from '../../src/sources/postgres';
import {
  checkSchema,
  digest,
  fingerprint,
  type Plan,
  publish,
  readHead,
  SchemaError,
} from '../../src/sources/store';
import { migrate } from '../migrate';
import { startApi } from './api';
import { withCluster } from './cluster';
import { fixture, moved, original, sourceFor } from './fixtures';

// Exercise the real historical DDL and row layout, including an accepted
// correction. Never create an empty 002 database and merely edit its history.
await withCluster(async (db) => {
  const { migration, writer, reader, readUrl } = db;
  const first = migrations[0];
  const sql = await readFile(new URL(`../../migrations/${first.file}`, import.meta.url), 'utf8');
  assert.equal(digest(sql), first.checksum);
  await migration.query(sql);
  await migration.query('INSERT INTO ar_source.migration(version,checksum) VALUES(1,$1)', [
    first.checksum,
  ]);
  const source = sourceFor();
  const key = calendarKey(source.area);
  const t1 = '2027-02-08T08:00:00Z';
  const t2 = '2027-02-08T09:00:00Z';
  const legacy = async (plan: Plan) => {
    const { provider, scope, completedAt, resources, state } = plan;
    const args = [provider, scope, plan.base + 1, completedAt];
    await writer.query(
      `INSERT INTO ar_source.publication(provider,scope,version,accepted_at,fingerprint,state,changes)
 VALUES($1,$2,$3,$4,$5,$6,$7)`,
      [
        ...args,
        fingerprint(state),
        JSON.stringify(state),
        JSON.stringify(plan.changes.filter((c) => c.action !== 'declaration')),
      ],
    );
    await writer.query(
      `INSERT INTO ar_source.observation(provider,scope,generation,version,attempted_at,completed_at,due_at,outcome,resources)
 VALUES($1,$2,$3,$3,$4,$4,$5,$6,$7)`,
      [
        ...args,
        resources[0]?.nextDue,
        scope === 'household' ? 'failed' : 'published',
        JSON.stringify(resources),
      ],
    );
  };
  await legacy(await planCalendar(writer, source, fixture(t1, original)));
  await legacy(await planCalendar(writer, source, fixture(t2, moved)));
  await legacy(await planHousehold(writer, fixture(t2, 503, 503)));
  const api = await startApi(t2, { readUrl });
  try {
    const history = async () =>
      (
        await reader.query(
          `SELECT to_jsonb(o) AS observation,to_jsonb(p) AS publication FROM ar_source.observation o JOIN ar_source.publication p USING(provider,scope,version) ORDER BY o.scope,o.generation`,
        )
      ).rows;
    const before = await history();
    assert.equal(before.length, 3);
    const observe = async () => {
      assert.deepEqual(
        (await api.events('2027-02-12', '2027-02-14')).data.map((e) => e.date),
        ['2027-02-14'],
      );
      assert.equal((await readHousehold(reader, fixture(t2, 503).clock)).editions.length, 2);
    };
    await observe();
    await assert.rejects(
      publish(writer, await planCalendar(writer, source, fixture(t2, original))),
      /migration/,
    );
    await assert.rejects(checkSchema(reader, false), SchemaError);
    await migration.query(`CREATE FUNCTION ar_source.interrupt() RETURNS trigger LANGUAGE plpgsql AS
  $$ BEGIN RAISE EXCEPTION 'fixture rollback'; END $$;
  CREATE TRIGGER stop BEFORE INSERT ON ar_source.migration FOR EACH ROW EXECUTE FUNCTION ar_source.interrupt()`);
    await assert.rejects(migrate(migration), /fixture rollback/);
    assert.equal(
      (await migration.query("SELECT to_regclass('ar_source.declaration') AS target")).rows[0]
        .target,
      null,
    );
    await observe();
    await migration.query('DROP TRIGGER stop ON ar_source.migration');
    const second = migrations[1];
    await migration.query(
      await readFile(new URL(`../../migrations/${second.file}`, import.meta.url), 'utf8'),
    );
    await migration.query('INSERT INTO ar_source.migration(version,checksum) VALUES(2,$1)', [
      second.checksum,
    ]);
    await assert.rejects(checkSchema(writer, true), SchemaError);
    await observe();
    assert.deepEqual(await history(), before);
    await migrate(migration);
    await migrate(migration);
    assert.deepEqual(await history(), before);
    await observe();
    const replay = await planCalendar(writer, source, fixture(t2, original));
    assert.equal((await publish(writer, replay)).version, 2);
    assert.equal((await readHead(reader, key))?.resources.at(-1)?.reason, 'revision-regressed');
    await observe();
    await migration.query('DROP TABLE ar_source.declaration');
    await api.get('2027-02-14', '2027-02-14', 503);
    await assert.rejects(migrate(migration));
    console.log(
      'PASS populated 001 to 002 to 003 upgrade, migration rollback, retry, bridge reads, V, missing 002 table',
    );
  } finally {
    await api.close();
  }
});
