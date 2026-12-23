import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing';
import { defaultSettings, type HouseholdSetup } from '@/src/storage/settings';
import { readSettingsState, writeSettings } from '@/src/storage/settings-repository';
import {
  ALL_TYPES,
  type Answer,
  AREA,
  CURBSIDE,
  curbside,
  datesOf,
  deferred,
  json,
  MONDAY,
  notifications,
  OFFLINE,
  ORIGIN,
  OTHER_AREA,
  PROVIDER,
  paper,
  RECORD_PREFIX,
  RULES,
  recordedEvents,
  SELECTION,
  server,
  settle,
  stored,
  storedRecords,
  TUESDAY,
  touchesStore,
  yellow,
} from '@/src/test/worker-world';
import { showReminder } from './reminder';

/**
 * Notification safety across every boundary a schedule crosses: the HTTP response, the persisted cache, the
 * ordering of responses, and the reminder run itself.
 *
 * Each sequence is one the independent closure review of Phase 3 revision 1 reproduced (`A`, `D` and `E`), run
 * through the real API client, the real gateway, the real persisted cache and the real reminder. Only the network
 * and the notification surface are replaced, and every response is held behind a barrier the test releases, so
 * nothing depends on timing. Expected notifications are written out by hand from what each step serves.
 */

afterEach(() => {
  vi.restoreAllMocks();
  fakeBrowser.reset();
});

describe('A: a category that must be taken to a drop-off is never told to go out at the kerb', () => {
  const NOV_29 = new Date('2026-11-29T17:00:02.000Z');
  const RANGE = { providerId: PROVIDER, serviceAreaId: AREA, from: '2026-11-29', to: '2027-02-26' };
  const EDITIONS = [
    { id: 'calendar-2026', retrievedAt: '2026-11-29T11:00:00.000Z' },
    { id: 'calendar-2027', retrievedAt: '2026-11-29T10:00:00.000Z' },
  ];

  it.each([
    ['hazardous', 'Schadstoffe'],
    ['small_electronics', 'Elektrokleinteile'],
  ])(
    'refuses %s published as a curbside collection over HTTP, also after a worker restart',
    async (wasteType, title) => {
      const api = server();
      const shown = notifications();

      await settle(null);
      api.serve({ events: [curbside('2026-11-30', wasteType, title)], editions: EDITIONS });

      const answered = await api.gateway(() => NOV_29).listCollectionEvents(RANGE);

      expect(answered.ok).toBe(false);

      await showReminder({ gateway: api.gateway(() => NOV_29), now: () => NOV_29 });

      expect(shown()).toEqual([]);
    },
  );

  it('refuses a stored record whose category was changed to one the source collects only by drop-off', async () => {
    const api = server();
    const shown = notifications();
    const at = new Date('2026-12-20T17:00:00.000Z');

    await settle(null);
    api.serve({
      events: [paper('2026-12-21')],
      editions: [
        { id: 'calendar-2026', retrievedAt: '2026-12-20T10:00:00.000Z' },
        { id: 'calendar-2027', retrievedAt: '2026-12-20T10:00:00.000Z' },
      ],
    });
    await api
      .gateway(() => at)
      .listCollectionEvents({
        ...RANGE,
        from: '2026-12-20',
        to: '2027-03-19',
      });

    const raw = storedRecords(await fakeBrowser.storage.local.get(null));

    for (const entry of Object.values(raw)) {
      for (const event of recordedEvents(entry)) {
        event.wasteType = 'hazardous';
      }
    }

    // Written back to each area's own record item (revision 6).
    await fakeBrowser.storage.local.set(
      Object.fromEntries(
        Object.entries(raw).map(([key, entry]) => [`${RECORD_PREFIX}${key}`, entry]),
      ),
    );
    api.routes.events = OFFLINE;

    await showReminder({ gateway: api.gateway(() => at), now: () => at });

    expect(shown()).toEqual([]);
  });

  it('does not trust a record stored before methods were declared, even one that looks complete', async () => {
    const api = server();
    const shown = notifications();
    const at = new Date('2026-12-20T17:00:00.000Z');

    await settle(null);
    await fakeBrowser.storage.local.set({
      'schedule-cache': {
        [`${ORIGIN}|${PROVIDER}|${AREA}`]: {
          origin: ORIGIN,
          providerId: PROVIDER,
          serviceAreaId: AREA,
          schedule: {
            events: [curbside('2026-12-21', 'hazardous', 'Schadstoffe')],
            provenance: {
              providerName: 'Kommunaler Servicebetrieb',
              sourceName: 'Kommunaler Servicebetrieb',
              landingPageUrl:
                'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine-digital/',
              attribution: 'Kommunaler Servicebetrieb, Koblenz',
              timeZone: 'Europe/Berlin',
              locality: 'Koblenz',
              areaName: 'Neuendorf',
              retrievedAt: '2026-12-20T10:00:00.000Z',
              freshness: 'fresh',
              coverage: ['hazardous', 'paper'],
              validity: { from: '2026-01-01', to: '2027-12-31' },
            },
            servedRange: { from: '2026-12-20', to: '2027-03-19' },
            evidence: [{ id: 'calendar-2026', retrievedAt: '2026-12-20T10:00:00.000Z' }],
          },
          storedAt: '2026-12-20T10:00:00.000Z',
        },
      },
    });

    await showReminder({ gateway: api.gateway(() => at), now: () => at });

    expect(shown()).toEqual([]);
  });
});

describe('D: per-calendar evidence decides what is stored and what each caller is handed', () => {
  const AT = new Date('2026-11-29T17:00:02.000Z');
  const WIDE = { providerId: PROVIDER, serviceAreaId: AREA, from: '2026-11-29', to: '2027-02-26' };
  const NARROW = { ...WIDE, to: '2026-11-30' };
  /** Read while the 2026 cache was still the 11:00 one, finishing after 2027 refreshed. */
  const WIDE_ANSWER: Answer = {
    events: [paper('2026-11-30'), yellow('2026-12-29'), paper('2027-01-07')],
    editions: [
      { id: 'calendar-2026', retrievedAt: '2026-11-29T11:00:00.000Z' },
      { id: 'calendar-2027', retrievedAt: '2026-11-29T17:00:01.000Z' },
    ],
  };
  /** The 17:00 refresh of 2026 cancelled 30 November; it saw only the cached 10:00 2027. */
  const NARROW_ANSWER: Answer = {
    events: [],
    editions: [
      { id: 'calendar-2026', retrievedAt: '2026-11-29T17:00:00.000Z' },
      { id: 'calendar-2027', retrievedAt: '2026-11-29T10:00:00.000Z' },
    ],
  };

  const deliver = async (order: readonly ('wide' | 'narrow')[]) => {
    const api = server();
    const gateway = api.gateway(() => AT);
    const handed: Record<string, string[]> = {};

    await settle(null);

    for (const which of order) {
      api.serve(which === 'wide' ? WIDE_ANSWER : NARROW_ANSWER);
      handed[which] = datesOf(await gateway.listCollectionEvents(which === 'wide' ? WIDE : NARROW));
    }

    return { api, handed };
  };

  it.each([[['wide', 'narrow'] as const], [['narrow', 'wide'] as const]])(
    'never restores the cancelled 30 November, delivered %j',
    async (order) => {
      const shown = notifications();
      const { api, handed } = await deliver(order);

      expect(handed.narrow).not.toContain('2026-11-30 paper');
      expect(await stored(AT)).not.toContain('2026-11-30 paper');

      api.routes.events = OFFLINE;
      await showReminder({ gateway: api.gateway(() => AT), now: () => AT });

      expect(shown()).toEqual([]);
    },
  );

  it('recovers on a response that is newer for every calendar, including a genuine reinstatement', async () => {
    const shown = notifications();
    const { api } = await deliver(['wide', 'narrow']);

    api.serve({
      events: [paper('2026-11-30'), yellow('2026-12-29'), paper('2027-01-07')],
      editions: [
        { id: 'calendar-2026', retrievedAt: '2026-11-29T17:00:01.500Z' },
        { id: 'calendar-2027', retrievedAt: '2026-11-29T17:00:01.500Z' },
      ],
    });
    expect(datesOf(await api.gateway(() => AT).listCollectionEvents(WIDE))).toContain(
      '2026-11-30 paper',
    );

    api.routes.events = OFFLINE;
    await showReminder({ gateway: api.gateway(() => AT), now: () => AT });

    expect(shown()).toEqual([
      { id: `${AREA}:2026-11-30`, title: 'Morgen: Altpapier', message: CURBSIDE },
    ]);
  });

  it('leaves another area entirely alone', async () => {
    const api = server();
    const gateway = api.gateway(() => AT);

    await settle(null);
    api.serve({
      events: [paper('2026-11-30', OTHER_AREA)],
      editions: [{ id: 'calendar-2026', retrievedAt: '2026-11-29T09:00:00.000Z' }],
    });
    await gateway.listCollectionEvents({ ...WIDE, serviceAreaId: OTHER_AREA });
    api.serve(WIDE_ANSWER);
    await gateway.listCollectionEvents(WIDE);
    api.serve(NARROW_ANSWER);
    await gateway.listCollectionEvents(NARROW);

    expect(await stored(AT, OTHER_AREA)).toEqual(['2026-11-30 paper']);
  });

  it('replaces a record stored before evidence existed instead of preferring it, and keeps every setting', async () => {
    const api = server();
    const shown = notifications();
    const at = new Date('2026-12-20T17:00:00.000Z');

    await settle(TUESDAY);

    const before = await readSettingsState();

    await fakeBrowser.storage.local.set({
      'schedule-cache': {
        [`${ORIGIN}|${PROVIDER}|${AREA}`]: {
          origin: ORIGIN,
          providerId: PROVIDER,
          serviceAreaId: AREA,
          schedule: {
            events: [paper('2026-12-21')],
            provenance: {
              providerName: 'Kommunaler Servicebetrieb',
              sourceName: 'Kommunaler Servicebetrieb',
              landingPageUrl:
                'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine-digital/',
              attribution: 'Kommunaler Servicebetrieb, Koblenz',
              timeZone: 'Europe/Berlin',
              locality: 'Koblenz',
              areaName: 'Neuendorf',
              retrievedAt: '2026-12-19T17:00:00.000Z',
              freshness: 'fresh',
              coverage: ['hazardous', 'paper', 'small_electronics', 'yellow_bag'],
              validity: { from: '2026-01-01', to: '2026-12-31' },
            },
            servedRange: { from: '2026-12-19', to: '2026-12-31' },
          },
          storedAt: '2026-12-19T17:00:00.000Z',
        },
      },
    });

    // December re-read with the cancellation; January served stale from its retrieval on the 18th.
    api.serve({
      events: [yellow('2026-12-29'), paper('2027-01-07')],
      editions: [
        { id: 'calendar-2026', retrievedAt: '2026-12-20T17:00:00.000Z' },
        { id: 'calendar-2027', retrievedAt: '2026-12-18T17:00:00.000Z' },
      ],
      periods: [
        { from: '2026-12-20', to: '2026-12-31', state: 'fresh' },
        { from: '2027-01-01', to: '2027-03-19', state: 'stale' },
      ],
    });
    await api
      .gateway(() => at)
      .listCollectionEvents({
        providerId: PROVIDER,
        serviceAreaId: AREA,
        from: '2026-12-20',
        to: '2027-03-19',
      });

    expect(await stored(at)).toEqual(['2026-12-29 yellow_bag', '2027-01-07 paper']);

    api.routes.events = OFFLINE;
    await showReminder({ gateway: api.gateway(() => at), now: () => at });

    // Tuesday: the calculated Bio moved from 22 to 21 December is still due; the cancelled paper is not.
    expect(shown().map((notification) => notification.title)).toEqual(['Morgen: Biotonne']);
    expect(await readSettingsState()).toEqual(before);
  });

  it('never hands a caller a response it knows to be superseded, even when nothing stored covers its range', async () => {
    const api = server();
    const gateway = api.gateway(() => new Date('2026-12-20T17:00:00.000Z'));

    await settle(null);
    api.serve({
      events: [paper('2027-01-07')],
      editions: [
        { id: 'calendar-2026', retrievedAt: '2026-12-20T16:00:00.000Z' },
        { id: 'calendar-2027', retrievedAt: '2026-12-20T16:00:00.000Z' },
      ],
    });
    await gateway.listCollectionEvents({
      providerId: PROVIDER,
      serviceAreaId: AREA,
      from: '2027-01-01',
      to: '2027-03-31',
    });

    api.serve({
      events: [paper('2026-12-21')],
      editions: [
        { id: 'calendar-2026', retrievedAt: '2026-12-20T09:00:00.000Z' },
        { id: 'calendar-2027', retrievedAt: '2026-12-20T09:00:00.000Z' },
      ],
    });

    const late = await gateway.listCollectionEvents({
      providerId: PROVIDER,
      serviceAreaId: AREA,
      from: '2026-12-20',
      to: '2026-12-22',
    });

    expect(datesOf(late)).not.toContain('2026-12-21 paper');
  });
});

describe('E: a reminder already running never delivers a decision that was superseded meanwhile', () => {
  const T10 = new Date('2026-12-20T10:00:00.000Z');
  const T17 = new Date('2026-12-20T17:00:00.000Z');
  const SPAN = { providerId: PROVIDER, serviceAreaId: AREA, from: '2026-12-20', to: '2027-03-19' };
  const WARM: Answer = {
    events: [paper('2026-12-21'), yellow('2026-12-29'), paper('2027-01-07')],
    editions: [
      { id: 'calendar-2026', retrievedAt: '2026-12-20T10:00:00.000Z' },
      { id: 'calendar-2027', retrievedAt: '2026-12-20T10:00:00.000Z' },
    ],
  };
  const CANCELLED: Answer = {
    events: [yellow('2026-12-29'), paper('2027-01-07')],
    editions: [
      { id: 'calendar-2026', retrievedAt: '2026-12-20T17:00:00.000Z' },
      { id: 'calendar-2027', retrievedAt: '2026-12-20T10:00:00.000Z' },
    ],
  };

  /** A reminder held at the household rules, after it has read the cached official decision. */
  const heldReminder = async (household: HouseholdSetup | null, warm: Answer = WARM) => {
    const api = server();
    const gateway = api.gateway(() => T17);
    const asked = deferred();
    const release = deferred();

    await settle(household);
    api.serve(warm);
    await api.gateway(() => T10).listCollectionEvents(SPAN);
    api.routes.rules = async () => {
      asked.resolve();
      await release.promise;

      return json(RULES);
    };

    const run = showReminder({ gateway, now: () => T17 });

    return { api, gateway, asked: asked.promise, release: release.resolve, run };
  };

  it('stays silent when the cancellation is stored while the run waits for the household rules', async () => {
    const shown = notifications();
    const held = await heldReminder(MONDAY);

    await held.asked;
    held.api.serve(CANCELLED);

    const refreshed = await held.gateway.listCollectionEvents(SPAN);

    expect(datesOf(refreshed)).toEqual(['2026-12-29 yellow_bag', '2027-01-07 paper']);
    expect(await stored(T17)).toEqual(['2026-12-29 yellow_bag', '2027-01-07 paper']);

    held.release();
    await held.run;

    expect(shown()).toEqual([]);
  });

  it('delivers the corrected day only: a move away from tomorrow during the run is honoured', async () => {
    const shown = notifications();
    const held = await heldReminder(MONDAY);

    await held.asked;
    held.api.serve({ ...CANCELLED, events: [paper('2026-12-22'), ...CANCELLED.events] });
    await held.gateway.listCollectionEvents(SPAN);
    held.release();
    await held.run;

    expect(shown()).toEqual([]);
  });

  it('keeps an independently due household collection when the official one is withdrawn meanwhile', async () => {
    const shown = notifications();
    const held = await heldReminder(TUESDAY);

    await held.asked;
    held.api.serve(CANCELLED);
    await held.gateway.listCollectionEvents(SPAN);
    held.release();
    await held.run;

    expect(shown()).toEqual([
      {
        id: `${AREA}:2026-12-21`,
        title: 'Morgen: Biotonne',
        message: `${CURBSIDE} Berechnet aus den Regeln des Betriebs und deinem bestätigten Abfuhrtag.`,
      },
    ]);
  });

  it('keeps an unaffected official category on the same morning', async () => {
    const shown = notifications();
    const held = await heldReminder(MONDAY, {
      ...WARM,
      events: [paper('2026-12-21'), yellow('2026-12-21'), paper('2027-01-07')],
    });

    await held.asked;
    held.api.serve({ ...CANCELLED, events: [yellow('2026-12-21'), paper('2027-01-07')] });
    await held.gateway.listCollectionEvents(SPAN);
    held.release();
    await held.run;

    expect(shown()).toEqual([
      { id: `${AREA}:2026-12-21`, title: 'Morgen: Gelber Sack', message: CURBSIDE },
    ]);
  });

  it('delivers the unchanged decision exactly once, however many alarms run for the morning', async () => {
    const shown = notifications();
    const api = server();

    await settle(MONDAY);
    api.serve(WARM);
    await api.gateway(() => T10).listCollectionEvents(SPAN);

    const gateway = api.gateway(() => T17);

    await Promise.all([
      showReminder({ gateway, now: () => T17 }),
      showReminder({ gateway, now: () => T17 }),
    ]);
    await showReminder({ gateway, now: () => T17 });

    expect(shown()).toEqual([
      { id: `${AREA}:2026-12-21`, title: 'Morgen: Altpapier', message: CURBSIDE },
    ]);
  });

  const base = {
    ...defaultSettings,
    selection: SELECTION,
    visibleWasteTypes: [...ALL_TYPES],
    household: MONDAY,
  };

  it.each([
    ['reminders are switched off', { ...base, remindersEnabled: false }],
    [
      'another area is chosen',
      { ...base, selection: { providerId: PROVIDER, serviceAreaId: OTHER_AREA } },
    ],
    ['paper is hidden', { ...base, visibleWasteTypes: ['yellow_bag' as const] }],
    ['the confirmed weekday changes', { ...base, household: TUESDAY }],
  ])('says nothing when %s during the run', async (_case, changed) => {
    const shown = notifications();
    const held = await heldReminder(MONDAY);

    await held.asked;
    await writeSettings(changed);
    held.release();
    await held.run;

    expect(shown()).toEqual([]);
  });

  /** Holds the next write of the schedule cache until released, and says when it has started. */
  const holdNextCacheWrite = () => {
    const started = deferred();
    const release = deferred();
    const original = fakeBrowser.storage.local.set.bind(fakeBrowser.storage.local);
    let held = false;

    vi.spyOn(fakeBrowser.storage.local, 'set').mockImplementation(async (items) => {
      if (!held && touchesStore(items, 'schedule-cache')) {
        held = true;
        started.resolve();
        await release.promise;
      }

      return original(items);
    });

    return { started: started.promise, release: release.resolve };
  };

  it('honours a cancellation whose write is still in progress when the final decision begins', async () => {
    const shown = notifications();
    const held = await heldReminder(MONDAY);

    await held.asked;

    const write = holdNextCacheWrite();

    held.api.serve(CANCELLED);

    const refreshing = held.gateway.listCollectionEvents(SPAN);

    await write.started;
    // The reminder finishes preparing while the cancellation is being stored, and reaches its decision.
    held.release();
    // Released only once the reminder is waiting on the cache, so the write is what it decides against.
    await Promise.resolve();
    write.release();
    await Promise.all([held.run, refreshing]);

    expect(shown()).toEqual([]);
  });

  it('lets a cancellation arriving during delivery land only once the notification exists', async () => {
    const api = server();
    const creating = deferred();
    const finish = deferred();
    const order: string[] = [];

    await settle(MONDAY);
    api.serve(WARM);
    await api.gateway(() => T10).listCollectionEvents(SPAN);

    vi.spyOn(fakeBrowser.notifications, 'create').mockImplementation(async (id) => {
      creating.resolve();
      await finish.promise;
      order.push('notification created');

      return typeof id === 'string' ? id : '';
    });

    const gateway = api.gateway(() => T17);
    const run = showReminder({ gateway, now: () => T17 });

    await creating.promise;
    api.serve(CANCELLED);

    const refreshing = gateway.listCollectionEvents(SPAN).then(() => {
      order.push('cancellation stored');
    });

    // The refresh is waiting for the cache while the notification is being created. Read from storage directly:
    // any read through the cache would itself wait for the hold.
    for (let turn = 0; turn < 20; turn += 1) {
      await Promise.resolve();
    }

    const raw = storedRecords(await fakeBrowser.storage.local.get(null));

    expect(
      Object.values(raw).flatMap((entry) => recordedEvents(entry).map((event) => event.date)),
    ).toEqual(['2026-12-21', '2026-12-29', '2027-01-07']);
    expect(order).toEqual([]);

    finish.resolve();
    await Promise.all([run, refreshing]);

    expect(order).toEqual(['notification created', 'cancellation stored']);
    expect(await stored(T17)).toEqual(['2026-12-29 yellow_bag', '2027-01-07 paper']);
  });

  it('records nothing when the browser refuses the notification, so a later alarm still reminds', async () => {
    const api = server();

    await settle(MONDAY);
    api.serve(WARM);
    await api.gateway(() => T10).listCollectionEvents(SPAN);

    const create = vi
      .spyOn(fakeBrowser.notifications, 'create')
      .mockRejectedValueOnce(new Error('denied'));
    const gateway = api.gateway(() => T17);

    await expect(showReminder({ gateway, now: () => T17 })).resolves.toBeUndefined();
    await showReminder({ gateway, now: () => T17 });

    expect(create).toHaveBeenCalledTimes(2);
  });
});
