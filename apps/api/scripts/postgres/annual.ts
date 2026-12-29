import assert from 'node:assert/strict';
import { calendarDiscovery, KOBLENZ_LANDING_PAGE_URL } from '@abfall-radar/data-providers/node';
import { registered } from '../../src/sources/agenda';
import { calendarKey, readCalendar } from '../../src/sources/calendars';
import { runDue } from '../../src/sources/runner';
import { readHead } from '../../src/sources/store';
import type { Cluster } from './cluster';
import { calendar, event, sourceFor } from './fixtures';

// No production entries. Registration deliberately precedes the second
// listing. A matching title alone cannot create a reviewed resource.
export const annual = async (db: Cluster) => {
  const source = sourceFor(),
    template = source.area.editions[1];
  assert(template);
  const provider = 'annual-fixture';
  const editions = ['2028', '2029'].map((year, i) => ({
    ...template,
    providerId: provider,
    calendarUrl: KOBLENZ_LANDING_PAGE_URL + (i ? 'new-opaque.ics' : 'old-opaque.ics'),
    editionId: `calendar-${year}`,
    validFrom: `${year}-01-01`,
    validTo: `${year}-12-31`,
  }));
  const [old, next] = editions;
  assert(old && next);
  const area = { ...source.area, providerId: provider, editions };
  const target = { ...source, area, release: { revision: 1, legacyMapping: '' } };
  const watch = calendarDiscovery([area]);
  let nextReads = 0,
    listingReads = 0;
  const run = async (hour: number, listed: boolean, sequence: number) => {
    const at = new Date(Date.parse('2028-04-04T01:17Z') + hour * 3600000);
    const clock = { now: () => at };
    const result = await runDue(
      db.writer,
      {
        clock,
        fetch: async (input) => {
          const url = new URL(String(input));
          if (url.href === watch.url) {
            listingReads++;
            const html = ['2028', '2029']
              .map(
                (y) =>
                  `<h2>${y}</h2><filterable-downloads :items-per-page="8" :initial-total-count="1" component-id="c${y}" paged-block-id="b${y}" pseudofile-url="${watch.url}downloadItems.json?id=c${y}"></filterable-downloads>`,
              )
              .join('');
            return new Response(`<main>${html}</main>`, {
              headers: { 'content-type': 'text/html' },
            });
          }
          if (url.pathname.endsWith('.json')) {
            const id = url.searchParams.get('id') ?? '',
              year = id.slice(1);
            const active = year === '2028' ? old : listed ? next : null;
            return Response.json({
              id,
              totalCount: 1,
              downloadItems: [
                {
                  title: `${active ? 'Neuendorf' : 'Other'}_${year}.ics`,
                  fileType: 'ics',
                  downloadHref: active?.calendarUrl ?? `${watch.url}different.ics`,
                },
              ],
            });
          }
          assert([old.calendarUrl, next.calendarUrl].includes(url.href));
          const future = url.href === next.calendarUrl;
          if (future) nextReads++;
          return new Response(
            calendar(
              future
                ? event('future', sequence ? '2029-01-06' : '2029-01-05', 'Altpapier', sequence)
                : event('old', '2028-12-20'),
            ),
            { headers: { 'content-type': 'text/calendar' } },
          );
        },
      },
      'refresh',
      { kind: 'schedule', externalId: 'annual' },
      () => {},
      [{ ...registered, provider, targets: [{ kind: 'area', source: target }], watches: [watch] }],
    );
    assert.equal(result.failed, 0);
    const answer = await readCalendar(
      db.reader,
      target,
      { from: '2028-12-18', to: '2029-01-07' },
      clock,
    );
    return answer.events.map((e) => e.date);
  };
  assert.deepEqual(await run(0, false, 0), ['2028-12-20']);
  assert.equal(nextReads, 0);
  assert.deepEqual(await run(2, true, 0), ['2028-12-20', '2029-01-05']);
  assert.equal(listingReads, 2);
  assert.deepEqual(await run(4, true, 1), ['2028-12-20', '2029-01-05']);
  assert.deepEqual(await run(6, true, 1), ['2028-12-20', '2029-01-06']);
  assert.equal(listingReads, 2);
  assert.equal(nextReads, 2);
  assert.equal((await readHead(db.reader, calendarKey(area)))?.version, 3);
  console.log(
    'PASS 2028/29 admission on next opportunity, opaque paths, preserved earlier edition, corrected publication and weekly listing',
  );
};
