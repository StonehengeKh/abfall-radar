import assert from 'node:assert/strict';
import { HouseholdRulesResponseSchema } from '../../src/routes/v1/household-rules.schemas';
import { calendarKey, planCalendar } from '../../src/sources/calendars';
import { householdKey, planHousehold } from '../../src/sources/household';
import { publish, readHead, StalePublication } from '../../src/sources/store';
import { migrate } from '../migrate';
import { startApi } from './api';
import { child } from './child';
import { type Cluster, withCluster } from './cluster';
import { cross, fixture, original, route, sourceFor } from './fixtures';

const initial = '2027-02-08T08:00:00Z';
const at = '2027-02-08T09:00:00Z';
const source = sourceFor();
const key = calendarKey(source.area);
const seed = async ({ migration, writer }: Cluster) => {
  await migrate(migration);
  await publish(writer, await planCalendar(writer, source, fixture(initial, original)));
  await publish(writer, await planHousehold(writer, fixture(initial, 503, 503)));
};
const refresh = (db: Cluster, release: string, kind = 'area', mode = 'normal') =>
  child(db, release, 'postgres/writer', kind, mode);
const household = async (address: string) => {
  const response = await fetch(
    `${address}/api/v1/providers/koblenz-servicebetrieb/household-rules`,
  );
  assert.equal(response.status, 200);
  return HouseholdRulesResponseSchema.parse(await response.json()).data.editions;
};
const probe = async (db: Cluster, release: string) => {
  const api = await startApi(at, { readUrl: db.readUrl, release });
  const rules = ['review', 'addhh', 'duplicate'].includes(release);
  const history = () => readHead(db.reader, rules ? householdKey : key);
  const before = await history();
  try {
    const observe = async () => {
      const editions = await household(api.address);
      const answer = await api.events('2027-02-08', '2027-05-09');
      assert.deepEqual(
        answer.data.map((e) => e.date),
        ['2027-02-12', '2027-03-05'],
      );
      return { editions, meta: answer.meta };
    };
    await observe();
    const writer = await refresh(db, release, rules ? 'household' : 'area');
    const status = await child(db, release, 'sources', 'status', '--all');
    assert.equal(status.code, 2); // At least the other areas still require activation.
    assert.equal(status.lines.filter((s) => s.includes('"scope"')).length, 35);
    const { editions, meta } = await observe();
    const after = await history();
    if (release === 'rollback' || release === 'duplicate') {
      assert.equal(writer.code, 1);
      assert.equal(writer.err, release === 'duplicate' ? 'invalid-declaration' : 'older-release');
      assert.deepEqual(after, before);
    } else {
      assert.equal(writer.code, 0, writer.err);
      assert.equal(after?.declaration?.revision, rules ? 3 : release === 'control' ? 1 : 2);
      const activation = await db.reader.query(
        'SELECT reason,generation FROM ar_source.declaration WHERE scope=$1 ORDER BY generation DESC LIMIT 1',
        [rules ? householdKey.scope : key.scope],
      );
      assert.deepEqual(activation.rows[0], {
        reason: 'declaration',
        generation: release === 'control' ? 1 : 2,
      });
    }
    assert(
      editions.every(
        (e) =>
          e.announcementsReviewedThrough === (release === 'review' ? '2026-12-23' : '2026-12-19'),
      ),
    );
    assert.equal(editions.length, release === 'addhh' ? 3 : 2);
    if (release === 'addhh') {
      assert.equal(editions.at(-1)?.weekYear, 2028);
      assert.equal(editions.at(-1)?.verification, 'unverified');
    }
    if (release === 'retire' || release === 'attr') {
      assert.equal(after?.version, before?.version);
      assert.equal(after?.acceptedAt, before?.acceptedAt);
    }
    if (release === 'retire') {
      assert.deepEqual(
        after?.resources.map((r) => r.id),
        ['calendar-2027'],
      );
      assert.equal(meta.validFrom, '2027-01-01');
    }
    if (release === 'attr') assert.match(meta.source.attribution, /\(updated\)$/);
    if (release === 'add') assert.equal((await api.events('2028-04-04')).data.length, 1);
    if (release === 'rollback') {
      assert.equal(meta.validTo, '2027-12-31');
      assert.equal(
        meta.snapshot?.some((e) => e.id === 'calendar-2028'),
        false,
      );
    }
    console.log('PASS release', release, 'both endpoints and 35 status records');
  } finally {
    await api.close();
  }
};

// Pin the real outgoing definition. An older reader must project the new
// committed review date, but its publisher cannot undo the decision.
await withCluster(async (db) => {
  await migrate(db.migration);
  const release = 'before-owner-review';
  const head = () => readHead(db.reader, householdKey);
  assert.equal((await refresh(db, release, 'household')).code, 0);
  const before = await head();
  assert.equal(before?.declaration?.revision, 1);
  assert.equal(
    before.declaration.fingerprint,
    'f5eccb92ee264f8f4f35320bb7ff15b6dee3de27f57c7d124d91dc253cebaec5',
  );
  const current = await startApi(at, { readUrl: db.readUrl });
  try {
    const previous = await household(current.address);
    assert.equal(previous.length, 2);
    assert(previous.every((e) => e.announcementsReviewedThrough === '2026-09-23'));
    assert.equal((await refresh(db, 'control', 'household')).code, 0);
    const approved = await head();
    assert.equal(approved?.declaration?.revision, 2);
    assert.equal(approved.version, 2);
    const expected = previous.map((e) => ({ ...e, announcementsReviewedThrough: '2026-12-19' }));
    assert.deepEqual(await household(current.address), expected);
    const rollback = await startApi(at, { readUrl: db.readUrl, release });
    try {
      assert.deepEqual(await household(rollback.address), expected);
      assert.equal((await refresh(db, release, 'household')).err, 'older-release');
      assert.deepEqual(await head(), approved);
      assert.equal((await refresh(db, 'control', 'household')).code, 0);
      assert.equal((await head())?.version, 2);
      assert.deepEqual(await household(rollback.address), expected);
    } finally {
      await rollback.close();
    }
  } finally {
    await current.close();
  }
  console.log(
    'PASS owner decision activation 1 to 2, compatible reader rollback, old writer rejection and redeployment',
  );
});

for (const release of ['control', 'review', 'duplicate', 'addhh', 'retire', 'attr', 'add'])
  await withCluster(async (db) => {
    await seed(db);
    await probe(db, release);
    if (release === 'add') {
      await probe(db, 'rollback');
      await probe(db, 'add');
      assert.equal(
        (await db.reader.query('SELECT * FROM ar_source.declaration WHERE scope=$1', [key.scope]))
          .rowCount,
        2,
      );
    }
  });

// An old writer pauses after parsing. The new process first aborts at the
// last INSERT, then retries and commits while both readers remain live.
await withCluster(async (db) => {
  await seed(db);
  await publish(db.writer, await planCalendar(db.writer, source, fixture(at, original)));
  const old = await startApi(at, { readUrl: db.readUrl });
  const next = await startApi(at, { readUrl: db.readUrl, release: 'location' });
  try {
    const before = await readHead(db.reader, key);
    const late = await planCalendar(db.writer, source, fixture(at, original));
    await db.migration.query(`CREATE FUNCTION ar_source.interrupt() RETURNS trigger LANGUAGE plpgsql AS
  $$ BEGIN RAISE EXCEPTION 'fixture rollback'; END $$;
  CREATE TRIGGER stop BEFORE INSERT ON ar_source.declaration FOR EACH ROW EXECUTE FUNCTION ar_source.interrupt()`);
    assert.equal((await refresh(db, 'location')).code, 1);
    assert.deepEqual(await readHead(db.reader, key), before);
    assert.equal((await old.events('2027-02-12')).data.length, 1);
    assert.equal((await household(next.address)).length, 2);
    assert.equal((await next.events('2026-12-29')).data.length, 1);
    await db.migration.query('DROP TRIGGER stop ON ar_source.declaration');
    assert.equal((await refresh(db, 'location', 'area', '304')).code, 0);
    assert.equal((await readHead(db.reader, key))?.resources.at(-1)?.accepted, null);
    await assert.rejects(publish(db.writer, late), StalePublication);
    assert.equal((await refresh(db, 'attr')).err, 'revision-reused');
    for (const api of [old, next]) {
      assert.equal((await api.events('2026-12-29')).data.length, 1);
      const response = await fetch(api.address + route('2027-02-12'));
      assert.equal(response.status, 503);
    }
    assert.equal((await refresh(db, 'location')).code, 0);
    const recovered = await next.events('2027-02-12');
    assert.equal(recovered.data.length, 1);
    assert.equal(
      recovered.meta.snapshot?.find((e) => e.id === 'calendar-2027')?.retrievedAt,
      '2027-02-08T09:00:00.001Z',
    );
    assert.equal(recovered.meta.retrievedAt, '2027-02-08T09:00:00.000Z');
    assert.equal((await fetch(old.address + route('2027-02-12'))).status, 503);
  } finally {
    await next.close();
    await old.close();
  }
  console.log(
    'PASS interruption, retry, overlapping readers and stale writer, material change and unsolicited 304',
  );
});

await withCluster(async (db) => {
  await seed(db);
  await publish(db.writer, await planCalendar(db.writer, source, fixture(initial, cross)));
  // Replay the old December file before retirement.
  await publish(
    db.writer,
    await planCalendar(
      db.writer,
      source,
      fixture(initial, cross),
      new Map([['calendar-2026', { kind: 'annual' }]]),
    ),
  );
  const before = await readHead(db.reader, key);
  assert.equal((await refresh(db, 'retire', 'area', 'cross')).code, 0);
  const old = await startApi(at, { readUrl: db.readUrl });
  try {
    assert.equal((await old.events('2027-02-20')).data.length, 1);
    assert.deepEqual((await readHead(db.reader, key))?.state, before?.state);
    assert.equal((await refresh(db, 'control')).err, 'older-release');
    assert.equal((await old.events('2027-02-20')).data.length, 1);
  } finally {
    await old.close();
  }
  console.log('PASS retired replay barrier, movement and old writer refusal');
});

await withCluster(async (db) => {
  await seed(db);
  const before = await readHead(db.reader, key);
  assert.equal((await refresh(db, 'attr', 'area', 'outage')).code, 0);
  const after = await readHead(db.reader, key);
  assert.deepEqual(after?.resources.at(-1)?.accepted, before?.resources.at(-1)?.accepted);
  const old = await startApi(at, { readUrl: db.readUrl });
  try {
    const result = await old.events('2027-02-12');
    assert.equal(result.meta.freshness, 'stale');
    assert.match(result.meta.source.attribution, /updated/);
    const mismatch = await planHousehold(db.writer, {
      clock: fixture(initial, 503).clock,
      fetch: async () => new Response('changed', { headers: { 'content-type': 'image/jpeg' } }),
    });
    await publish(db.writer, mismatch);
    assert.equal((await refresh(db, 'review', 'household')).code, 0);
    assert(
      (await household(old.address)).every(
        (e) => e.checks.table === 'changed' && e.announcementsReviewedThrough === '2026-12-23',
      ),
    );
    assert.equal((await refresh(db, 'control', 'household')).err, 'older-release');
  } finally {
    await old.close();
  }
  console.log(
    'PASS unchanged verification time on metadata change, sticky mismatch, rollback reader',
  );
});

await withCluster(async (db) => {
  await migrate(db.migration);
  assert.equal((await refresh(db, 'pins', 'household', 'verified')).code, 0);
  const before = await readHead(db.reader, householdKey);
  const old = await startApi(at, { readUrl: db.readUrl });
  try {
    assert((await household(old.address)).every((e) => e.checks.table === 'verified'));
    assert.equal((await refresh(db, 'rules', 'household')).code, 0);
    const after = await readHead(db.reader, householdKey);
    const untouched = before?.resources.find((r) => r.id === 'koblenz-2026')?.accepted;
    assert(untouched);
    assert.deepEqual(after?.resources.find((r) => r.id === 'koblenz-2026')?.accepted, untouched);
    assert.equal(after?.resources.find((r) => r.id === 'koblenz-2027')?.accepted, null);
    const edition = (await household(old.address)).find((e) => e.weekYear === 2027);
    assert.equal(edition?.revision, '2027.2');
    assert.equal(edition?.parity.even, 'bio');
    assert.equal(edition?.checks.table, 'unverified');
    assert.equal(edition?.verification, 'unverified');
  } finally {
    await old.close();
  }
  console.log('PASS revised household evidence and rules cannot inherit old verification');
});
