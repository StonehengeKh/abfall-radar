import { createApiClient } from '@abfall-radar/api-client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing';
import { defaultSettings, type HouseholdSetup } from '@/src/storage/settings';
import { writeSettings } from '@/src/storage/settings-repository';
import { modesFor } from '@/src/test/fixtures';
import { createGateway } from './gateway';
import { showReminder } from './reminder';
import { recoveryFrom } from './reminder-recovery';

/**
 * Reminders across the 2026/2027 calendar editions, through the real gateway and the real reminder.
 *
 * Only the network and the notification surface are replaced. The fake API applies the server's edition
 * rules — one published calendar per year, each read on its own, a `partial` request answered with the days
 * that were read and `meta.periods` naming the rest — so what is tested is everything the extension does
 * with a year boundary: which window it requests, which window it trusts, which day it asks about at
 * Europe/Berlin midnight, and what it says.
 *
 * The official dates are Koblenz-Neuendorf's, read from the operator's own files on 2026-12-20
 * (`ics-neuendorf.ics`, `neuendorf-2027.ics`): nothing between 2026-12-16 and 2027-01-01, Gelber Sack on
 * 2027-01-02, Altpapier on 2027-01-05, and one mobile drop-off for Schadstoffe and Elektrokleinteile at
 * Kirmesplatz (Am Ufer) on 2027-01-09, 08:00–10:00 local. The household rules are the transcribed shape of
 * the two published Koblenz tables (see `compat/ar-009-compatibility.test.ts`), for a confirmed Monday.
 * The expected days come from those publications, not from the code under test.
 */

const ORIGIN = 'http://127.0.0.1:3000';
const PROVIDER = 'koblenz-servicebetrieb';
const AREA = 'koblenz-neuendorf';

const SELECTION = { providerId: PROVIDER, serviceAreaId: AREA } as const;
const MONDAY: HouseholdSetup = { ...SELECTION, profile: 'both' as const, weekday: 1 };

type EditionYear = 2026 | 2027;
type EditionState = 'fresh' | 'stale' | 'unavailable' | 'invalid';

const curbside = (date: string, wasteType: string, title: string) => ({
  id: `${PROVIDER}-${AREA}-${wasteType}-${date}`,
  serviceAreaId: AREA,
  wasteType,
  date,
  title,
  source: 'municipal_ics',
  collectionMode: 'curbside',
  timing: { kind: 'all_day' },
});

const dropOff = (wasteType: string) => ({
  id: `${PROVIDER}-${AREA}-${wasteType}-2027-01-09`,
  serviceAreaId: AREA,
  wasteType,
  date: '2027-01-09',
  title: 'Schadstoffe / Elektrokleinteile',
  source: 'municipal_ics',
  collectionMode: 'mobile_drop_off',
  timing: {
    kind: 'time_window',
    startsAt: '2027-01-09T07:00:00Z',
    endsAt: '2027-01-09T09:00:00Z',
    timeZone: 'Europe/Berlin',
  },
  location: { name: 'Kirmesplatz (Am Ufer)' },
});

/** Each published calendar's events, as the API serves them. */
const OFFICIAL: Record<EditionYear, readonly ReturnType<typeof curbside | typeof dropOff>[]> = {
  2026: [
    curbside('2026-12-11', 'yellow_bag', 'Gelber Sack'),
    curbside('2026-12-15', 'paper', 'Altpapier'),
  ],
  2027: [
    curbside('2027-01-02', 'yellow_bag', 'Gelber Sack'),
    curbside('2027-01-05', 'paper', 'Altpapier'),
    dropOff('hazardous'),
    dropOff('small_electronics'),
  ],
};

const EDITION_RANGE: Record<EditionYear, { from: string; to: string }> = {
  2026: { from: '2026-01-01', to: '2026-12-31' },
  2027: { from: '2027-01-01', to: '2027-12-31' },
};

const isRead = (state: EditionState) => state === 'fresh' || state === 'stale';

const SOURCE = {
  name: 'Kommunaler Servicebetrieb',
  attribution: 'Kommunaler Servicebetrieb, Koblenz',
  landingPageUrl: 'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine/',
  replacementsSourceUrl: 'https://servicebetrieb.koblenz.de/downloads/f-2026.jpg',
  parityRuleSourceUrl: 'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine/',
  timeZone: 'Europe/Berlin',
};

const OUTGOING = {
  editionId: 'koblenz-2026',
  weekYear: 2026,
  coverage: { from: '2026-01-01', to: '2027-01-03' },
  replacementAuthority: { from: '2025-12-27', to: '2026-12-26' },
  parity: { even: 'bio', odd: 'residual' },
  replacements: [
    { nominalDate: '2026-12-21', actualDate: '2026-12-19', reason: 'Weihnachten I' },
    { nominalDate: '2026-12-22', actualDate: '2026-12-21', reason: 'Weihnachten I' },
    { nominalDate: '2026-12-23', actualDate: '2026-12-22', reason: 'Weihnachten I' },
    { nominalDate: '2026-12-24', actualDate: '2026-12-23', reason: 'Weihnachten I' },
    { nominalDate: '2026-12-25', actualDate: '2026-12-24', reason: 'Weihnachten I' },
  ],
  source: SOURCE,
  revision: '2026.2',
  announcementsReviewedThrough: '2026-09-23',
  checks: { table: 'verified', parityRule: 'verified', tableLink: 'verified' },
  verification: 'verified',
};

const ARRIVING = {
  ...OUTGOING,
  editionId: 'koblenz-2027',
  weekYear: 2027,
  coverage: { from: '2027-01-04', to: '2027-12-26' },
  replacementAuthority: { from: '2026-12-26', to: '2027-12-26' },
  parity: { even: 'residual', odd: 'bio' },
  replacements: [{ nominalDate: '2027-01-01', actualDate: '2027-01-02', reason: 'Neujahr' }],
  revision: '2027.1',
};

interface World {
  beforeCalendar?: () => Promise<void>;
  rulesFailure?: () => Response | undefined;
  retrievedAt?: string;
  /** What each published calendar does when it is read. Both healthy unless a test says otherwise. */
  editions: Record<EditionYear, EditionState>;
  /** A cancelled or changed collection, applied to what the API serves. */
  override?: (events: readonly ReturnType<typeof curbside | typeof dropOff>[]) => unknown[];
  /** Every collection-events request, as its query string. */
  readonly requests: URLSearchParams[];
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': status === 200 ? 'application/json' : 'application/problem+json' },
  });

const PROBLEM = {
  type: 'https://abfall-radar.dev/problems/upstream-source-unavailable',
  title: 'The upstream source is unavailable',
  status: 503,
  code: 'UPSTREAM_SOURCE_UNAVAILABLE',
};

/** The server's edition rules, reduced to the two Koblenz calendars. */
const collectionEvents = (world: World, query: URLSearchParams) => {
  const from = query.get('from') ?? '';
  const to = query.get('to') ?? '';
  const partial = query.get('coverage') === 'partial';
  const periods = ([2026, 2027] as const)
    .map((year) => {
      const own = EDITION_RANGE[year];
      const state = world.editions[year];
      const start = own.from > from ? own.from : from;
      const end = own.to < to ? own.to : to;

      return start > end ? null : { year, from: start, to: end, state };
    })
    .filter((period) => period !== null);
  const read = periods.filter((period) => isRead(period.state));

  if (read.length === 0 || (!partial && read.length < periods.length)) {
    return json(PROBLEM, 503);
  }

  const served = read.flatMap((period) =>
    OFFICIAL[period.year].filter((event) => event.date >= period.from && event.date <= period.to),
  );
  const stale = read.some((period) => period.state === 'stale');

  return json({
    data: world.override === undefined ? served : world.override(served),
    meta: {
      provider: { id: PROVIDER, name: 'Kommunaler Servicebetrieb', sourceKind: 'official_ics' },
      serviceArea: { id: AREA, locality: 'Koblenz', name: 'Neuendorf' },
      source: {
        name: 'Kommunaler Servicebetrieb',
        landingPageUrl:
          'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine-digital/',
        attribution: 'Kommunaler Servicebetrieb, Koblenz',
        timeZone: 'Europe/Berlin',
      },
      retrievedAt: world.retrievedAt ?? '2026-12-18T05:00:00.000Z',
      validFrom: '2026-01-01',
      validTo: '2027-12-31',
      freshness: stale ? 'stale' : 'fresh',
      coverage: { wasteTypes: [...ALL_SOURCE_TYPES], collectionModes: modesFor(ALL_SOURCE_TYPES) },
      range: { from, to },
      periods: periods.map(({ from: start, to: end, state }) => ({ from: start, to: end, state })),
      editions: read.map((period) => ({
        id: `calendar-${period.year}`,
        retrievedAt: world.retrievedAt ?? '2026-12-18T05:00:00.000Z',
      })),
    },
  });
};

const worldOf = (editions: Partial<World['editions']> = {}): World => ({
  editions: { 2026: 'fresh', 2027: 'fresh', ...editions },
  requests: [],
});

const gatewayFor = (world: World, now: () => Date) =>
  createGateway({
    client: createApiClient({
      baseUrl: ORIGIN,
      fetch: async (url) => {
        const path = String(url).slice(ORIGIN.length);
        const query = new URLSearchParams(path.slice(path.indexOf('?') + 1));

        if (path.includes('/collection-events')) {
          await world.beforeCalendar?.();
          world.requests.push(query);

          return collectionEvents(world, query);
        }

        if (path.includes('/household-rules')) {
          const failure = world.rulesFailure?.();
          if (failure) return failure;
          return json({
            data: {
              providerId: PROVIDER,
              cityId: 'koblenz',
              editions: [OUTGOING, ARRIVING],
              checkedAt: '2026-12-18T08:00:00.000Z',
            },
          });
        }

        if (path.includes('/service-areas')) {
          return json({
            data: [
              {
                id: AREA,
                providerId: PROVIDER,
                cityId: 'koblenz',
                locality: 'Koblenz',
                name: 'Neuendorf',
                collectionEvents: {
                  availability: 'available',
                  timeZone: 'Europe/Berlin',
                  validity: { from: '2026-01-01', to: '2027-12-31' },
                },
              },
            ],
          });
        }

        return json({
          data: [{ id: PROVIDER, name: 'Kommunaler Servicebetrieb', sourceKind: 'official_ics' }],
        });
      },
    }),
    logger: { warn: () => {} },
    now,
  });

const ALL_SOURCE_TYPES = [
  'christmas_tree',
  'green_waste',
  'hazardous',
  'paper',
  'small_electronics',
  'yellow_bag',
] as const;

const ALL_TYPES = [
  'residual',
  'bio',
  'paper',
  'yellow_bag',
  'green_waste',
  'small_electronics',
  'hazardous',
  'christmas_tree',
] as const;

const settle = async (household: HouseholdSetup | null = MONDAY) => {
  await writeSettings({
    ...defaultSettings,
    selection: SELECTION,
    visibleWasteTypes: [...ALL_TYPES],
    household,
  });
};

interface Shown {
  readonly id: string;
  readonly title: string;
  readonly message: string;
}

/** Runs the real reminder at one instant and returns what it showed, if anything. */
const remindAt = async (instant: string, world: World = worldOf()): Promise<Shown | undefined> => {
  const at = new Date(instant);
  const created = vi.spyOn(fakeBrowser.notifications, 'create');

  await showReminder({ gateway: gatewayFor(world, () => at), now: () => at });

  const call = created.mock.calls.at(-1);

  created.mockRestore();

  if (call === undefined) {
    return undefined;
  }

  const [id, options] = call as unknown as [string, { title: string; message: string }];

  return { id, title: options.title, message: options.message };
};

const CALCULATED = 'Berechnet aus den Regeln des Betriebs und deinem bestätigten Abfuhrtag.';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('household eligibility with no popup visit', () => {
  const legacy = {
    ...defaultSettings,
    version: 4,
    selection: SELECTION,
    household: { ...SELECTION, weekday: 1 },
  };

  it('does not tell a v4 household to put out an unconfirmed brown bin on December 19', async () => {
    await fakeBrowser.storage.local.set({ settings: legacy });
    expect(await remindAt('2026-12-18T16:59:58Z')).toBeUndefined();
  });

  it.each(['grey', 'unsure', null, 'invalid'] as const)(
    'keeps a %s profile off without relying on the popup',
    async (profile) => {
      await fakeBrowser.storage.local.set({
        settings: { ...legacy, version: 5, household: { ...legacy.household, profile } },
      });
      expect(await remindAt('2026-12-18T16:59:58Z')).toBeUndefined();
      // The January window is a new retrieval, not the December response after expiry.
      const current = { ...worldOf(), retrievedAt: '2027-01-01T16:30:00.000Z' };
      expect((await remindAt('2027-01-01T17:00:00Z', current))?.title).toBe('Morgen: Gelber Sack');
    },
  );
  it('cannot grant a legacy confirmation on failed writeback or next read', async () => {
    await fakeBrowser.storage.local.set({ settings: legacy });
    vi.spyOn(fakeBrowser.storage.local, 'set').mockRejectedValueOnce(Error('quota'));
    expect(await remindAt('2026-12-18T16:59:58Z')).toBeUndefined();
    expect(await remindAt('2026-12-18T16:59:58Z')).toBeUndefined();
    expect((await fakeBrowser.storage.local.get('settings')).settings).toEqual({
      ...legacy,
      version: 5,
      household: { ...legacy.household, profile: null },
    });
  });
  it('keeps an independent official collection eligible during migration', async () => {
    await fakeBrowser.storage.local.set({ settings: legacy });
    expect(await remindAt('2027-01-01T17:00:00Z')).toMatchObject({
      id: 'koblenz-neuendorf:2027-01-02',
      title: 'Morgen: Gelber Sack',
    });
  });
});

describe('a Neuendorf Monday household across the year boundary', () => {
  /**
   * The six Monday cases, each reminded the evening before at 18:00 local. Nominal Monday 2026-12-21 is
   * ISO 2026-W52 (even, Bio) brought forward to Saturday; 2026-12-28 is 2026-W53 (odd, Rest) under the
   * outgoing table; 2027-01-04 is 2027-W01, where the arriving table inverts the parity.
   */
  it.each([
    ['2026-12-18T17:00:00.000Z', '2026-12-19', 'Biotonne'],
    ['2026-12-27T17:00:00.000Z', '2026-12-28', 'Restabfall'],
    ['2027-01-03T17:00:00.000Z', '2027-01-04', 'Biotonne'],
    ['2027-01-10T17:00:00.000Z', '2027-01-11', 'Restabfall'],
    ['2027-01-17T17:00:00.000Z', '2027-01-18', 'Biotonne'],
    ['2027-01-24T17:00:00.000Z', '2027-01-25', 'Restabfall'],
  ])('at %s reminds about %s: %s, marked as calculated', async (instant, day, bin) => {
    await settle();

    const shown = await remindAt(instant);

    expect(shown).toMatchObject({ id: `${AREA}:${day}`, title: `Morgen: ${bin}` });
    expect(shown?.message).toContain(CALCULATED);
  });

  it('says nothing for the nominal Monday the Christmas collection was moved off', async () => {
    await settle();

    expect(await remindAt('2026-12-20T17:00:00.000Z')).toBeUndefined();
  });

  it('never moves an official date with a household replacement', async () => {
    // 2027-01-01 is a household replacement's nominal date (Neujahr, Friday route). The official Gelber
    // Sack on 2027-01-02 is the operator's own date and is announced as itself, not as a calculated bin.
    await settle(MONDAY);

    const shown = await remindAt('2027-01-01T17:00:00.000Z');

    expect(shown).toMatchObject({ id: `${AREA}:2027-01-02`, title: 'Morgen: Gelber Sack' });
    expect(shown?.message).not.toContain(CALCULATED);
  });
});

describe('official reminders at the Europe/Berlin new-year midnight', () => {
  it('on 31 December, one second before local midnight, asks about 1 January: nothing is scheduled', async () => {
    await settle(null);

    expect(await remindAt('2026-12-31T22:59:59.000Z')).toBeUndefined();
  });

  it('at local midnight it is already 1 January, so it announces the Gelber Sack of 2 January', async () => {
    await settle(null);

    expect(await remindAt('2026-12-31T23:00:00.000Z')).toMatchObject({
      id: `${AREA}:2027-01-02`,
      title: 'Morgen: Gelber Sack',
    });
  });

  it('announces the first January date from the evening of 1 January, reading only the new calendar', async () => {
    await settle(null);

    const world = worldOf({ 2026: 'unavailable' });

    expect(await remindAt('2027-01-01T17:00:00.000Z', world)).toMatchObject({
      title: 'Morgen: Gelber Sack',
    });
    // The window starts in 2027, so the outgoing calendar's outage never reaches this reminder.
    expect(world.requests.every((query) => (query.get('from') ?? '') >= '2027-01-01')).toBe(true);
  });

  it('always asks the API for partial coverage, so one failed year cannot withhold the other', async () => {
    await settle(null);

    const world = worldOf();

    await remindAt('2026-12-31T17:00:00.000Z', world);

    expect(world.requests.map((query) => query.get('coverage'))).toEqual(['partial']);
    expect(world.requests[0]?.get('from')).toBe('2026-12-31');
    expect((world.requests[0]?.get('to') ?? '') > '2027-01-02').toBe(true);
  });
});

describe('one calendar edition missing', () => {
  it('says nothing about 2 January when the 2027 calendar cannot be read, rather than "nothing scheduled"', async () => {
    await settle(null);

    // On 1 January the whole window is in 2027, so no day can be read and the refresh fails outright.
    expect(
      await remindAt('2027-01-01T17:00:00.000Z', worldOf({ 2027: 'unavailable' })),
    ).toBeUndefined();
  });

  it('still reminds about a December household bin when the 2027 calendar cannot be read', async () => {
    await settle(MONDAY);

    expect(
      await remindAt('2026-12-27T17:00:00.000Z', worldOf({ 2027: 'unavailable' })),
    ).toMatchObject({
      title: 'Morgen: Restabfall',
    });
  });

  it('keeps the household bins when an invalid 2027 calendar arrives', async () => {
    await settle(MONDAY);

    expect(await remindAt('2027-01-03T17:00:00.000Z', worldOf({ 2027: 'invalid' }))).toMatchObject({
      title: 'Morgen: Biotonne',
    });
  });

  it('announces an official date from a stale but still served calendar', async () => {
    await settle(null);

    expect(await remindAt('2027-01-04T17:00:00.000Z', worldOf({ 2027: 'stale' }))).toMatchObject({
      title: 'Morgen: Altpapier',
    });
  });
});

describe('several categories on one day', () => {
  it('names both waste types of the one drop-off on 9 January', async () => {
    await settle(null);

    const shown = await remindAt('2027-01-08T17:00:00.000Z');

    expect(shown?.title).toBe('Morgen: Schadstoffe und Elektrokleinteile');
    expect(shown?.message).toContain('Kirmesplatz (Am Ufer)');
  });

  it('names only the waste types the person has chosen to see', async () => {
    await writeSettings({
      ...defaultSettings,
      selection: SELECTION,
      visibleWasteTypes: ['small_electronics'],
      household: null,
    });

    expect((await remindAt('2027-01-08T17:00:00.000Z'))?.title).toBe('Morgen: Elektrokleinteile');
  });

  it('names one collection once even when the API lists it twice', async () => {
    await settle(null);

    const world = worldOf();

    world.override = (events) => [
      ...events,
      ...events.filter((event) => event.date === '2027-01-05'),
    ];

    expect((await remindAt('2027-01-04T17:00:00.000Z', world))?.title).toBe('Morgen: Altpapier');
  });
});

describe('corrections and cancellations', () => {
  it('says nothing about a collection the operator cancelled', async () => {
    await settle(null);

    const world = worldOf();

    world.override = (events) => events.filter((event) => event.date !== '2027-01-05');

    expect(await remindAt('2027-01-04T17:00:00.000Z', world)).toBeUndefined();
  });

  it('follows a collection the operator moved', async () => {
    await settle(null);

    const world = worldOf();

    world.override = (events) =>
      events.map((event) =>
        event.date === '2027-01-05'
          ? { ...event, id: `${event.id}-moved`, date: '2027-01-07' }
          : event,
      );

    expect(await remindAt('2027-01-04T17:00:00.000Z', world)).toBeUndefined();
    expect(await remindAt('2027-01-06T17:00:00.000Z', world)).toMatchObject({
      title: 'Morgen: Altpapier',
    });
  });
});

describe('cache and refresh across the boundary', () => {
  it('refreshes a December cache that stops before January, once January is published', async () => {
    await settle(null);

    // 20 December: January cannot be read, so the cached schedule is complete only through 31 December.
    const before = worldOf({ 2027: 'unavailable' });

    await remindAt('2026-12-20T17:00:00.000Z', before);

    // 1 January: the cache does not cover 2 January, so the reminder refreshes rather than trusting it.
    const after = worldOf();

    expect(await remindAt('2027-01-01T17:00:00.000Z', after)).toMatchObject({
      title: 'Morgen: Gelber Sack',
    });
    expect(after.requests).toHaveLength(1);
  });

  it('announces one morning once across a cached and a refreshed run', async () => {
    await settle(null);

    const world = worldOf();

    expect(await remindAt('2027-01-01T17:00:00.000Z', world)).toBeDefined();
    expect(await remindAt('2027-01-01T17:30:00.000Z', world)).toBeUndefined();
  });

  it('does not ask about the confirmed household again when the location changes', async () => {
    await settle(MONDAY);

    await writeSettings({
      ...defaultSettings,
      selection: { providerId: PROVIDER, serviceAreaId: 'koblenz-oberwerth' },
      visibleWasteTypes: [...ALL_TYPES],
      // The confirmed weekday belongs to Neuendorf and is never carried to another district.
      household: null,
    });

    expect(await remindAt('2026-12-27T17:00:00.000Z')).toBeUndefined();
  });
});

describe('the last opportunity for the New Year reminder', () => {
  const friday = { ...SELECTION, weekday: 5, profile: 'both' } as const;
  const evening = '2027-01-01T16:59:58Z';
  const combined = 'Morgen: Restabfall und Gelber Sack';
  const official = 'Morgen: Gelber Sack';
  const busy = (retry = '0') =>
    new Response(
      JSON.stringify({
        type: 'urn:abfall-radar:problem:service-busy',
        title: 'Service busy',
        code: 'SERVICE_BUSY',
        status: 503,
        instance: '/api/v1/test',
        requestId: 'busy-test',
        detail: 'Please try again later.',
      }),
      {
        status: 503,
        headers: { 'content-type': 'application/problem+json', 'Retry-After': retry },
      },
    );
  const healthy = () => ({ ...worldOf(), retrievedAt: '2027-01-01T16:30:00.000Z' });
  const barrier = () => {
    let release!: () => void;
    const promise = new Promise<void>((done) => {
      release = done;
    });
    return { release, promise };
  };
  it.each(['grey', 'unsure', null] as const)(
    'includes a newly confirmed Friday during an official read from %s',
    async (profile) => {
      await settle({ ...friday, profile });
      const held = barrier(),
        started = barrier();
      const world = healthy();
      const run = remindAt(evening, {
        ...world,
        beforeCalendar: async () => {
          started.release();
          await held.promise;
        },
      });
      await started.promise;
      await settle(friday);
      held.release();
      expect((await run)?.title).toBe(combined);
      expect(await remindAt(evening, world)).toBeUndefined();
    },
  );
  it('recovers the calculated part after one transient rejection before consuming the morning', async () => {
    await settle(friday);
    let tries = 0;
    const world = { ...healthy(), rulesFailure: () => (++tries === 1 ? busy() : undefined) };
    expect((await remindAt(evening, world))?.title).toBe(combined);
    expect(tries).toBe(2);
    expect(await remindAt(evening, world)).toBeUndefined();
  });
  it.each(['grey', null] as const)(
    'leaves only official evidence after a late change to %s',
    async (profile) => {
      await settle(friday);
      const started = barrier(),
        held = barrier();
      const run = remindAt(evening, {
        ...healthy(),
        beforeCalendar: async () => {
          started.release();
          await held.promise;
        },
      });
      await started.promise;
      await settle({ ...friday, profile });
      held.release();
      expect((await run)?.title).toBe(official);
    },
  );

  it.each([
    'gain',
    'disable',
    'withdraw',
    'switch',
    'midnight',
    'cancel',
    'restart',
    'overlap',
  ] as const)('rechecks the complete decision during recovery (%s)', async (change) => {
    const current = { ...friday, profile: 'grey' } as const;
    await settle(change === 'gain' ? current : friday);
    let at = new Date(evening),
      attempts = 0;
    const now = () => at;
    const world: World = {
      ...healthy(),
      rulesFailure: () => (change !== 'gain' && ++attempts === 1 ? busy('1') : undefined),
    };
    const gateway = gatewayFor(world, now);
    if (change === 'gain') {
      const list = gateway.listCollectionEvents;
      vi.spyOn(gateway, 'listCollectionEvents').mockImplementationOnce(async (input) => {
        await list(input);
        return {
          ok: false,
          failure: {
            kind: 'invalid_response',
            operation: 'listCollectionEvents',
            status: 503,
            retryAfterMs: 1000,
          },
        };
      });
    }
    const created = vi.spyOn(fakeBrowser.notifications, 'create');
    const waiting = barrier(),
      resume = barrier();
    const run = showReminder({
      gateway,
      now,
      waitForRetry: (ms) => {
        expect(ms).toBeGreaterThanOrEqual(1000);
        expect(ms).toBeLessThanOrEqual(1150);
        waiting.release();
        return resume.promise;
      },
    });
    await waiting.promise;
    expect(created).not.toHaveBeenCalled();
    let expected: string | undefined = combined;
    switch (change) {
      case 'gain':
        await settle(friday);
        await settle(current);
        await settle(friday);
        break;
      case 'disable':
        await writeSettings({
          ...defaultSettings,
          selection: SELECTION,
          remindersEnabled: false,
          household: friday,
        });
        expected = undefined;
        break;
      case 'switch':
        await writeSettings({
          ...defaultSettings,
          selection: { ...SELECTION, serviceAreaId: 'koblenz-kesselheim' },
          household: null,
        });
        expected = undefined;
        break;
      case 'withdraw':
        await settle(current);
        expected = official;
        break;
      case 'midnight':
        at = new Date('2027-01-02T00:00:00Z');
        expected = undefined;
        break;
      case 'cancel':
        world.override = (events) => events.filter((event) => event.date !== '2027-01-02');
        world.retrievedAt = '2027-01-01T16:59:52.000Z';
        expected = 'Morgen: Restabfall';
        break;
      case 'restart': {
        const names = await fakeBrowser.alarms.getAll();
        const ticket = names.map((a) => recoveryFrom(a.name)).find(Boolean);
        expect(ticket).toBeDefined();
        at = new Date(at.getTime() + 30000);
        await showReminder({ gateway: gatewayFor(world, now), now }, ticket);
        expect(created).toHaveBeenCalledOnce();
        break;
      }
      case 'overlap':
        await showReminder({ gateway, now });
        break;
    }
    resume.release();
    await run;
    if (expected) {
      expect(created).toHaveBeenCalledExactlyOnceWith(
        'koblenz-neuendorf:2027-01-02',
        expect.objectContaining({ title: expected }),
      );
    } else expect(created).not.toHaveBeenCalled();
    if (change === 'cancel') expect(world.requests).toHaveLength(2);
  });

  it('respects excessive server deadlines without losing independent official dates', async () => {
    await settle(friday);
    let count = 0;
    expect(
      (
        await remindAt(evening, {
          ...healthy(),
          rulesFailure: () => {
            count++;
            return busy('999999999999999999999');
          },
        })
      )?.title,
    ).toBe(official);
    expect(count).toBe(1);
  });
  it('preserves the independent official collection after exhausting one retry', async () => {
    await settle(friday);
    let tries = 0;
    const world = {
      ...healthy(),
      rulesFailure: () => {
        tries++;
        return busy();
      },
    };
    expect((await remindAt(evening, world))?.title).toBe(official);
    expect(tries).toBe(2);
  });
});
