import assert from 'node:assert/strict';
import { koblenzServiceAreas } from '@abfall-radar/data-providers/node';
import { migrate } from '../migrate';
import { child } from './child';
import { withCluster } from './cluster';

const scopes = ['household', ...koblenzServiceAreas.map((a) => `area:${a.serviceAreaId}`)];
assert.equal(scopes.length, 35);
assert.equal(koblenzServiceAreas.flatMap((a) => a.editions).length, 68);
const provider = 'koblenz-servicebetrieb';

await withCluster(async (db) => {
  await migrate(db.migration);
  const command = (name: string) => child(db, 'batch', 'sources', name, '--all');
  const rows = async () =>
    (
      await db.reader.query(
        'SELECT * FROM ar_source.observation ORDER BY provider,scope,generation',
      )
    ).rows;
  for (const indexes of [[23], [0], [34], [0, 17, 34], scopes.map((_, i) => i), []]) {
    const bad = scopes.filter((_, i) => indexes.includes(i));
    // The owner injects an individually unreadable observation. No upstream or database errors elsewhere.
    await db.migration.query(
      `INSERT INTO ar_source.observation(provider,scope,generation,attempted_at,completed_at,due_at,outcome,resources)
 SELECT $1,id,1,now(),now(),now(),'failed','[{}]' FROM unnest($2::text[]) AS id`,
      [provider, bad],
    );
    const before = await rows();
    for (const name of ['status', 'check', 'refresh']) {
      const result = await command(name);
      const records = result.lines.map((s) => JSON.parse(s));
      const summary = records.at(-1)?.summary;
      assert.equal(result.err, '');
      assert(records.filter((r) => r.error).every((r) => r.error.code === 'invalid-source-state'));
      assert.deepEqual(
        records.filter((r) => r.error).map((r) => r.scope),
        bad,
      );
      assert.deepEqual(
        records.filter((r) => r.provider === provider).map((r) => r.scope),
        scopes,
      );
      assert.equal(summary.failed, bad.length);
      assert.equal(summary.succeeded, 35 - bad.length);
      assert.equal(result.code, bad.length ? 1 : 2);
      if (name !== 'refresh') {
        assert.deepEqual(await rows(), before);
        for (const table of ['publication', 'declaration']) {
          assert.equal((await db.reader.query(`SELECT * FROM ar_source.${table}`)).rowCount, 0);
        }
      } else {
        const after = await rows();
        assert.deepEqual(after.map((r) => r.scope).sort(), scopes.toSorted());
        assert.deepEqual(
          after.filter((r) => !bad.includes(r.scope) && r.version !== 1).map((r) => r.scope),
          [],
        );
        assert.deepEqual(
          after.filter((r) => bad.includes(r.scope)),
          before,
        );
      }
    }
    console.log(
      'PASS status, check, refresh and inventory with',
      bad.length,
      'failed scopes',
      indexes.length <= 3 ? indexes : [],
    );
    await db.migration.query(
      'TRUNCATE ar_source.publication,ar_source.observation,ar_source.declaration',
    );
  }
  // The due-only CLI must never accept a new file without its listing.
  // This fixture has good ICS but every discovery URL returns 503.
  const scheduled = async (name: string) => {
    const result = await child(db, 'batch', 'sources', name, '--due');
    const summary = JSON.parse(result.lines.at(-1) ?? '').summary;
    assert.equal(result.code, 1);
    assert.equal(summary.blocked, 34);
    assert.equal(summary.failed, 6);
    return summary;
  };
  const disabled = await child(db, 'old', 'sources', 'refresh', '--due');
  assert.equal(disabled.code, 0);
  assert.equal(JSON.parse(disabled.lines[0] ?? '').enabled, false);
  assert.equal((await scheduled('check')).due, 40);
  for (const name of ['observation', 'declaration', 'discovery', 'publication', 'refresh_run'])
    assert.equal((await db.reader.query(`SELECT * FROM ar_source.${name}`)).rowCount, 0);
  assert.equal((await scheduled('refresh')).published, 1);
  assert.equal((await scheduled('refresh')).notDue, 6);
  assert.deepEqual(
    (await rows()).map((r) => r.scope),
    ['household'],
  );
  assert.equal((await db.reader.query('SELECT * FROM ar_source.refresh_run')).rowCount, 4);
  console.log(
    'PASS due-only CLI opt-in, dry run, incomplete discovery, retry deferral, independent household and trigger audit',
  );
  const lock = await db.admin.connect();
  const scope = 'area:koblenz-neuendorf';
  const refresh = () => child(db, 'batch', 'sources', 'refresh', '--area', 'koblenz-neuendorf');
  const failure = async (code: string) => {
    const result = await refresh();
    assert.equal(result.code, 1);
    assert.deepEqual(JSON.parse(result.lines[0] ?? ''), { provider, scope, error: { code } });
  };
  try {
    await lock.query('SELECT pg_advisory_lock(hashtextextended($1,0))', [
      JSON.stringify([provider, scope]),
    ]);
    await failure('lock-timeout');
  } finally {
    await lock.query('SELECT pg_advisory_unlock_all()');
    lock.release();
  }
  assert.equal((await refresh()).code, 0);
  await db.migration.query("UPDATE ar_source.observation SET completed_at=now()+interval '1 day'");
  await failure('stale-plan');
  await db.migration.query(
    "UPDATE ar_source.migration SET checksum=repeat('0',64) WHERE version=2",
  );
  for (const name of ['status', 'check', 'refresh']) {
    const result = await command(name);
    assert.equal(result.code, 1);
    assert.equal(result.lines.length, 0);
    assert.match(result.err, /schema/);
  }
  console.log('PASS lock and stale classification, schema preflight');
});
