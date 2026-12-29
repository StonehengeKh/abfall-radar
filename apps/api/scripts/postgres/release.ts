// Imported only by disposable test processes. Simulate independently deployed code.
import assert from 'node:assert/strict';
import {
  KOBLENZ_EDITION_SOURCES,
  KOBLENZ_HOUSEHOLD_EDITIONS,
  koblenzServiceAreas,
} from '@abfall-radar/data-providers/node';

const release = process.env.TEST_RELEASE;
const { registration } = await import('../../src/sources/registration');
if (['review', 'duplicate', 'addhh', 'rules'].includes(release ?? ''))
  Object.assign(registration.household, { revision: 3 });
if (['retire', 'attr', 'add', 'location'].includes(release ?? ''))
  Object.assign(registration, { calendarRevision: 2 });
const editions = KOBLENZ_HOUSEHOLD_EDITIONS;
const last = editions.at(-1);
const pins = KOBLENZ_EDITION_SOURCES.at(-1);
assert(last && pins);
if (release === 'before-owner-review') {
  Object.assign(registration.household, { revision: 1 });
  for (const e of editions) Object.assign(e, { announcementsReviewedThrough: '2026-09-23' });
}
if (release === 'pins' || release === 'rules') {
  const { createHash } = await import('node:crypto');
  for (const pin of KOBLENZ_EDITION_SOURCES)
    Object.assign(pin, { tableDigest: createHash('sha256').update('test image').digest('hex') });
}
if (release === 'rules') {
  Object.assign(last, { revision: '2027.2', parity: { even: 'bio', odd: 'residual' } });
  Object.assign(pins, { tableDigest: 'a'.repeat(64) });
}
if (release === 'review')
  for (const e of editions) Object.assign(e, { announcementsReviewedThrough: '2026-12-23' });
if (release === 'duplicate')
  Array.prototype.push.call(editions, { ...last, editionId: 'koblenz-2028' });
if (release === 'addhh') {
  const editionId = 'koblenz-2028';
  const tableUrl = pins.tableUrl.replaceAll('2027', '2028');
  const coverage = { from: '2028-01-03', to: '2028-12-24' };
  Array.prototype.push.call(editions, {
    ...last,
    editionId,
    weekYear: 2028,
    coverage,
    replacementAuthority: coverage,
    replacements: [],
    revision: '2028.1',
    source: { ...last.source, replacementsSourceUrl: tableUrl },
  });
  Array.prototype.push.call(KOBLENZ_EDITION_SOURCES, {
    ...pins,
    editionId,
    tableUrl,
    parityClaim: { ...pins.parityClaim, year: 2028 },
  });
}
for (const area of koblenzServiceAreas) {
  const current = area.editions.find((e) => e.editionId === 'calendar-2027');
  assert(current);
  if (release === 'retire') {
    const i = area.editions.findIndex((e) => e.editionId === 'calendar-2026');
    if (i >= 0) Array.prototype.splice.call(area.editions, i, 1);
  }
  if (release === 'location')
    Object.assign(current, { calendarUrl: current.calendarUrl.replace('.ics', '-reissued.ics') });
  if (release === 'attr' && area.serviceAreaId === 'koblenz-neuendorf')
    Object.assign(current, { attribution: `${current.attribution} (updated)` });
  if (release === 'add')
    Array.prototype.push.call(area.editions, {
      ...current,
      editionId: 'calendar-2028',
      calendarUrl: current.calendarUrl.replaceAll('2027', '2028'),
      validFrom: '2028-01-01',
      validTo: '2028-12-31',
    });
}
if (release === 'batch') {
  const { systemClock } = await import('@abfall-radar/data-providers/node');
  systemClock.now = () => new Date('2026-12-10T03:17:00Z');
  const { calendar, event } = await import('./fixtures');
  const answers = new Map(
    koblenzServiceAreas.flatMap((a) =>
      a.editions.map(
        (e) =>
          [
            e.calendarUrl,
            calendar(event(e.editionId, `${e.validFrom.slice(0, 4)}-05-04`)).replace(
              'LOCATION:Neuendorf',
              `LOCATION:${a.areaName}`,
            ),
          ] as const,
      ),
    ),
  );
  globalThis.fetch = async (input) => {
    const body = answers.get(String(input));
    return body
      ? new Response(body, { headers: { 'content-type': 'text/calendar' } })
      : new Response(null, { status: 503 });
  };
}
