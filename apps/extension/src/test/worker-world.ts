import { createApiClient } from '@abfall-radar/api-client';
import { vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing';
import { z } from 'zod';
import { createGateway } from '@/src/background/gateway';
import { readSchedule } from '@/src/storage/schedule-cache';
import { verdictOf } from '@/src/storage/schedule-knowledge';
import { defaultSettings, type HouseholdSetup } from '@/src/storage/settings';
import { writeSettings } from '@/src/storage/settings-repository';
import { resetWorkerMemory } from '@/src/storage/worker-memory';

/**
 * A worker world for reminder and cache tests: a scriptable fake API behind the **real** API client, gateway,
 * persisted cache and settings repository, plus readers for what the notification surface and storage received.
 *
 * Only the network and `notifications.create` are replaced. Responses are built per requested range, so a test
 * states what each calendar says and which retrievals it comes from, and every barrier is a promise the test
 * releases — nothing depends on timing.
 */

export const ORIGIN = 'http://127.0.0.1:3000';
export const PROVIDER = 'koblenz-servicebetrieb';
export const AREA = 'koblenz-neuendorf';
export const OTHER_AREA = 'koblenz-karthause-1';
export const SELECTION = { providerId: PROVIDER, serviceAreaId: AREA } as const;
export const MONDAY: HouseholdSetup = { ...SELECTION, profile: 'both', weekday: 1 };
export const TUESDAY: HouseholdSetup = { ...SELECTION, profile: 'both', weekday: 2 };

export const CURBSIDE = 'Heute Abend bereitstellen, damit morgen nichts vergessen wird.';

export const COVERAGE = {
  wasteTypes: ['hazardous', 'paper', 'small_electronics', 'yellow_bag'],
  collectionModes: [
    { wasteType: 'hazardous', modes: ['mobile_drop_off'] },
    { wasteType: 'paper', modes: ['curbside'] },
    { wasteType: 'small_electronics', modes: ['mobile_drop_off'] },
    { wasteType: 'yellow_bag', modes: ['curbside'] },
  ],
};

export const curbside = (date: string, wasteType: string, title: string, area = AREA) => ({
  id: `${PROVIDER}-${area}-${wasteType}-${date}`,
  serviceAreaId: area,
  wasteType,
  date,
  title,
  source: 'municipal_ics',
  collectionMode: 'curbside',
  timing: { kind: 'all_day' },
});

export const paper = (date: string, area = AREA) => curbside(date, 'paper', 'Altpapier', area);
export const yellow = (date: string, area = AREA) =>
  curbside(date, 'yellow_bag', 'Gelber Sack', area);

export interface Answer {
  readonly events: readonly unknown[];
  readonly editions: readonly { id: string; retrievedAt: string }[];
  readonly periods?: readonly { from: string; to: string; state: string }[];
  readonly coverage?: unknown;
}

export const body = (area: string, from: string, to: string, answer: Answer) => {
  const oldest = answer.editions.map((edition) => edition.retrievedAt).toSorted()[0];
  const periods = answer.periods ?? [{ from, to, state: 'fresh' }];

  return {
    data: answer.events,
    meta: {
      provider: { id: PROVIDER, name: 'Kommunaler Servicebetrieb', sourceKind: 'official_ics' },
      serviceArea: { id: area, locality: 'Koblenz', name: area },
      source: {
        name: 'Kommunaler Servicebetrieb',
        landingPageUrl:
          'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine-digital/',
        attribution: 'Kommunaler Servicebetrieb, Koblenz',
        timeZone: 'Europe/Berlin',
      },
      retrievedAt: oldest,
      validFrom: '2026-01-01',
      validTo: '2027-12-31',
      freshness: periods.some((period) => period.state === 'stale') ? 'stale' : 'fresh',
      coverage: answer.coverage ?? COVERAGE,
      range: { from, to },
      periods,
      editions: answer.editions,
    },
  };
};

export const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });

export const RULES_SOURCE = {
  name: 'Kommunaler Servicebetrieb',
  attribution: 'Kommunaler Servicebetrieb, Koblenz',
  landingPageUrl: 'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine/',
  replacementsSourceUrl: 'https://servicebetrieb.koblenz.de/downloads/f-2026.jpg',
  parityRuleSourceUrl: 'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine/',
  timeZone: 'Europe/Berlin',
};

/** The transcribed shape of the published 2026 and 2027 Koblenz tables (see `reminder.rollover.test.ts`). */
export const RULES = {
  data: {
    providerId: PROVIDER,
    cityId: 'koblenz',
    editions: [
      {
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
        source: RULES_SOURCE,
        revision: '2026.2',
        announcementsReviewedThrough: '2026-09-23',
        checks: { table: 'verified', parityRule: 'verified', tableLink: 'verified' },
        verification: 'verified',
      },
      {
        editionId: 'koblenz-2027',
        weekYear: 2027,
        coverage: { from: '2027-01-04', to: '2027-12-26' },
        replacementAuthority: { from: '2026-12-26', to: '2027-12-26' },
        parity: { even: 'residual', odd: 'bio' },
        replacements: [{ nominalDate: '2027-01-01', actualDate: '2027-01-02', reason: 'Neujahr' }],
        source: RULES_SOURCE,
        revision: '2027.1',
        announcementsReviewedThrough: '2026-09-23',
        checks: { table: 'verified', parityRule: 'verified', tableLink: 'verified' },
        verification: 'verified',
      },
    ],
    checkedAt: '2026-12-18T08:00:00.000Z',
  },
};

/** A deferred value, released by the test. */
export const deferred = <T = void>() => {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });

  return { promise, resolve };
};

export type Handler = (query: URLSearchParams, area: string) => Response | Promise<Response>;

export const OFFLINE: Handler = () => Promise.reject(new TypeError('fetch failed'));

/** The fake API. Each route is replaceable; collection events default to unreachable. */
export const server = () => {
  const routes: {
    events: Handler;
    rules: () => Response | Promise<Response>;
    /** Areas the (successful, complete) area list reports as publishing no calendar. */
    unavailable: Set<string>;
  } = {
    events: OFFLINE,
    rules: () => json(RULES),
    unavailable: new Set(),
  };
  const requests: string[] = [];

  const gateway = (now: () => Date) =>
    createGateway({
      client: createApiClient({
        baseUrl: ORIGIN,
        fetch: async (url) => {
          const path = String(url).slice(ORIGIN.length);
          const query = new URLSearchParams(path.slice(path.indexOf('?') + 1));

          requests.push(path);

          if (path.includes('/collection-events')) {
            return routes.events(query, path.includes(OTHER_AREA) ? OTHER_AREA : AREA);
          }

          if (path.includes('/household-rules')) {
            return routes.rules();
          }

          if (path.includes('/service-areas')) {
            return json({
              data: [AREA, OTHER_AREA].map((id) => ({
                id,
                providerId: PROVIDER,
                cityId: 'koblenz',
                locality: 'Koblenz',
                name: id,
                collectionEvents: routes.unavailable.has(id)
                  ? { availability: 'unavailable' }
                  : {
                      availability: 'available',
                      timeZone: 'Europe/Berlin',
                      validity: { from: '2026-01-01', to: '2027-12-31' },
                    },
              })),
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

  /** Answers every collection-events request with one body built for the range asked. */
  const serve = (answer: Answer) => {
    routes.events = (query, area) =>
      json(body(area, query.get('from') ?? '', query.get('to') ?? '', answer));
  };

  return { routes, requests, gateway, serve };
};

export interface Shown {
  readonly id: string;
  readonly title: string;
  readonly message: string;
}

/** The storage key prefix of each area's record, and of its guard (`schedule-cache`, `schedule-tombstone`). */
export const RECORD_PREFIX = 'schedule-cache:';
export const GUARD_PREFIX = 'schedule-tombstones:';

/** Whether a storage key belongs to the logical store `name`: the store's own item, or one of its per-area items. */
export const isOfStore = (key: string, name: string): boolean =>
  key === name || key.startsWith(`${name}:`);

/** Whether a `storage.local.set` call writes an item of the logical store `name`. */
export const touchesStore = (items: Record<string, unknown>, name: string): boolean =>
  Object.keys(items).some((key) => isOfStore(key, name));

/**
 * Every area's persisted record, read raw from all of storage (`fakeBrowser.storage.local.get(null)`), by cache key. A
 * withdrawn record has no knowledge. Members not named here are kept as they are, so a test can change one field of a
 * stored record and write it back under `RECORD_PREFIX` + its key.
 */
export const storedRecords = (items: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(items).flatMap(([key, value]) =>
      key.startsWith(RECORD_PREFIX)
        ? [
            [
              key.slice(RECORD_PREFIX.length),
              z
                .looseObject({
                  knowledge: z
                    .looseObject({
                      days: z.array(
                        z.looseObject({
                          claims: z.array(
                            z.looseObject({
                              events: z.array(
                                z.looseObject({ date: z.string(), wasteType: z.string() }),
                              ),
                            }),
                          ),
                        }),
                      ),
                    })
                    .optional(),
                })
                .parse(value),
            ] as const,
          ]
        : [],
    ),
  );

/** Every event a stored record holds, on any day and in any claim, by reference. */
export const recordedEvents = (entry: ReturnType<typeof storedRecords>[string]) =>
  (entry.knowledge?.days ?? []).flatMap((day) => day.claims.flatMap((claim) => claim.events));

export const notifications = () => {
  const created = vi.spyOn(fakeBrowser.notifications, 'create');

  return (): Shown[] =>
    created.mock.calls.map((call) => {
      const [id, options] = z
        .tuple([z.string(), z.object({ title: z.string(), message: z.string() })])
        .parse(call);

      return { id, title: options.title, message: options.message };
    });
};

export const ALL_TYPES = [
  'residual',
  'bio',
  'paper',
  'yellow_bag',
  'green_waste',
  'small_electronics',
  'hazardous',
  'christmas_tree',
] as const;

export const settle = async (household: HouseholdSetup | null = MONDAY, area = AREA) => {
  await writeSettings({
    ...defaultSettings,
    selection: { providerId: PROVIDER, serviceAreaId: area },
    visibleWasteTypes: [...ALL_TYPES],
    household,
  });
};

/**
 * What the stored entry for an area can **present**: its schedule with every disputed day taken out, which is what
 * every reader of the cache receives. Since revision 3 an entry can hold a contested record beside the dispute that
 * withholds it, so its raw events are no longer what anyone is shown.
 */
export const stored = async (now: Date, area = AREA) => {
  const state = await readSchedule(
    { origin: ORIGIN, providerId: PROVIDER, serviceAreaId: area },
    now,
  );

  if (state.kind !== 'present' || state.knowledge === undefined) {
    return null;
  }

  const { knowledge } = state;

  // Every collection on a presentable day: a disputed, unverified or unreadable day contributes none.
  return knowledge.days.flatMap((day) => {
    const verdict = verdictOf(knowledge, day.date);

    return verdict.kind === 'presentable'
      ? verdict.statement.events.map((event) => `${event.date} ${event.wasteType}`)
      : [];
  });
};

export const datesOf = (
  result: Awaited<
    ReturnType<ReturnType<ReturnType<typeof server>['gateway']>['listCollectionEvents']>
  >,
) =>
  result.ok
    ? (result.data.kind === 'live'
        ? result.data.schedule
        : result.data.restored.schedule
      ).events.map((event) => `${event.date} ${event.wasteType}`)
    : [];

export type World = ReturnType<typeof server>;
export type WorkerGateway = ReturnType<World['gateway']>;

/** A schedule body as the API answers it: what `deliver` sends for the range the body itself names. */
export type ApiBody = ReturnType<typeof body>;

/**
 * Delivers one exact body through the worker's own collection-events path, asking for the range it answers, and takes the
 * API offline again.
 */
export const deliver = async (
  api: World,
  gateway: WorkerGateway,
  answer: ApiBody,
  area = answer.meta.serviceArea.id,
) => {
  api.routes.events = () => json(answer);

  try {
    return await gateway.listCollectionEvents({
      providerId: PROVIDER,
      serviceAreaId: area,
      from: answer.meta.range.from,
      to: answer.meta.range.to,
    });
  } finally {
    // Unreachable again afterwards, so no later refresh (the reminder's own) is answered with this body.
    api.routes.events = OFFLINE;
  }
};

/** A rebuilt service worker over the same browser storage: every module's memory is gone, storage is not. */
export const rebuild = (api: World, now: () => Date): WorkerGateway => {
  resetWorkerMemory();

  return api.gateway(now);
};

/** What a restore of the area presents — what the popup paints offline — as `date type`, or `null` for nothing. */
export const restoredEvents = async (gateway: WorkerGateway, area = AREA) => {
  const result = await gateway.restoreCachedSchedule({ providerId: PROVIDER, serviceAreaId: area });

  return result === null
    ? null
    : result.schedule.events.map((event) => `${event.date} ${event.wasteType}`);
};

/**
 * Lets every operation that can proceed without a timer run as far as it can. The worker's storage, client and cache
 * are promise chains with no timers, so after a few macrotask turns each operation is either finished or waiting on
 * something a test holds.
 */
export const idle = async (turns = 10) => {
  for (let turn = 0; turn < turns; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

/**
 * One controllable policy over browser storage writes, installed once per test (a second spy would wrap the first).
 * `refuse` makes every write naming an item of the logical store (`isOfStore`) reject until `allow`; `hold` keeps the next such write waiting
 * until released, and reports when it arrived.
 */
export const storageControl = () => {
  const original = fakeBrowser.storage.local.set.bind(fakeBrowser.storage.local);
  const refused = new Set<string>();
  const holds: { key: string; arrived: () => void; release: Promise<void> }[] = [];

  vi.spyOn(fakeBrowser.storage.local, 'set').mockImplementation(async (items) => {
    const names = Object.keys(items);

    if (names.some((name) => [...refused].some((store) => isOfStore(name, store)))) {
      throw new Error('write refused');
    }

    const index = holds.findIndex((hold) => names.some((name) => isOfStore(name, hold.key)));
    const hold = holds[index];

    if (hold !== undefined) {
      holds.splice(index, 1);
      hold.arrived();
      await hold.release;
    }

    return original(items);
  });

  return {
    refuse: (key: string) => {
      refused.add(key);
    },
    allow: (key: string) => {
      refused.delete(key);
    },
    hold: (key: string) => {
      const arrived = deferred();
      const release = deferred();

      holds.push({ key, arrived: arrived.resolve, release: release.promise });

      return { arrived: arrived.promise, release: release.resolve };
    },
  };
};

/** The evening alarm (17:00 UTC, 18:00 in Koblenz) of `date`, which asks about the next morning. */
export const eveningOf = (date: string) => new Date(`${date}T17:00:00.000Z`);
