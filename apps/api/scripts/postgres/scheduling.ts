import assert from 'node:assert/strict';
import {
  calendarDiscovery,
  type DiscoverySource,
  KOBLENZ_LANDING_PAGE_URL,
} from '@abfall-radar/data-providers/node';
import { type RefreshProvider, registered } from '../../src/sources/agenda';
import { calendarKey, type Runtime, readCalendar } from '../../src/sources/calendars';
import { latestDiscovery } from '../../src/sources/discovery';
import { shiftDay } from '../../src/sources/policy';
import { openPool } from '../../src/sources/postgres';
import { Busy, runDue } from '../../src/sources/runner';
import { readHead } from '../../src/sources/store';
import { migrate } from '../migrate';
import { annual } from './annual';
import { startApi } from './api';
import { type Cluster, withCluster } from './cluster';
import { calendar, december, event, march, sourceFor } from './fixtures';
import { exerciseRunnerLocks } from './runner-locks';

const trigger = { kind: 'schedule' as const, externalId: 'fixture' };
const barrier = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
const sink = () => {};
const source = sourceFor(),
  key = calendarKey(source.area);
const entries = source.area.editions;
const reply = (value: string, type = 'text/html', tag = 'index') =>
  new Response(value, { headers: { 'content-type': type, etag: `"${tag}"` } });
const unchanged = () => new Response(null, { status: 304 });
const listing = (years: string[]) =>
  '<main>' +
  years
    .map(
      (y) =>
        `<h2>${y}</h2><filterable-downloads :items-per-page="8" :initial-total-count="1" component-id="c${y}" paged-block-id="b${y}" pseudofile-url="${KOBLENZ_LANDING_PAGE_URL}downloadItems.json?id=c${y}"></filterable-downloads>`,
    )
    .join('') +
  '</main>';
const exerciseDecember = async (db: Cluster) => {
  const calls: string[] = [];
  let children = 0;
  const tick = async (day: string, hour: string) => {
    const at = `${day}T${hour}:17:00Z`;
    const initial = day === '2026-11-30';
    const area = { ...source.area, editions: initial ? entries.slice(0, 1) : entries };
    const watch = calendarDiscovery([area]);
    const config: RefreshProvider = {
      ...registered,
      watches: [watch],
      targets: [
        {
          kind: 'area',
          source: { ...source, area, release: { revision: initial ? 1 : 2, legacyMapping: '' } },
        },
      ],
    };
    const revision = day < '2026-12-15' ? 0 : day < '2026-12-31' ? 1 : 2;
    const runtime: Runtime = {
      clock: { now: () => new Date(at) },
      fetch: async (input, init) => {
        const u = new URL(String(input)),
          conditional = new Headers(init?.headers).get('if-none-match');
        if (u.href === watch.url) {
          calls.push(day);
          if (day > '2026-12-01') {
            assert.equal(conditional, '"index"');
            return unchanged();
          }
          return reply(listing(initial ? ['2026'] : ['2026', '2027']));
        }
        if (u.pathname.endsWith('.json')) {
          const id = u.searchParams.get('id') ?? '',
            year = id.slice(1);
          const edition = entries.find((e) => e.validFrom.startsWith(year));
          assert(edition);
          children++;
          return reply(
            JSON.stringify({
              id,
              totalCount: 1,
              downloadItems: [
                {
                  title: `Neuendorf_${year}.ics`,
                  fileType: 'ics',
                  downloadHref: edition.calendarUrl,
                },
              ],
            }),
            'application/json',
          );
        }
        if (u.href === entries[0]?.calendarUrl) return reply(december, 'text/calendar');
        assert.equal(u.href, entries[1]?.calendarUrl);
        if (conditional === `"${revision}"`) return unchanged();
        return reply(
          calendar(event('x', `2027-02-${12 + 2 * revision}`, 'Altpapier', revision), march),
          'text/calendar',
          String(revision),
        );
      },
    };
    const counts = await runDue(db.writer, runtime, 'refresh', trigger, sink, [config]);
    assert.equal(counts.failed + counts.blocked + counts.pendingReview, 0);
    assert.equal(
      counts.published,
      initial ||
        (hour === '03' &&
          [day === '2026-12-01', day === '2026-12-15', day === '2026-12-31'].some(Boolean))
        ? 1
        : 0,
    );
    if (hour === '15' && ['2026-12-01', '2026-12-15', '2026-12-31'].includes(day)) {
      const api = await startApi(at, { readUrl: db.readUrl });
      try {
        const response = await api.events('2027-02-10', '2027-02-20');
        assert.deepEqual(
          response.data.map((e) => e.date),
          [`2027-02-${12 + revision * 2}`],
        );
        assert.deepEqual(
          (await api.events('2026-12-29')).data.map((e) => e.date),
          ['2026-12-29'],
        );
      } finally {
        await api.close();
      }
    }
  };
  await tick('2026-11-30', '15');
  const dates = Array.from({ length: 31 }, (_, i) => shiftDay('2026-12-01', i));
  for (const day of dates) for (const hour of ['03', '15']) await tick(day, hour);
  assert.deepEqual(calls, ['2026-11-30', ...dates]);
  assert.equal(children, 63);
  assert.equal((await readHead(db.reader, key))?.version, 4);
  const checks = await db.reader.query(
    `SELECT result->'resource'->'accepted'->>'checkedAt' AS checked FROM ar_source.discovery WHERE resource='digital' ORDER BY generation`,
  );
  assert.deepEqual(
    checks.rows.slice(1).map((r) => r.checked.slice(0, 10)),
    dates,
  );
  console.log(
    'PASS 31 distinct December checks, 62 opportunities, 63 listing pages, two same-URL corrections through independent API processes, December retained',
  );
};

const watch: DiscoverySource = {
  id: 'annual',
  url: 'https://fixture.invalid/list',
  cadence: 'discovery',
  parse: (s) => [s],
  inspect: async (facts) => ({
    matched: [],
    issues: facts.includes('issue') ? ['review format'] : [],
    evidence: [...facts],
  }),
};
const fixtureProvider = (provider: string, month: string): RefreshProvider => ({
  provider,
  city: 'example',
  policy: { ...registered.policy, windows: [{ start: `${month}-01`, end: `${month}-31` }] },
  watches: [watch],
  targets: [],
});

const exerciseOtherWindows = async (db: Cluster) => {
  for (const [name, month, before] of [
    ['year-two', '12', '2031-11-30'],
    ['summer', '07', '2034-06-30'],
  ] as const) {
    const config = fixtureProvider(name, month);
    const calls: string[] = [];
    for (let n = 0; n <= 32; n++)
      for (const h of ['03', '15']) {
        const at = `${shiftDay(before, n)}T${h}:17Z`;
        await runDue(
          db.writer,
          {
            clock: { now: () => new Date(at) },
            fetch: async () => {
              calls.push(at);
              return reply('ok');
            },
          },
          'refresh',
          trigger,
          sink,
          [config],
        );
      }
    assert.deepEqual(
      calls,
      Array.from({ length: 32 }, (_, n) => `${shiftDay(before, n)}T03:17Z`),
    );
  }
  console.log(
    'PASS second December and independent summer window, daily even with no coverage pressure, weekly afterwards',
  );
};

const exerciseRecovery = async (db: Cluster) => {
  const config = fixtureProvider('other', '12');
  const read = () => latestDiscovery(db.reader, config.provider, watch);
  let calls = 0;
  const run = (at: string, response: () => Promise<Response>, check = false) =>
    runDue(
      check ? db.reader : db.writer,
      {
        clock: { now: () => new Date(`${at}Z`) },
        fetch: () => {
          calls++;
          return response();
        },
      },
      check ? 'check' : 'refresh',
      trigger,
      sink,
      [config],
      () => 0,
    );
  const ok = async () => reply('ok');
  const rowCounts = async () =>
    (
      await db.reader.query(
        `SELECT (SELECT count(*) FROM ar_source.discovery) d,(SELECT count(*) FROM ar_source.refresh_run) r,(SELECT count(*) FROM ar_source.observation) o`,
      )
    ).rows;
  const before = await rowCounts();
  await run('2029-12-14T15:17', ok, true);
  assert.deepEqual(await rowCounts(), before);
  await run('2029-12-14T15:17', ok);
  assert.equal(
    (
      await run('2029-12-15T03:17', async () => {
        throw Error('offline');
      })
    ).failed,
    1,
  );
  assert.equal((await read()).prior?.resource.accepted?.checkedAt, '2029-12-14T15:17:00.000Z');
  assert.equal((await run('2029-12-15T15:17', ok)).unchanged, 1);
  await run(
    '2029-12-17T03:17',
    async () => new Response(null, { status: 429, headers: { 'retry-after': '86400' } }),
  );
  const last = calls;
  assert.equal((await run('2029-12-17T15:17', ok)).notDue, 1);
  assert.equal(calls, last);
  await run('2029-12-18T03:17', ok);
  assert.equal(calls, last + 1);
  assert.equal((await run('2029-12-19T03:17', async () => reply('issue'))).pendingReview, 1);
  assert.equal(
    (await run('2029-12-20T03:17', async () => reply('bad', 'application/octet-stream')))
      .pendingReview,
    1,
  );
  const entered = barrier(),
    resume = barrier();
  const first = run('2029-12-24T15:17', async () => {
    entered.resolve();
    await resume.promise;
    return ok();
  });
  await entered.promise;
  const rival = openPool(db.writeUrl);
  try {
    await assert.rejects(
      runDue(
        rival,
        { clock: { now: () => new Date('2029-12-24T15:18Z') }, fetch: ok },
        'refresh',
        trigger,
        sink,
        [config],
      ),
      Busy,
    );
  } finally {
    resume.resolve();
    await first;
    await rival.end();
  }
  assert.equal((await read()).prior?.resource.accepted?.checkedAt, '2029-12-24T15:17:00.000Z');
  assert.equal((await read()).generation, 8);
  console.log(
    'PASS missed opportunities, dry-run, retries, Retry-After, pending, media and interrupted-day catch-up, overlapping runner excluded',
  );
};
// The municipality can repurpose a path. Test registration is independent
// of the official catalogue and of the previous PostgreSQL history.
const rolling = async (db: Cluster) => {
  const [old, next] = entries;
  assert(old && next);
  const url = old.calendarUrl;
  const provider = 'rolling';
  const areaFor = (both: boolean) => ({
    ...source.area,
    providerId: provider,
    editions: (both ? [old, next] : [old]).map((e) => ({
      ...e,
      calendarUrl: url,
      providerId: provider,
    })),
  });
  const read = () => readHead(db.reader, calendarKey(areaFor(true)));
  let requests = 0;
  for (const [year, at] of [
    ['2026', '2026-12-28T15:17Z'],
    ['2027', '2026-12-29T03:17Z'],
  ] as const) {
    const second = year === '2027';
    const area = areaFor(second);
    const config: RefreshProvider = {
      ...registered,
      provider,
      city: 'example',
      watches: [calendarDiscovery([area])],
      targets: [
        {
          kind: 'area',
          source: { ...source, area, release: { revision: second ? 2 : 1, legacyMapping: '' } },
        },
      ],
    };
    const clock = { now: () => new Date(at) };
    const result = await runDue(
      db.writer,
      {
        clock,
        fetch: async (input, init) => {
          const path = String(input);
          if (path === KOBLENZ_LANDING_PAGE_URL) return reply(listing([year]));
          if (path === url) {
            requests++;
            assert.equal(new Headers(init?.headers).get('if-none-match'), null);
            return reply(second ? calendar(event('jan', '2027-01-05')) : december, 'text/calendar');
          }
          return reply(
            JSON.stringify({
              id: `c${year}`,
              totalCount: 1,
              downloadItems: [
                { title: `Neuendorf_${year}.ics`, fileType: 'ics', downloadHref: url },
              ],
            }),
            'application/json',
          );
        },
      },
      'refresh',
      trigger,
      sink,
      [config],
    );
    assert.equal(result.published, 1);
    if (second) {
      assert.equal(result.pendingReview, 1);
      const observed = await read();
      assert.equal(observed?.resources[0]?.accepted?.checkedAt, '2026-12-28T15:17:00.000Z');
      assert.equal(observed?.resources[1]?.accepted?.checkedAt, '2026-12-29T03:17:00.000Z');
      const answer = await readCalendar(
        db.reader,
        { area, mapping: source.mapping, release: { revision: 2, legacyMapping: '' } },
        { from: '2026-12-29', to: '2027-01-05' },
        clock,
      );
      assert.deepEqual(
        answer.events.map((e) => e.date),
        ['2026-12-29', '2027-01-05'],
      );
    }
  }
  assert.equal(requests, 2);
  console.log(
    'PASS one rolled URL, separate reviewed identities, prior verification retained without transferring validators',
  );
};
await withCluster(async (db) => {
  await migrate(db.migration);
  await exerciseDecember(db);
  await exerciseOtherWindows(db);
  await exerciseRecovery(db);
  await rolling(db);
  await annual(db);
  await exerciseRunnerLocks(db);
});
