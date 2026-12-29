import type {
  OfficialScheduleProvider,
  OfficialScheduleResult,
} from '@abfall-radar/data-providers';
import type { FetchLike } from '@abfall-radar/data-providers/node';
import type { CollectionEvent } from '@abfall-radar/domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiApp } from '../../app';
import { buildTestApp } from '../../test/build-test-app';

/**
 * What the route refuses to serialize, whatever its provider hands it.
 *
 * Closure review of Phase 3 revision 2, findings 1 and 1b: a provider result with a curbside hazardous event and
 * the source's own mobile-only declaration was answered `200`. A client built before the declared modes existed
 * (the frozen AR-009 contract) accepts such an event and acts on it, so the API is the last boundary older consumers
 * have. Every case here is a real provider result with one fault injected after reconciliation; the expected
 * answer is the documented `502 UPSTREAM_SOURCE_INVALID` in both coverage modes, and an untouched result is the
 * control.
 */

const CRLF = '\r\n';
const EVENTS =
  '/api/v1/providers/koblenz-servicebetrieb/service-areas/koblenz-neuendorf/collection-events';
const RANGE = 'from=2026-12-20&to=2026-12-31';

const vevent = (uid: string, date: string, summary: string) => [
  'BEGIN:VEVENT',
  `UID:${uid}`,
  'DTSTAMP:20260901T000000Z',
  `DTSTART;VALUE=DATE:${date.replaceAll('-', '')}`,
  `SUMMARY:${summary}`,
  'LOCATION:Neuendorf',
  'SEQUENCE:1',
  'STATUS:CONFIRMED',
  'END:VEVENT',
];

const calendar = (...entries: string[][]) =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//test//EN',
    'METHOD:PUBLISH',
    'X-WR-TIMEZONE:Europe/Berlin',
    ...entries.flat(),
    'END:VCALENDAR',
    '',
  ].join(CRLF);

const PUBLISHED = {
  2026: calendar(vevent('x', '2026-12-21', 'Altpapier'), vevent('y', '2026-12-29', 'Gelber Sack')),
  2027: calendar(vevent('z', '2027-01-07', 'Altpapier')),
};

let app: ApiApp | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  await app?.close();
  app = undefined;
});

type Fault = (result: OfficialScheduleResult) => OfficialScheduleResult;

/** The real app and provider, with `fault` applied to every result the provider returns. */
const withFault = async (fault: Fault) => {
  const fetch: FetchLike = async (input) => {
    const url = String(input instanceof Request ? input.url : input);

    return new Response(url.includes('2027') ? PUBLISHED[2027] : PUBLISHED[2026], {
      headers: { 'content-type': 'text/calendar' },
    });
  };

  app = await buildTestApp({
    providerRuntime: { fetch, clock: { now: () => new Date('2026-12-20T09:00:00Z') } },
  });

  const official = app.providerCatalogue.find(
    (entry): entry is typeof entry & { provider: OfficialScheduleProvider } =>
      'getCollectionSchedule' in entry.provider,
  )?.provider;

  if (official === undefined) {
    throw new Error('expected the official provider in the catalogue');
  }

  const original = official.getCollectionSchedule.bind(official);

  vi.spyOn(official, 'getCollectionSchedule').mockImplementation(async (area, range) =>
    fault(await original(area, range)),
  );

  const local = app;

  return async (coverage?: 'complete' | 'partial') => {
    const response = await local.inject({
      method: 'GET',
      url: `${EVENTS}?${RANGE}${coverage === undefined ? '' : `&coverage=${coverage}`}`,
    });
    const body = response.json();

    return {
      status: response.statusCode,
      code: body.code as string | undefined,
      events: ((body.data ?? []) as { id: string; date: string; wasteType: string }[]).map(
        (event) => `${event.date} ${event.wasteType}`,
      ),
    };
  };
};

const firstEvent = (result: OfficialScheduleResult): CollectionEvent => {
  const [first] = result.events;

  if (first === undefined) {
    throw new Error('expected a reconciled collection');
  }

  return first;
};

const withEvents = (result: OfficialScheduleResult, events: CollectionEvent[]) => ({
  ...result,
  events,
});

const dropOff = (
  result: OfficialScheduleResult,
  overrides: {
    startsAt?: string;
    endsAt?: string;
    timeZone?: string;
    id?: string;
    place?: string;
  } = {},
): CollectionEvent => {
  const base = firstEvent(result);

  return {
    id: overrides.id ?? 'drop-off',
    districtId: base.districtId,
    type: 'hazardous',
    date: '2026-12-21',
    title: 'Schadstoffe',
    source: base.source,
    collectionMode: 'mobile_drop_off',
    timing: {
      kind: 'time_window',
      startsAt: overrides.startsAt ?? '2026-12-21T09:00:00Z',
      endsAt: overrides.endsAt ?? '2026-12-21T11:00:00Z',
      timeZone: overrides.timeZone ?? 'Europe/Berlin',
    },
    location: { name: overrides.place ?? 'Markt' },
  };
};

const REFUSED: [string, Fault][] = [
  [
    'a curbside hazardous event under the source’s mobile-only declaration',
    (result) =>
      withEvents(result, [
        { ...firstEvent(result), type: 'hazardous', title: 'Schadstoffe' },
        ...result.events,
      ]),
  ],
  [
    'a curbside small_electronics event under the source’s mobile-only declaration',
    (result) =>
      withEvents(result, [
        {
          ...firstEvent(result),
          id: 'electronics',
          type: 'small_electronics',
          title: 'Elektrokleinteile',
        },
        ...result.events,
      ]),
  ],
  [
    'a curbside hazardous event that a rewritten declaration authorizes itself',
    (result) => ({
      ...withEvents(result, [
        { ...firstEvent(result), id: 'self', type: 'hazardous', title: 'Schadstoffe' },
        ...result.events,
      ]),
      coverage: {
        ...result.coverage,
        collectionModes: result.coverage.collectionModes.map((entry) =>
          entry.wasteType === 'hazardous' ? { ...entry, modes: ['curbside'] } : entry,
        ),
      },
    }),
  ],
  [
    'an event of a waste type the source does not declare',
    (result) => ({
      ...result,
      coverage: {
        wasteTypes: result.coverage.wasteTypes.filter((type) => type !== 'paper'),
        collectionModes: result.coverage.collectionModes.filter(
          (entry) => entry.wasteType !== 'paper',
        ),
      },
    }),
  ],
  [
    'a declaration naming one waste type twice',
    (result) => ({
      ...result,
      coverage: {
        wasteTypes: [...result.coverage.wasteTypes, 'paper'],
        collectionModes: [
          ...result.coverage.collectionModes,
          { wasteType: 'paper', modes: ['curbside'] },
        ],
      },
    }),
  ],
  [
    'modes declared out of the order of the waste types',
    (result) => ({
      ...result,
      coverage: {
        ...result.coverage,
        collectionModes: result.coverage.collectionModes.toReversed(),
      },
    }),
  ],
  [
    'two records of one identity that disagree',
    (result) =>
      withEvents(result, [
        ...result.events,
        { ...firstEvent(result), title: 'Altpapier (verlegt)' },
      ]),
  ],
  [
    'a drop-off whose window lies on another day than its date',
    (result) =>
      withEvents(result, [
        ...result.events,
        dropOff(result, { startsAt: '2026-12-24T09:00:00Z', endsAt: '2026-12-24T11:00:00Z' }),
      ]),
  ],
  [
    'a drop-off in another zone than the source',
    (result) =>
      withEvents(result, [...result.events, dropOff(result, { timeZone: 'America/New_York' })]),
  ],
  [
    'a drop-off whose window ends before it starts, below a millisecond',
    (result) =>
      withEvents(result, [
        ...result.events,
        dropOff(result, {
          startsAt: '2026-12-21T09:00:00.0002Z',
          endsAt: '2026-12-21T09:00:00.0001Z',
        }),
      ]),
  ],
  [
    'an event on a day the result reports as unusable',
    (result) => ({
      ...result,
      periods: [
        { from: '2026-12-20', to: '2026-12-20', state: 'fresh' },
        { from: '2026-12-21', to: '2026-12-21', state: 'invalid' },
        { from: '2026-12-22', to: '2026-12-31', state: 'fresh' },
      ],
    }),
  ],
];

describe('the route refuses a provider result it cannot stand behind', () => {
  it('answers the untouched result (control)', async () => {
    const get = await withFault((result) => result);

    expect(await get()).toMatchObject({
      status: 200,
      events: ['2026-12-21 paper', '2026-12-29 yellow_bag'],
    });
  });

  it('collapses an exact duplicate into one collection', async () => {
    const get = await withFault((result) =>
      withEvents(result, [...result.events, firstEvent(result)]),
    );

    expect(await get()).toMatchObject({
      status: 200,
      events: ['2026-12-21 paper', '2026-12-29 yellow_bag'],
    });
  });

  it('serves a drop-off with a legitimate overnight window and one with equal ends', async () => {
    const get = await withFault((result) =>
      withEvents(result, [
        ...result.events,
        dropOff(result, {
          id: 'overnight',
          startsAt: '2026-12-21T21:00:00Z',
          endsAt: '2026-12-22T00:30:00Z',
        }),
        dropOff(result, {
          id: 'instant',
          startsAt: '2026-12-21T09:00:00Z',
          endsAt: '2026-12-21T09:00:00Z',
        }),
      ]),
    );

    expect((await get()).status).toBe(200);
  });

  it.each(REFUSED)('refuses %s, in both coverage modes', async (_case, fault) => {
    const get = await withFault(fault);

    for (const coverage of [undefined, 'complete', 'partial'] as const) {
      expect(await get(coverage), coverage ?? 'omitted').toMatchObject({
        status: 502,
        code: 'UPSTREAM_SOURCE_INVALID',
      });
    }
  });
});
