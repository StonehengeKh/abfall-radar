import { describe, expect, it } from 'vitest';
import { catalogueKey } from '../discovery';
import { calendarDiscovery, catalogueSections, koblenzDiscovery } from './discovery';
import { KOBLENZ_LANDING_PAGE_URL, koblenzServiceAreas } from './manifest';

const area = koblenzServiceAreas.find((a) => a.areaName === 'Neuendorf');
if (!area) throw Error();
const edition = area.editions.find((e) => e.editionId === 'calendar-2027');
if (!edition) throw Error();
const watch = calendarDiscovery([{ ...area, editions: [edition] }]);
const url = `${KOBLENZ_LANDING_PAGE_URL}downloadItems.json?id=one`;
const html = `<main><h2>2027</h2><filterable-downloads :items-per-page="1" :initial-total-count="2" component-id="one" paged-block-id="block" pseudofile-url="${url}"></filterable-downloads></main>`;
const registered = {
  title: 'Neuendorf_Entsorgungstermine digital_2027',
  downloadHref: `${edition.calendarUrl}?cid=abc`,
  fileType: 'ics',
};
const unknown = {
  ...registered,
  title: 'New_2027.ics',
  downloadHref: `${KOBLENZ_LANDING_PAGE_URL}unregistered.ics`,
};
const page = (item: unknown) => JSON.stringify({ id: 'one', totalCount: 2, downloadItems: [item] });
describe('municipal discovery', () => {
  it('uses every advertised page and never fetches a candidate', async () => {
    const reads: string[] = [];
    const r = await watch.inspect(watch.parse(html), async (u) => {
      reads.push(u);
      return page(reads.length === 1 ? unknown : registered);
    });
    expect(reads).toEqual([1, 2].map((n) => `${url}&page=${n}&limit=1&pagedBlockID=block`));
    expect(r.matched).toEqual([catalogueKey(edition)]);
    expect(r.issues[0]).toContain('review new location');
  });
  it('distinguishes cosmetic changes and repeated identical evidence from competing locations', async () => {
    const exact = await watch.inspect(watch.parse(html), async () => page(registered));
    expect(exact.conflicts).toEqual([]);
    expect(exact.matched).toEqual([]);
    const cosmetic = await watch.inspect(watch.parse(html), async (u) =>
      page(u.includes('page=1') ? { ...registered, title: 'Neuendorf - 2027.ics' } : unknown),
    );
    expect(cosmetic.matched).toEqual([catalogueKey(edition)]);
    const competing = await watch.inspect(watch.parse(html), async (u) =>
      page(
        u.includes('page=1') ? registered : { ...registered, downloadHref: unknown.downloadHref },
      ),
    );
    expect(competing.conflicts).toEqual([catalogueKey(edition)]);
  });
  it('withholds ambiguous, moved, missing or unsupported catalogue identities', async () => {
    for (const pair of [
      [registered, registered],
      [registered, { ...unknown, title: registered.title }],
      [unknown, { ...registered, title: 'Another_2027.ics' }],
      [unknown, { ...registered, fileType: 'pdf' }],
    ]) {
      const r = await watch.inspect(watch.parse(html), async () => page(pair.shift()));
      expect(r.matched).toEqual([]);
      expect(r.issues.join()).toContain('missing or ambiguous');
    }
  });
  it('isolates a broken annual listing and marks a new path with the same label as a conflict', async () => {
    const facts = watch.parse(html);
    const other = watch.parse(
      html.replace('2027', '2026').replace('id="one"', 'id="two"').replace('id=one', 'id=two'),
    );
    const r = await watch.inspect([...other, ...facts], async (u) => {
      if (u.includes('id=two')) throw Error('offline');
      return page(u.includes('page=1') ? registered : unknown);
    });
    expect(r.incomplete).toBe(true);
    expect(r.matched).toEqual([catalogueKey(edition)]);
    const renamed = await watch.inspect(facts, async (u) =>
      page(u.includes('page=1') ? { ...unknown, title: registered.title } : unknown),
    );
    expect(renamed.conflicts).toContain(catalogueKey(edition));
  });
  it('rejects unknown structure, deceptive origins, truncated pages and foreign children', async () => {
    for (const x of [
      '',
      html.replace('downloadItems', 'other'),
      html.replace('https://', 'https://evil.invalid/'),
      html.replace('2" component', '999" component'),
    ])
      expect(() => catalogueSections(x)).toThrow();
    for (const body of [
      '{',
      '{}',
      page({ ...registered, downloadHref: 'https://example.org/other' }),
      page(registered).replace('Count":2', 'Count":3'),
    ])
      await expect(watch.inspect(watch.parse(html), async () => body)).rejects.toThrow();
  });
  it('surfaces changed guide, rule and transition evidence and never advances announcement review', async () => {
    for (const source of koblenzDiscovery.filter((s) => !s.catalogue)) {
      const facts =
        source.id === 'press'
          ? ['/presse/2026-12-20-first/', '/presse/2026-08-28-dessauer-strasse/']
          : ['/future.pdf'];
      let reads = 0;
      const r = await source.inspect(facts, async () => {
        reads++;
        return '<main>Changed</main>';
      });
      expect(r.issues.length).toBeGreaterThan(0);
      expect(reads).toBe(source.id === 'press' ? 1 : 0);
    }
  });
});

it('accepts equivalent title separators only with matching district, section and coverage', async () => {
  const inspect = (title: string) =>
    watch.inspect(watch.parse(html), async (u) =>
      page(u.includes('page=1') ? { ...registered, title } : unknown),
    );
  for (const sep of [' – ', ' ‑ ', ' ‐ ', ' — ', ' - '])
    expect((await inspect(`Neuendorf${sep}2027.ics`)).matched).toEqual([catalogueKey(edition)]);
  for (const title of [
    'Neuendorf – 2028.ics',
    'Neuendorf-West – 2027.ics',
    'Neuendorf – 2027.pdf',
    'Neuendorf–2027.ics',
    'Altstadt – 2027.ics',
  ])
    expect((await inspect(title)).matched).toEqual([]);
});

it('matches the reviewed Altstadt – 2026.ics typography against the 2026 section', async () => {
  const district = koblenzServiceAreas.find((a) => a.areaName === 'Altstadt');
  const current = district?.editions.find((e) => e.editionId === 'calendar-2026');
  if (!district || !current) throw Error('Missing reviewed fixture');
  const source = calendarDiscovery([{ ...district, editions: [current] }]);
  const result = await source.inspect(source.parse(html.replace('2027', '2026')), async (u) =>
    page(
      u.includes('page=1')
        ? { ...registered, title: 'Altstadt – 2026.ics', downloadHref: current.calendarUrl }
        : unknown,
    ),
  );
  expect(result.matched).toEqual([catalogueKey(current)]);
});
