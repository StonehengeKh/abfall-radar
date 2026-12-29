import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { createApiClient } from '@abfall-radar/api-client';
import { buildApp } from '../../src/app';
import { registered } from '../../src/sources/agenda';
import { registration } from '../../src/sources/registration';
import { runDue } from '../../src/sources/runner';
import { digest } from '../../src/sources/store';
import { migrate } from '../migrate';
import { startApi } from './api';
import { type Cluster, withCluster } from './cluster';
import { calendar, event, route } from './fixtures';
import { verifyReadTraffic } from './read-traffic';

const at = '2027-01-01T16:59:58Z';
const providerId = registration.provider;

// Mirror the disposable "pins" release in the independent reader. Neither
// runtime reaches the network or relies on external image bytes.
const seed = async (db: Cluster) => {
  const { sources } = registration.household.definition;
  const saved = sources.map((s) => s.tableDigest);
  const page =
    '<main>' +
    sources
      .map((s) => {
        const year = s.parityClaim.year;
        const [even, odd] = year === 2026 ? ['Braune', 'der Grauen'] : ['Grauen', 'Braune'];
        return `<p>Grundsätzlich gilt für ${year}:<br>in geraden Kalenderwochen: Abfuhr ${even} Tonne<br>in ungeraden Kalenderwochen: Abfuhr ${odd} Tonne<br><a href="${s.tableUrl}">Feiertagsverlegungen ${year}</a></p>`;
      })
      .join('<hr>') +
    '</main>';
  const files = new Map<string, string>();
  for (const area of registration.areas)
    for (const e of area.editions) {
      const year = e.validFrom.slice(0, 4);
      files.set(
        e.calendarUrl,
        calendar(
          ...Array.from({ length: 48 }, (_, i) => {
            const day = `${year}-${String(1 + Math.floor(i / 4)).padStart(2, '0')}-${String(2 + 7 * (i % 4)).padStart(2, '0')}`;
            return event(`${year}-${i}`, day, i % 2 === 0 ? 'Gelber Sack' : 'Altpapier').replace(
              'LOCATION:Neuendorf',
              `LOCATION:${area.areaName}`,
            );
          }),
        ),
      );
    }
  try {
    for (const s of sources) Object.assign(s, { tableDigest: digest('test image') });
    const result = await runDue(
      db.writer,
      {
        clock: { now: () => new Date(at) },
        fetch: async (input) => {
          const url = String(input);
          const body = files.get(url);
          if (body) return new Response(body, { headers: { 'content-type': 'text/calendar' } });
          if (url === registration.household.page)
            return new Response(page, { headers: { 'content-type': 'text/html' } });
          return new Response('test image', { headers: { 'content-type': 'image/jpeg' } });
        },
      },
      'refresh',
      { kind: 'schedule', externalId: 'reminder-load' },
      () => {},
      [{ ...registered, watches: [] }],
    );
    assert.equal(result.published, registration.areas.length + 1);
    assert.equal(result.failed + result.pendingReview, 0, JSON.stringify(result));
  } finally {
    sources.forEach((s, i) => {
      Object.assign(s, { tableDigest: saved[i] });
    });
  }
};

// Constrain dispatch to one snapshot per second and fill the waiting
// group in the same event-loop turn. Admission must recover on its own.
const overload = async (db: Cluster) => {
  const app = await buildApp(
    {
      nodeEnv: 'test',
      docsEnabled: false,
      allowedOrigins: [],
      logLevel: 'silent',
      sourceReadUrl: db.readUrl,
      sourceReadsPerSecond: 1,
    },
    { providerRuntime: { clock: { now: () => new Date(at) } } },
  );
  try {
    const request = async () => app.inject({ method: 'GET', url: route('2027-01-02') });
    assert.equal((await request()).statusCode, 200);
    const results = await Promise.all(Array.from({ length: 513 }, request));
    assert.equal(results.filter((r) => r.statusCode === 200).length, 512);
    const reject = results.find((r) => r.statusCode !== 200);
    assert.equal(reject?.statusCode, 503);
    assert.equal(reject.headers['retry-after'], '1');
    assert.equal(reject.json().code, 'SERVICE_BUSY');
    assert.doesNotMatch(reject.body, /postgres|ar_source|reader|localhost|database/i);
    assert.equal((await request()).statusCode, 200);
  } finally {
    await app.close();
  }
};

const wave = async (baseUrl: string, distributed: boolean) => {
  const statuses = new Map<number, number>();
  const client = createApiClient({
    baseUrl,
    fetch: async (url, init) => {
      const result = await fetch(url, init);
      statuses.set(result.status, (statuses.get(result.status) ?? 0) + 1);
      return result;
    },
  });
  const start = performance.now();
  const clients = 200;
  const complete = await Promise.all(
    Array.from({ length: clients }, async (_, i) => {
      await delay(Math.max(0, (i * 1000) / clients - (performance.now() - start)));
      const serviceAreaId = distributed
        ? registration.areas[i % registration.areas.length]?.serviceAreaId
        : 'koblenz-neuendorf';
      assert(serviceAreaId);
      const providers = await client.listProviders();
      const areas = await client.listServiceAreas(providerId);
      const events = await client.listCollectionEvents({
        providerId,
        serviceAreaId,
        range: { from: '2027-01-01', to: '2027-04-01' },
        coverage: 'partial',
      });
      const rules = await client.getHouseholdRules(providerId);
      return (
        providers.ok &&
        areas.ok &&
        events.ok &&
        events.data.data.some((e) => e.date === '2027-01-02' && e.wasteType === 'yellow_bag') &&
        rules.ok &&
        rules.data.data.editions.every((e) => e.verification === 'verified')
      );
    }),
  );
  console.log({ distributed, complete: complete.filter(Boolean).length, statuses });
  assert.equal(complete.filter(Boolean).length, clients);
  assert.equal(statuses.get(200), 4 * clients);
};
await withCluster(async (db) => {
  await migrate(db.migration);
  await seed(db);
  await overload(db);
  const api = await startApi(at, { readUrl: db.readUrl, release: 'pins' });
  try {
    await wave(api.address, false);
    await wave(api.address, false);
    await wave(api.address, true);
  } finally {
    await api.close();
  }
  await verifyReadTraffic(db);
});
console.log('PASS cold, warm and distributed reminder requests with production deadlines');
