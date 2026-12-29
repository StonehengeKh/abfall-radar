import { describe, expect, it } from 'vitest';
import { createFakeFetch, createMutableClock } from '../../test/fake-fetch';
import { allDayEvent, buildCalendar, timedEvent } from '../../test/ics-fixtures';
import { FRESH_TTL_MS } from '../source-cache';
import { koblenzStadtmitteManifest } from './manifest';
import { createKoblenzScheduleProvider } from './provider';

const AREA = 'koblenz-stadtmitte';

const START = new Date('2026-07-29T08:14:02.000Z');

const YEAR_2026 = { from: '2026-01-01', to: '2026-12-31' } as const;

/**
 * Most of 2026, ending before the 2027 edition's reach: a collection moved across the boundary may be printed in
 * the 2027 file up to a month early, so a range that touches December also reads that file.
 */
const BEFORE_DECEMBER = { from: '2026-01-01', to: '2026-11-30' } as const;

const calendarBody = buildCalendar({
  events: [
    allDayEvent({ uid: 'paper', summary: 'Altpapier', date: '20260814', endDate: '20260815' }),
    timedEvent({
      uid: 'combined',
      summary: 'Schadstoffe / Elektrokleinteile',
      start: '20260321T100000Z',
      end: '20260321T120000Z',
      location: 'Rizzastraße Ecke  Südallee ',
    }),
  ],
});

const createProvider = (body = calendarBody) => {
  const fake = createFakeFetch([{ body }]);
  const clock = createMutableClock(START);

  return {
    provider: createKoblenzScheduleProvider({ fetch: fake.fetch, clock }),
    fake,
    clock,
  };
};

describe('the Koblenz provider surface', () => {
  it('identifies itself with the verified provider identifier and operator name', () => {
    const { provider } = createProvider();

    expect(provider.id).toBe('koblenz-servicebetrieb');
    expect(provider.name).toBe('Kommunaler Servicebetrieb');
  });

  it('returns every official area the operator publishes, with official naming', async () => {
    const { provider } = createProvider();
    const districts = await provider.getDistricts();

    // The operator's published list, transcribed from the source on 2026-09-16. Written out rather
    // than derived from the manifest under test, so dropping an area fails here.
    const expected = [
      'Altstadt',
      'Arenberg',
      'Arzheim',
      'Asterstein',
      'Bubenheim',
      'Ehrenbreitstein',
      'Goldgrube',
      'Güls 1',
      'Güls 2',
      'Horchheim',
      'Horchheimer Höhe',
      'Immendorf',
      'Industriegebiet Rheinhafen',
      'Karthause 1',
      'Karthause 2',
      'Karthause 3',
      'Kesselheim',
      'Lay',
      'Lützel',
      'Metternich 1',
      'Metternich 2',
      'Moselweiss',
      'Neuendorf',
      'Niederberg',
      'Oberwerth',
      'Pfaffendorf',
      'Pfaffendorfer Höhe',
      'Rauental',
      'Rübenach 1',
      'Rübenach 2',
      'Stadtmitte',
      'Stolzenfels',
      'Vorstadt',
      'Wallersheim',
    ];

    expect(districts.map((district) => district.name)).toEqual(expected);
    // The numbered subdivisions are distinct areas, not one area with a suffix.
    expect(districts.filter((district) => district.name.startsWith('Karthause'))).toHaveLength(3);
  });

  it('gives every area a stable, unique identity under one city', async () => {
    const { provider } = createProvider();
    const districts = await provider.getDistricts();
    const ids = districts.map((district) => district.id);

    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(districts.map((district) => district.cityId))).toEqual(new Set(['koblenz']));
    expect(new Set(districts.map((district) => district.providerId))).toEqual(
      new Set(['koblenz-servicebetrieb']),
    );
    // Identity is derived from the city and the operator's own slug, never from the display name.
    expect(ids.every((id) => /^koblenz-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id))).toBe(true);
    expect(ids).toContain('koblenz-neuendorf');
    expect(ids).toContain('koblenz-stadtmitte');
  });

  it('serves Horchheimer Höhe, which the operator does publish under an irregular file name', () => {
    const { provider } = createProvider();
    const area = provider.findServiceArea('koblenz-horchheimer-hoehe');

    // Listed as without a calendar until 2026-12-20, because nobody had probed `ics-horch.-hoehe.ics`.
    expect(area?.editions.map((edition) => edition.calendarUrl)).toEqual([
      'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine-digital/entsorgungstermine-2026-digital/ics-horch.-hoehe.ics',
      'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine-digital/entsorgungstermine-2027-digital/horchheimer-hoehe-2027.ics',
    ]);
  });

  it('resolves every area to its own editions, one per published year', async () => {
    const { provider } = createProvider();
    const districts = await provider.getDistricts();
    const areas = districts
      .map((district) => provider.findServiceArea(district.id))
      .filter((area) => area !== undefined);
    const editions = areas.flatMap((area) => area.editions);

    expect(areas).toHaveLength(34);
    expect(editions).toHaveLength(68);
    // No two editions share a calendar URL, so no area can serve another area's collection days.
    expect(new Set(editions.map((edition) => edition.calendarUrl)).size).toBe(editions.length);

    for (const area of areas) {
      expect(
        area.editions.map((edition) => [edition.editionId, edition.validFrom, edition.validTo]),
      ).toEqual([
        ['calendar-2026', '2026-01-01', '2026-12-31'],
        ['calendar-2027', '2027-01-01', '2027-12-31'],
      ]);
      expect(area.editions.every((edition) => edition.serviceAreaId === area.serviceAreaId)).toBe(
        true,
      );
    }

    expect(
      provider.findServiceArea('koblenz-neuendorf')?.editions.map((edition) => edition.calendarUrl),
    ).toEqual([
      'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine-digital/entsorgungstermine-2026-digital/ics-neuendorf.ics',
      'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine-digital/entsorgungstermine-2027-digital/neuendorf-2027.ics',
    ]);
    expect(
      provider
        .findServiceArea('koblenz-industriegebiet-rheinhafen')
        ?.editions.map((edition) => edition.calendarUrl),
    ).toEqual([
      'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine-digital/entsorgungstermine-2026-digital/ics-industriegebiet.ics',
      'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine-digital/entsorgungstermine-2027-digital/industriegebiet-2027.ics',
    ]);
  });

  it('records coverage per area and edition rather than copying one area across the catalogue', () => {
    const { provider } = createProvider();
    const rheinhafen = provider.findServiceArea('koblenz-industriegebiet-rheinhafen');
    const neuendorf = provider.findServiceArea('koblenz-neuendorf');

    // Verified against each area's own published calendars: the industrial estate publishes neither a
    // hazardous collection nor a Christmas-tree collection, and declaring one would overstate it.
    expect(rheinhafen?.editions.map((edition) => edition.coverage)).toEqual([
      ['paper', 'yellow_bag', 'green_waste'],
      ['paper', 'yellow_bag', 'green_waste'],
    ]);
    expect(neuendorf?.editions[1]?.coverage).toEqual([
      'paper',
      'yellow_bag',
      'green_waste',
      'christmas_tree',
      'hazardous',
      'small_electronics',
    ]);
  });

  it.each([
    ['the verified area', AREA, true],
    ['an area this operator does not serve', 'trier-mitte', false],
  ])('resolves a source for %s', (_reason, serviceAreaId, expected) => {
    const { provider } = createProvider();

    expect(provider.findServiceArea(serviceAreaId) !== undefined).toBe(expected);
  });
});

describe('retrieving a schedule', () => {
  it('returns normalized events with full provenance from the manifest', async () => {
    const { provider } = createProvider();
    const result = await provider.getCollectionSchedule(AREA, BEFORE_DECEMBER);

    expect(result.freshness).toBe('fresh');
    expect(result.retrievedAt).toBe(START.toISOString());
    // The declared envelope of every edition, independent of the range asked about.
    expect(result.validFrom).toBe('2026-01-01');
    expect(result.validTo).toBe('2027-12-31');
    expect(result.periods).toEqual([{ ...BEFORE_DECEMBER, state: 'fresh' }]);
    // A range the 2027 edition cannot reach never reads it.
    expect(result.editions.map((edition) => edition.editionId)).toEqual(['calendar-2026']);
    expect(result.provenance).toEqual({
      name: 'Kommunaler Servicebetrieb',
      landingPageUrl:
        'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine-digital/',
      attribution: 'Kommunaler Servicebetrieb, Koblenz',
      timeZone: 'Europe/Berlin',
    });
    expect(result.coverage.wasteTypes).toEqual(koblenzStadtmitteManifest.coverage);
    expect(result.staleWarning).toBeUndefined();
  });

  it('expands the combined entry, so two upstream entries yield three events', async () => {
    const { provider } = createProvider();
    const { events } = await provider.getCollectionSchedule(AREA, BEFORE_DECEMBER);

    expect(events).toHaveLength(3);
    expect(events.map((event) => event.type).toSorted()).toEqual([
      'hazardous',
      'paper',
      'small_electronics',
    ]);
  });

  it('never exposes the calendar download URL in its provenance', async () => {
    const { provider } = createProvider();
    const result = await provider.getCollectionSchedule(AREA, BEFORE_DECEMBER);

    expect(JSON.stringify(result)).not.toContain('ics-stadtmitte.ics');
    expect(result.provenance.landingPageUrl).not.toContain('.ics');
  });

  it('declares coverage from the manifest rather than from the events it returned', async () => {
    const { provider } = createProvider(
      buildCalendar({ events: [allDayEvent({ summary: 'Altpapier', date: '20260814' })] }),
    );
    const result = await provider.getCollectionSchedule(AREA, BEFORE_DECEMBER);

    expect(result.events).toHaveLength(1);
    // Only paper came back, but the source still covers six waste types.
    expect(result.coverage.wasteTypes).toHaveLength(6);
  });

  it('serves a second request inside the TTL without another upstream request', async () => {
    const { provider, fake, clock } = createProvider();

    const first = await provider.getCollectionSchedule(AREA, BEFORE_DECEMBER);

    clock.advance(FRESH_TTL_MS - 1);

    const second = await provider.getCollectionSchedule(AREA, BEFORE_DECEMBER);

    expect(fake.callCount()).toBe(1);
    // The identical retrieval timestamp is the observable proof the cache served it.
    expect(second.retrievedAt).toBe(first.retrievedAt);
  });

  it('reports an upstream failure per edition when nothing has ever been retrieved', async () => {
    const fake = createFakeFetch([{ status: 503 }]);
    const provider = createKoblenzScheduleProvider({
      fetch: fake.fetch,
      clock: createMutableClock(START),
    });
    const result = await provider.getCollectionSchedule(AREA, BEFORE_DECEMBER);

    expect(result.events).toEqual([]);
    expect(result.retrievedAt).toBeUndefined();
    expect(result.periods).toEqual([{ ...BEFORE_DECEMBER, state: 'unavailable' }]);
    expect(result.editions).toMatchObject([
      {
        editionId: 'calendar-2026',
        status: 'failed',
        failure: { kind: 'unavailable', reason: 'status-rejected' },
      },
    ]);
  });

  it('reports a content failure as invalid rather than unavailable', async () => {
    const fake = createFakeFetch([{ body: buildCalendar({ zoneLines: [] }) }]);
    const provider = createKoblenzScheduleProvider({
      fetch: fake.fetch,
      clock: createMutableClock(START),
    });
    const result = await provider.getCollectionSchedule(AREA, BEFORE_DECEMBER);

    expect(result.periods).toEqual([{ ...BEFORE_DECEMBER, state: 'invalid' }]);
    expect(result.editions).toMatchObject([
      { status: 'failed', failure: { kind: 'invalid', reason: 'zone-missing' } },
    ]);
  });

  it('also reads the 2027 edition for a range reaching December, and refuses a 2026 body served there', async () => {
    const { provider, fake } = createProvider();
    const result = await provider.getCollectionSchedule(AREA, YEAR_2026);

    expect(fake.callCount()).toBe(2);
    // The fake answers both addresses with the same 2026 calendar, which cannot be the 2027 file.
    expect(result.editions).toMatchObject([
      { editionId: 'calendar-2026', status: 'read' },
      { editionId: 'calendar-2027', status: 'failed', failure: { reason: 'edition-mismatch' } },
    ]);
    // 2026 itself is answered in full; the 2027 file is not responsible for any day of it.
    expect(result.periods).toEqual([{ ...YEAR_2026, state: 'fresh' }]);
  });
});
