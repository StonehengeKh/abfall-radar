import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing';
import { z } from 'zod';
import { MobileDropOffEventSchema } from '@/src/messaging/contract';
import { defaultSettings } from '@/src/storage/settings';
import { writeSettings } from '@/src/storage/settings-repository';
import { storedSchedule } from '@/src/test/schedule-store';
import {
  ALL_TYPES,
  type Answer,
  AREA,
  body,
  CURBSIDE,
  curbside,
  datesOf,
  deferred,
  idle,
  json,
  notifications,
  OFFLINE,
  ORIGIN,
  OTHER_AREA,
  PROVIDER,
  paper,
  RULES,
  recordedEvents,
  SELECTION,
  server,
  settle,
  storedRecords,
  TUESDAY,
  touchesStore,
  yellow,
} from '@/src/test/worker-world';
import { showReminder } from './reminder';

/**
 * Revision 3 of Phase 3: the counterexamples of the independent closure review of revision 2, each run through the
 * real API client, gateway, persisted cache, settings repository and reminder. Only the network and the notification
 * surface are replaced, and every interleaving is a promise the test releases.
 *
 * Expected outcomes are written out by hand from what each step serves — never derived from the code under test.
 * Finding numbers refer to `AbfallRadar-AR-010-phase3-closure-review-v2-2026-12-22.md`.
 */

const T10 = new Date('2026-12-20T10:00:00.000Z');
const T17 = new Date('2026-12-20T17:00:00.000Z');
const SPAN = { ...SELECTION, from: '2026-12-20', to: '2027-03-19' };
const AT_10 = [
  { id: 'calendar-2026', retrievedAt: '2026-12-20T10:00:00.000Z' },
  { id: 'calendar-2027', retrievedAt: '2026-12-20T10:00:00.000Z' },
];
const AT_17 = [
  { id: 'calendar-2026', retrievedAt: '2026-12-20T17:00:00.000Z' },
  { id: 'calendar-2027', retrievedAt: '2026-12-20T17:00:00.000Z' },
];
/** Paper on Monday 21 December — the morning a Sunday-evening reminder speaks about. */
const WITH_PAPER: Answer = {
  events: [paper('2026-12-21'), yellow('2026-12-29'), paper('2027-01-07')],
  editions: AT_10,
};
/** The same retrievals, without that paper collection. */
const WITHOUT_PAPER: Answer = { ...WITH_PAPER, events: WITH_PAPER.events.slice(1) };

const dropOff = (
  date: string,
  {
    wasteType = 'hazardous',
    title = 'Schadstoffe',
    place = 'Markt',
    startsAt = `${date}T09:00:00Z`,
    endsAt = `${date}T11:00:00Z`,
    timeZone = 'Europe/Berlin',
    id = `${PROVIDER}-${AREA}-${wasteType}-${date}-${place}`,
  }: Partial<
    Record<'wasteType' | 'title' | 'place' | 'startsAt' | 'endsAt' | 'timeZone' | 'id', string>
  > = {},
) => ({
  id,
  serviceAreaId: AREA,
  wasteType,
  date,
  title,
  source: 'municipal_ics',
  collectionMode: 'mobile_drop_off',
  timing: { kind: 'time_window', startsAt, endsAt, timeZone },
  location: { name: place },
});

/** The persisted cache record, read raw and loosely: unnamed members are kept, so it can be changed and written back. */
/** One area's stored record as revision 6 of Phase 3 writes it: what each witness declared, and each day's claims. */
const StoredEntrySchema = z.looseObject({
  knowledge: z.looseObject({
    witnesses: z.array(
      z.looseObject({
        provenance: z
          .looseObject({
            collectionModes: z.array(
              z.looseObject({ wasteType: z.string(), modes: z.array(z.string()) }),
            ),
          })
          .optional(),
      }),
    ),
    days: z.array(
      z.looseObject({
        claims: z.array(
          z.looseObject({
            events: z.array(
              z.looseObject({
                wasteType: z.string(),
                title: z.string(),
                timing: z.looseObject({
                  startsAt: z.string().optional(),
                  endsAt: z.string().optional(),
                }),
              }),
            ),
          }),
        ),
      }),
    ),
  }),
});

/** Every area's record item, read raw by storage key, so a test can change one and write it back under its key. */
const storedRecordItems = async (): Promise<Record<string, StoredEntry>> =>
  Object.fromEntries(
    Object.entries(await fakeBrowser.storage.local.get(null)).flatMap(([key, value]) =>
      key.startsWith('schedule-cache:') ? [[key, StoredEntrySchema.parse(value)] as const] : [],
    ),
  );

type StoredEntry = z.infer<typeof StoredEntrySchema>;

/** Every stored event of an entry, by reference, so a test can change it and write the record back. */
const eventsIn = (entry: StoredEntry) =>
  entry.knowledge.days.flatMap((day) => day.claims.flatMap((claim) => claim.events));

/** Every stored declaration of collection modes, by reference. */
const declarationsIn = (entry: StoredEntry) =>
  entry.knowledge.witnesses.flatMap((witness) => witness.provenance?.collectionModes ?? []);

const lastReminder = async () =>
  (await fakeBrowser.storage.local.get('last-reminder'))['last-reminder'];

/**
 * Holds the first storage read of `key` made after a read of `after` (or the first one at all), until released.
 *
 * `after` pins a boundary by what precedes it rather than by counting reads, so a read added elsewhere in the run
 * cannot silently move the hold to another point.
 */
const holdRead = (key: string, after?: string) => {
  const original = fakeBrowser.storage.local.get.bind(fakeBrowser.storage.local);
  const arrived = deferred();
  const release = deferred();
  let armed = after === undefined;
  let held = false;

  vi.spyOn(fakeBrowser.storage.local, 'get').mockImplementation(async (keys) => {
    const named = JSON.stringify(keys ?? null);

    if (armed && !held && named.includes(key)) {
      held = true;
      arrived.resolve();
      await release.promise;
    }

    if (after !== undefined && named.includes(after)) {
      armed = true;
    }

    return original(keys);
  });

  return { arrived: arrived.promise, release: release.resolve };
};

afterEach(() => {
  vi.restoreAllMocks();
  fakeBrowser.reset();
});

describe('finding 1: a category collected only at a drop-off is never told to go out at the kerb', () => {
  const rulesWithEven = (even: string) => {
    const rules = structuredClone(RULES);
    const [first] = rules.data.editions;

    if (first !== undefined) {
      first.parity = { even, odd: 'residual' };
    }

    return rules;
  };

  it('keeps the legitimate calculated Biotonne next to official paper (control)', async () => {
    const shown = notifications();
    const api = server();

    await settle(TUESDAY);
    api.serve(WITH_PAPER);

    await showReminder({ gateway: api.gateway(() => T17), now: () => T17 });

    expect(shown().map((entry) => entry.title)).toEqual(['Morgen: Biotonne und Altpapier']);
  });

  it.each(['hazardous', 'small_electronics', 'paper', 'yellow_bag'])(
    'refuses household rules naming %s as a bin, and still reminds about the official paper alone',
    async (even) => {
      const shown = notifications();
      const api = server();

      await settle(TUESDAY);
      api.serve(WITH_PAPER);
      api.routes.rules = () => json(rulesWithEven(even));

      await showReminder({ gateway: api.gateway(() => T17), now: () => T17 });

      expect(shown()).toEqual([
        { id: `${AREA}:2026-12-21`, title: 'Morgen: Altpapier', message: CURBSIDE },
      ]);
    },
  );

  it.each(['hazardous', 'small_electronics'])(
    'says nothing and records nothing when household rules naming %s are all that is due',
    async (even) => {
      const shown = notifications();
      const api = server();

      await settle(TUESDAY);
      api.serve(WITHOUT_PAPER);
      api.routes.rules = () => json(rulesWithEven(even));

      await showReminder({ gateway: api.gateway(() => T17), now: () => T17 });

      expect(shown()).toEqual([]);
      expect(await lastReminder()).toBeUndefined();
    },
  );

  it.each([
    ['hazardous', 'Schadstoffe'],
    ['small_electronics', 'Elektrokleinteile'],
  ])(
    'does not let a response authorize curbside %s by declaring it itself',
    async (wasteType, title) => {
      const shown = notifications();
      const api = server();

      await settle(null);
      api.serve({
        events: [curbside('2026-12-21', wasteType, title), yellow('2026-12-29')],
        editions: AT_10,
        coverage: {
          wasteTypes: [wasteType, 'yellow_bag'],
          collectionModes: [
            { wasteType, modes: ['curbside'] },
            { wasteType: 'yellow_bag', modes: ['curbside'] },
          ],
        },
      });

      const answered = await api.gateway(() => T17).listCollectionEvents(SPAN);

      expect(answered.ok).toBe(false);

      await showReminder({ gateway: api.gateway(() => T17), now: () => T17 });

      expect(shown()).toEqual([]);
      expect(await lastReminder()).toBeUndefined();
    },
  );

  it('does not let a stored record authorize curbside hazardous waste by declaring it itself', async () => {
    const shown = notifications();
    const api = server();

    await settle(null);
    api.serve(WITH_PAPER);
    await api.gateway(() => T10).listCollectionEvents(SPAN);

    const record = await storedRecordItems();

    for (const entry of Object.values(record)) {
      const [first] = eventsIn(entry);

      if (first !== undefined) {
        first.wasteType = 'hazardous';
        first.title = 'Schadstoffe';
      }

      for (const declaration of declarationsIn(entry)) {
        if (declaration.wasteType === 'hazardous') {
          declaration.modes = ['curbside'];
        }
      }
    }

    await fakeBrowser.storage.local.set(record);
    // Only the stored record speaks: a refresh would otherwise replace it with the genuine paper collection.
    api.routes.events = OFFLINE;

    await showReminder({ gateway: api.gateway(() => T17), now: () => T17 });

    expect(shown()).toEqual([]);
    expect(await lastReminder()).toBeUndefined();
  });

  it('refuses at the last boundary a curbside hazardous record that bypassed every schema, by identity too', async () => {
    const shown = notifications();
    const api = server();

    await settle(null);
    api.serve(WITH_PAPER);

    const gateway = api.gateway(() => T17);

    await gateway.listCollectionEvents(SPAN);

    const restored = await gateway.restoreCachedSchedule(SELECTION);

    expect(restored).not.toBeNull();

    if (restored === null) {
      return;
    }

    const [first] = restored.schedule.events;

    if (first === undefined) {
      throw new Error('expected a stored collection');
    }

    // A copy under the paper event's own identity: an approved id must not carry an unapproved action through.
    const tampered = {
      ...restored,
      schedule: {
        ...restored.schedule,
        events: [
          { ...first, wasteType: 'hazardous' as const, title: 'Schadstoffe' },
          ...restored.schedule.events,
        ],
      },
    };

    await showReminder({
      gateway: { ...gateway, restoreCachedSchedule: async () => tampered },
      now: () => T17,
    });

    expect(shown()).toEqual([]);
    expect(await lastReminder()).toBeUndefined();
  });

  it('keeps a separately valid paper action when only the drop-off on the same morning is unsafe', async () => {
    const shown = notifications();
    const api = server();

    await settle(null);
    api.serve(WITH_PAPER);

    const gateway = api.gateway(() => T17);

    await gateway.listCollectionEvents(SPAN);

    const restored = await gateway.restoreCachedSchedule(SELECTION);

    if (restored === null) {
      throw new Error('expected a restored schedule');
    }

    // A drop-off whose window lies on another day than the date it claims, delivered past every schema.
    const wrongDay = MobileDropOffEventSchema.parse(
      dropOff('2026-12-21', { startsAt: '2026-12-24T09:00:00Z', endsAt: '2026-12-24T11:00:00Z' }),
    );
    const tampered = {
      ...restored,
      schedule: { ...restored.schedule, events: [...restored.schedule.events, wrongDay] },
    };

    await showReminder({
      gateway: { ...gateway, restoreCachedSchedule: async () => tampered },
      now: () => T17,
    });

    expect(shown()).toEqual([
      { id: `${AREA}:2026-12-21`, title: 'Morgen: Altpapier', message: CURBSIDE },
    ]);
  });
});

describe('finding 1b: an appointment that contradicts itself never sends anyone to the wrong day or place', () => {
  const answerWith = (...extra: unknown[]): Answer => ({
    events: [paper('2026-12-21'), ...extra],
    editions: AT_10,
  });

  const refused: [string, () => Answer][] = [
    [
      'a window on another day than its date',
      () =>
        answerWith(
          dropOff('2026-12-21', {
            startsAt: '2026-12-24T09:00:00Z',
            endsAt: '2026-12-24T11:00:00Z',
          }),
        ),
    ],
    [
      'a window in another zone than the source',
      () => answerWith(dropOff('2026-12-21', { timeZone: 'America/New_York' })),
    ],
    [
      'a window inverted below a millisecond',
      () =>
        answerWith(
          dropOff('2026-12-21', {
            startsAt: '2026-12-21T09:00:00.0002Z',
            endsAt: '2026-12-21T09:00:00.0001Z',
          }),
        ),
    ],
    [
      'two records of one identity naming different sites',
      () =>
        answerWith(
          dropOff('2026-12-21', { id: 'one' }),
          dropOff('2026-12-21', { id: 'one', place: 'Opposite' }),
        ),
    ],
    [
      'the same two records in reverse order',
      () =>
        answerWith(
          dropOff('2026-12-21', { id: 'one', place: 'Opposite' }),
          dropOff('2026-12-21', { id: 'one' }),
        ),
    ],
    [
      'a drop-off reusing the identity of the paper collection',
      () => answerWith(dropOff('2026-12-21', { id: paper('2026-12-21').id })),
    ],
  ];

  it.each(refused)(
    'refuses a response carrying %s, and notifies nothing from it',
    async (_case, answer) => {
      const shown = notifications();
      const api = server();

      await settle(null);
      api.serve(answer());

      const answered = await api.gateway(() => T17).listCollectionEvents(SPAN);

      expect(answered.ok).toBe(false);

      await showReminder({ gateway: api.gateway(() => T17), now: () => T17 });

      expect(shown()).toEqual([]);
    },
  );

  it.each([
    ['an exact duplicate record', () => answerWith(paper('2026-12-21'))],
    [
      'a legitimate overnight window',
      () =>
        answerWith(
          dropOff('2026-12-21', {
            startsAt: '2026-12-21T21:00:00Z',
            endsAt: '2026-12-22T00:30:00Z',
          }),
        ),
    ],
    [
      'a window whose ends are equal',
      () =>
        answerWith(
          dropOff('2026-12-21', {
            startsAt: '2026-12-21T09:00:00Z',
            endsAt: '2026-12-21T09:00:00Z',
          }),
        ),
    ],
  ])('accepts %s', async (_case, answer) => {
    const api = server();

    await settle(null);
    api.serve(answer());

    const answered = await api.gateway(() => T17).listCollectionEvents(SPAN);

    expect(answered.ok).toBe(true);
  });

  it('collapses an exact duplicate into one collection in the notification', async () => {
    const shown = notifications();
    const api = server();

    await settle(null);
    api.serve(answerWith(paper('2026-12-21')));

    await showReminder({ gateway: api.gateway(() => T17), now: () => T17 });

    expect(shown()).toEqual([
      { id: `${AREA}:2026-12-21`, title: 'Morgen: Altpapier', message: CURBSIDE },
    ]);
  });

  it('refuses a stored drop-off whose window was moved to another day', async () => {
    const shown = notifications();
    const api = server();

    await settle(null);
    api.serve(answerWith(dropOff('2026-12-21')));
    await api.gateway(() => T10).listCollectionEvents(SPAN);

    const record = await storedRecordItems();

    for (const entry of Object.values(record)) {
      const window = eventsIn(entry).find((event) => event.timing.startsAt !== undefined)?.timing;

      if (window !== undefined) {
        window.startsAt = '2026-12-24T09:00:00Z';
        window.endsAt = '2026-12-24T11:00:00Z';
      }
    }

    await fakeBrowser.storage.local.set(record);
    // Only the stored record speaks: a refresh would otherwise replace it with the genuine appointment.
    api.routes.events = OFFLINE;
    await showReminder({ gateway: api.gateway(() => T17), now: () => T17 });

    expect(shown()).toEqual([]);
  });
});

describe('finding 3: once both answers are known, a contradicted positive is never delivered', () => {
  const NOV_29 = new Date('2026-11-29T17:00:00.000Z');
  const T = '2026-11-29T11:00:00.000Z';
  const SOLO = { ...SELECTION, from: '2026-11-30', to: '2026-11-30' };
  const WIDE = { ...SELECTION, from: '2026-11-30', to: '2027-02-10' };
  /** A cold singleton: only the 2026 calendar could speak about 30 November, and it still lists paper there. */
  const solo: Answer = {
    events: [paper('2026-11-30')],
    editions: [{ id: 'calendar-2026', retrievedAt: T }],
  };
  /** The wide answer also read 2027, which moved that collection to 2 January under the same entry. */
  const wide: Answer = {
    events: [paper('2027-01-02'), paper('2027-01-07')],
    editions: [
      { id: 'calendar-2026', retrievedAt: T },
      { id: 'calendar-2027', retrievedAt: T },
    ],
  };

  const novemberServer = () => {
    const api = server();

    api.routes.events = (query, area) => {
      const answer = query.get('to') === '2026-11-30' ? solo : wide;

      return json(bodyFor(area, query, answer));
    };

    return api;
  };

  it.each([
    ['singleton first', [SOLO, WIDE]],
    ['wide first', [WIDE, SOLO]],
  ] as const)(
    '%s: neither caller, restore nor alarm announces 30 November',
    async (_order, requests) => {
      const shown = notifications();
      const api = novemberServer();
      const gateway = api.gateway(() => NOV_29);

      await settle(null);

      for (const [index, request] of requests.entries()) {
        const answered = await gateway.listCollectionEvents(request);

        // Only the very first answer may be taken at its word: nothing contradicts it yet.
        if (index > 0) {
          expect(datesOf(answered)).not.toContain('2026-11-30 paper');
        }
      }

      api.routes.events = OFFLINE;

      const restored = await gateway.restoreCachedSchedule(SELECTION);

      expect(restored?.schedule.events.map((event) => event.date) ?? []).not.toContain(
        '2026-11-30',
      );

      await showReminder({ gateway: api.gateway(() => NOV_29), now: () => NOV_29 });

      expect(shown()).toEqual([]);
    },
  );

  const EQUAL = [AT_10, AT_10] as const;
  const CROSSED = [
    [
      { id: 'calendar-2026', retrievedAt: '2026-12-20T11:00:00.000Z' },
      { id: 'calendar-2027', retrievedAt: '2026-12-20T10:00:00.000Z' },
    ],
    [
      { id: 'calendar-2026', retrievedAt: '2026-12-20T10:00:00.000Z' },
      { id: 'calendar-2027', retrievedAt: '2026-12-20T11:00:00.000Z' },
    ],
  ] as const;

  it.each([
    ['equal evidence, positive first', EQUAL, false],
    ['equal evidence, withdrawal first', EQUAL, true],
    ['crossed evidence, positive first', CROSSED, false],
    ['crossed evidence, withdrawal first', CROSSED, true],
  ] as const)(
    '%s on a single disputed day: withheld through a replayed positive, both restores and the alarm',
    async (_case, [positive, negative], withdrawalFirst) => {
      const shown = notifications();
      const api = server();
      const gateway = api.gateway(() => T17);
      const day = { ...SELECTION, from: '2026-12-21', to: '2026-12-21' };
      const withPaper: Answer = { events: [paper('2026-12-21')], editions: positive };
      const without: Answer = { events: [], editions: negative };
      const sequence = withdrawalFirst
        ? [without, withPaper, withPaper]
        : [withPaper, without, withPaper];

      await settle(null);

      for (const [index, answer] of sequence.entries()) {
        api.serve(answer);

        const answered = await gateway.listCollectionEvents(day);

        // Only the very first answer may be taken at its word: nothing contradicts it yet.
        if (index > 0) {
          expect(datesOf(answered)).not.toContain('2026-12-21 paper');
        }
      }

      api.routes.events = OFFLINE;

      const typed = await gateway.restoreCachedSchedule(SELECTION);
      const messaged = await gateway.handle({ kind: 'restore_cached_schedule', ...SELECTION });

      expect(typed?.schedule.events ?? []).toEqual([]);
      expect(JSON.stringify(messaged)).not.toContain('"2026-12-21"');

      await showReminder({ gateway: api.gateway(() => T17), now: () => T17 });

      expect(shown()).toEqual([]);
    },
  );

  it('does not read a reused identity with another category as agreement', async () => {
    const shown = notifications();
    const api = server();
    const gateway = api.gateway(() => T17);

    await settle(null);
    api.serve(WITH_PAPER);
    await gateway.listCollectionEvents(SPAN);
    api.serve({
      ...WITH_PAPER,
      events: [
        { ...yellow('2026-12-21'), id: paper('2026-12-21').id },
        ...WITH_PAPER.events.slice(1),
      ],
    });
    await gateway.listCollectionEvents(SPAN);

    await showReminder({ gateway: api.gateway(() => T17), now: () => T17 });

    expect(shown()).toEqual([]);
  });

  it('restores normal service, including independent dates, on a response newer for every calendar', async () => {
    const shown = notifications();
    const api = server();
    const gateway = api.gateway(() => T17);

    await settle(null);
    api.serve(WITH_PAPER);
    await gateway.listCollectionEvents(SPAN);
    api.serve(WITHOUT_PAPER);
    await gateway.listCollectionEvents(SPAN);
    api.serve({ ...WITH_PAPER, editions: AT_17 });

    const recovered = await gateway.listCollectionEvents(SPAN);

    expect(datesOf(recovered)).toEqual([
      '2026-12-21 paper',
      '2026-12-29 yellow_bag',
      '2027-01-07 paper',
    ]);

    await showReminder({ gateway: api.gateway(() => T17), now: () => T17 });

    expect(shown()).toEqual([
      { id: `${AREA}:2026-12-21`, title: 'Morgen: Altpapier', message: CURBSIDE },
    ]);
  });
});

describe('finding 4: a storage failure never turns a known loser into live data', () => {
  const NARROW = { ...SELECTION, from: '2026-12-20', to: '2026-12-22' };

  /** An older narrow response held at the network while a newer, wider one cancelling X completes. */
  const lateLoser = async () => {
    const api = server();
    const gateway = api.gateway(() => T17);
    const asked = deferred();
    const release = deferred();

    await settle(null);
    api.routes.events = async (query, area) => {
      if (query.get('to') === '2026-12-22') {
        asked.resolve();
        await release.promise;

        return json(bodyFor(area, query, { events: [paper('2026-12-21')], editions: AT_10 }));
      }

      return json(bodyFor(area, query, { ...WITHOUT_PAPER, editions: AT_17 }));
    };

    const late = gateway.listCollectionEvents(NARROW);

    await asked.promise;

    const newer = await gateway.listCollectionEvents(SPAN);

    expect(datesOf(newer)).not.toContain('2026-12-21 paper');

    return { api, gateway, late, release: release.resolve };
  };

  /**
   * Rejects schedule-cache reads whose ordinal (counted from now) is in `which`, until the returned switch is called.
   * A switch rather than `vi.restoreAllMocks()`, which would also remove the spy that records notifications.
   */
  const rejectReads = (which: (n: number) => boolean) => {
    const original = fakeBrowser.storage.local.get.bind(fakeBrowser.storage.local);
    let count = 0;
    let active = true;

    vi.spyOn(fakeBrowser.storage.local, 'get').mockImplementation(async (keys) => {
      if (active && JSON.stringify(keys ?? null).includes('schedule-cache') && which(++count)) {
        throw new Error('read refused');
      }

      return original(keys);
    });

    return () => {
      active = false;
    };
  };

  /** Rejects schedule-cache writes whose ordinal is in `which`, until the returned switch is called. */
  const rejectWrites = (which: (n: number) => boolean) => {
    const original = fakeBrowser.storage.local.set.bind(fakeBrowser.storage.local);
    let count = 0;
    let active = true;

    vi.spyOn(fakeBrowser.storage.local, 'set').mockImplementation(async (items) => {
      if (active && touchesStore(items, 'schedule-cache') && which(++count)) {
        throw new Error('write refused');
      }

      return original(items);
    });

    return () => {
      active = false;
    };
  };

  it.each([
    ['no fault', () => () => {}],
    ['the first cache read refused', () => rejectReads((n) => n === 1)],
    ['the second cache read refused', () => rejectReads((n) => n === 2)],
    ['every cache read refused', () => rejectReads(() => true)],
    ['the first cache write refused', () => rejectWrites((n) => n === 1)],
    ['every cache write refused', () => rejectWrites(() => true)],
  ])('%s: the late older caller never receives the cancelled collection', async (_case, fault) => {
    const shown = notifications();
    const held = await lateLoser();

    const stop = fault();

    held.release();

    expect(datesOf(await held.late)).not.toContain('2026-12-21 paper');

    // The alarm, offline: once while storage still misbehaves, once after it recovered.
    held.api.routes.events = OFFLINE;
    await showReminder({ gateway: held.gateway, now: () => T17 });
    stop();
    await showReminder({ gateway: held.gateway, now: () => T17 });

    expect(shown()).toEqual([]);
  });

  it('keeps a cancellation whose write was refused in this worker, and persists it once storage recovers', async () => {
    const shown = notifications();
    const api = server();
    const gateway = api.gateway(() => T17);

    await settle(null);
    api.serve(WITH_PAPER);
    await gateway.listCollectionEvents(SPAN);

    const recover = rejectWrites(() => true);

    api.serve({ ...WITHOUT_PAPER, editions: AT_17 });

    const cancelled = await gateway.listCollectionEvents(SPAN);

    expect(datesOf(cancelled)).not.toContain('2026-12-21 paper');

    api.routes.events = OFFLINE;

    const typed = await gateway.restoreCachedSchedule(SELECTION);
    const messaged = await gateway.handle({ kind: 'restore_cached_schedule', ...SELECTION });

    expect(typed?.schedule.events.map((event) => event.date)).not.toContain('2026-12-21');
    expect(JSON.stringify(messaged)).not.toContain('2026-12-21');

    await showReminder({ gateway, now: () => T17 });

    expect(shown()).toEqual([]);

    // Storage accepts writes again. Changed expectation (revision 6): each area has its own record, so a write for another
    // area leaves ours alone; the next operation on this area persists its unrecorded decision.
    recover();
    api.serve({ events: [paper('2026-12-21', OTHER_AREA)], editions: AT_17 });
    await gateway.listCollectionEvents({ ...SPAN, serviceAreaId: OTHER_AREA });

    const ours = async () => {
      const onDisk = storedRecords(await fakeBrowser.storage.local.get(null));
      const entry = Object.entries(onDisk).find(([key]) => key.endsWith(`|${AREA}`))?.[1];

      return entry === undefined ? undefined : recordedEvents(entry).map((event) => event.date);
    };

    expect(await ours()).toEqual(['2026-12-21', '2026-12-29', '2027-01-07']);

    await gateway.restoreCachedSchedule(SELECTION);

    expect(await ours()).toEqual(['2026-12-29', '2027-01-07']);
  });

  it('fails closed, and leaves another area alone, when the cache cannot be read at all', async () => {
    const api = server();
    const gateway = api.gateway(() => T17);

    await settle(null);
    api.serve({ events: [paper('2026-12-21', OTHER_AREA)], editions: AT_10 });
    await gateway.listCollectionEvents({ ...SPAN, serviceAreaId: OTHER_AREA });

    const recover = rejectReads(() => true);

    api.serve(WITH_PAPER);

    const answered = await gateway.listCollectionEvents(SPAN);

    expect(answered.ok && answered.data.kind === 'live').toBe(false);

    recover();

    const other = await storedSchedule(
      { origin: ORIGIN, providerId: PROVIDER, serviceAreaId: OTHER_AREA },
      T17,
    );

    expect(other?.events.map((event) => event.date)).toEqual(['2026-12-21']);
  });
});

describe('finding 5: a withdrawal established before submission blocks it', () => {
  it.each([
    ['the shown-morning read', 'last-reminder', undefined, false],
    ['the final settings read', 'settings', 'last-reminder', false],
    ['the shown-morning read, the eviction write refused,', 'last-reminder', undefined, true],
    ['the final settings read, the eviction write refused,', 'settings', 'last-reminder', true],
  ])(
    'withdrawn while the run waits at %s: no notification and no recorded morning',
    async (_case, key, after, evictionFails) => {
      const shown = notifications();
      const api = server();
      const gateway = api.gateway(() => T17);

      await settle(null);
      api.serve(WITH_PAPER);
      await gateway.listCollectionEvents(SPAN);

      const tombstone = deferred();
      const originalSet = fakeBrowser.storage.local.set.bind(fakeBrowser.storage.local);

      const held = holdRead(key, after);

      vi.spyOn(fakeBrowser.storage.local, 'set').mockImplementation(async (items) => {
        if (evictionFails && touchesStore(items, 'schedule-cache')) {
          throw new Error('write refused');
        }

        const result = await originalSet(items);

        if (touchesStore(items, 'schedule-tombstones')) {
          tombstone.resolve();
        }

        return result;
      });

      const run = showReminder({ gateway, now: () => T17 });

      await held.arrived;

      // The withdrawal is established in this worker synchronously; its durable marker is written in the store's one
      // hold, which the reminder holds until it has decided (revision 5), so it lands once the run is released.
      const withdrawing = gateway.invalidateCachedSchedule(SELECTION);

      await idle();
      held.release();
      await Promise.all([run, withdrawing]);
      await tombstone.promise;

      expect(shown()).toEqual([]);
      expect(await lastReminder()).toBeUndefined();
    },
  );
});

describe('finding 6: a reminder never notifies for settings that have reminders switched off', () => {
  it('stays silent and records nothing when reminders are already off', async () => {
    const shown = notifications();
    const api = server();

    await writeSettings({
      ...defaultSettings,
      selection: SELECTION,
      visibleWasteTypes: [...ALL_TYPES],
      remindersEnabled: false,
    });
    api.serve(WITH_PAPER);

    await showReminder({ gateway: api.gateway(() => T17), now: () => T17 });

    expect(shown()).toEqual([]);
    expect(await lastReminder()).toBeUndefined();
  });

  it('stays silent when they are switched off before the first settings read resolves, then reminds once re-enabled', async () => {
    const shown = notifications();
    const api = server();

    await settle(null);
    api.serve(WITH_PAPER);

    const held = holdRead('settings');
    const run = showReminder({ gateway: api.gateway(() => T17), now: () => T17 });

    await held.arrived;
    await writeSettings({
      ...defaultSettings,
      selection: SELECTION,
      visibleWasteTypes: [...ALL_TYPES],
      remindersEnabled: false,
    });
    held.release();
    await run;

    expect(shown()).toEqual([]);
    expect(await lastReminder()).toBeUndefined();

    await settle(null);
    await showReminder({ gateway: api.gateway(() => T17), now: () => T17 });

    expect(shown()).toEqual([
      { id: `${AREA}:2026-12-21`, title: 'Morgen: Altpapier', message: CURBSIDE },
    ]);
  });
});

describe('finding 6 (preparation): switched off while the household bins are being calculated', () => {
  it('stays silent, then reminds exactly once when switched back on', async () => {
    const shown = notifications();
    const api = server();
    const asked = deferred();
    const release = deferred();

    await settle(TUESDAY);
    api.serve(WITH_PAPER);
    api.routes.rules = async () => {
      asked.resolve();
      await release.promise;

      return json(RULES);
    };

    const run = showReminder({ gateway: api.gateway(() => T17), now: () => T17 });

    await asked.promise;
    await writeSettings({
      ...defaultSettings,
      selection: SELECTION,
      visibleWasteTypes: [...ALL_TYPES],
      household: TUESDAY,
      remindersEnabled: false,
    });
    release.resolve();
    await run;

    expect(shown()).toEqual([]);
    expect(await lastReminder()).toBeUndefined();

    api.routes.rules = () => json(RULES);
    await settle(TUESDAY);
    await showReminder({ gateway: api.gateway(() => T17), now: () => T17 });
    await showReminder({ gateway: api.gateway(() => T17), now: () => T17 });

    expect(shown().map((entry) => entry.title)).toEqual(['Morgen: Biotonne und Altpapier']);
  });
});

describe('finding 7: one accepted notification per morning, also when recording it fails', () => {
  const refuseFirstRecord = () => {
    const original = fakeBrowser.storage.local.set.bind(fakeBrowser.storage.local);
    let refused = false;

    vi.spyOn(fakeBrowser.storage.local, 'set').mockImplementation(async (items) => {
      if ('last-reminder' in items && !refused) {
        refused = true;
        throw new Error('write refused');
      }

      return original(items);
    });
  };

  it('two alarms running together submit once', async () => {
    const create = vi.spyOn(fakeBrowser.notifications, 'create');
    const api = server();

    await settle(null);
    api.serve(WITH_PAPER);
    await api.gateway(() => T10).listCollectionEvents(SPAN);
    refuseFirstRecord();

    const gateway = api.gateway(() => T17);

    const runs = await Promise.allSettled([
      showReminder({ gateway, now: () => T17 }),
      showReminder({ gateway, now: () => T17 }),
    ]);

    expect(create).toHaveBeenCalledTimes(1);
    // A refused record is the reminder's own concern: neither alarm fails for it.
    expect(runs.map((run) => run.status)).toEqual(['fulfilled', 'fulfilled']);
  });

  it('a later alarm of the same worker does not submit again, and the record is recovered', async () => {
    const create = vi.spyOn(fakeBrowser.notifications, 'create');
    const api = server();

    await settle(null);
    api.serve(WITH_PAPER);
    await api.gateway(() => T10).listCollectionEvents(SPAN);
    refuseFirstRecord();

    const gateway = api.gateway(() => T17);

    const first = await Promise.allSettled([showReminder({ gateway, now: () => T17 })]);
    const second = await Promise.allSettled([showReminder({ gateway, now: () => T17 })]);

    expect(create).toHaveBeenCalledTimes(1);
    expect([...first, ...second].map((run) => run.status)).toEqual(['fulfilled', 'fulfilled']);
    expect(await lastReminder()).toBe(`${AREA}:2026-12-21`);
  });
});

/** The fake API's response body for one requested range. */
const bodyFor = (area: string, query: URLSearchParams, answer: Answer) =>
  body(area, query.get('from') ?? '', query.get('to') ?? '', answer);
