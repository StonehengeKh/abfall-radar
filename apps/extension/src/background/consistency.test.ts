import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing';
import { useSchedule } from '@/src/hooks/use-schedule';
import { createMessagingClient } from '@/src/messaging/client';
import type { ScheduleView } from '@/src/schedule/view-state';
import { resetWorkerMemory } from '@/src/storage/worker-memory';
import { AFTER, BEFORE, STRONGER } from '@/src/test/single-process-answers';
import {
  type Answer,
  AREA,
  body,
  CURBSIDE,
  datesOf,
  deferred,
  json,
  MONDAY,
  notifications,
  OFFLINE,
  OTHER_AREA,
  PROVIDER,
  paper,
  RULES,
  SELECTION,
  server,
  settle,
  TUESDAY,
  touchesStore,
  yellow,
} from '@/src/test/worker-world';
import { showReminder } from './reminder';

/**
 * Revision 4 of Phase 3: the counterexamples of the independent closure review of revision 3 (findings A–G), each run
 * through the real API client, gateway, persisted cache, settings repository, reminder and — for the popup — the real
 * `useSchedule` hook reaching the worker through the real message path. Only the network and `notifications.create`
 * are replaced, and every interleaving is a promise the test releases.
 *
 * Every expected outcome is written out by hand from what each step serves, before and independently of the code under
 * test. Finding letters refer to `AbfallRadar-AR-010-phase3-closure-review-v3-2026-12-22.md`.
 */

const AT_10 = [
  { id: 'calendar-2026', retrievedAt: '2026-12-20T10:00:00.000Z' },
  { id: 'calendar-2027', retrievedAt: '2026-12-20T10:00:00.000Z' },
];
const AT_17 = [
  { id: 'calendar-2026', retrievedAt: '2026-12-20T17:00:00.000Z' },
  { id: 'calendar-2027', retrievedAt: '2026-12-20T17:00:00.000Z' },
];
const T17 = new Date('2026-12-20T17:00:00.000Z');
/** What `deriveTargetRange` asks for on 20 December in Berlin: today and 90 days. */
const SPAN = { ...SELECTION, from: '2026-12-20', to: '2027-03-20' };

const lastReminder = async () =>
  (await fakeBrowser.storage.local.get('last-reminder'))['last-reminder'];

/** A rebuilt service worker over the same browser storage: every module's memory is gone, storage is not. */
const rebuild = (api: ReturnType<typeof server>, now: () => Date) => {
  resetWorkerMemory();

  return api.gateway(now);
};

/** What a restore of the selected area presents, as `date type`, or `null` when nothing is restorable. */
const restored = async (gateway: ReturnType<ReturnType<typeof server>['gateway']>, area = AREA) => {
  const result = await gateway.restoreCachedSchedule({
    providerId: PROVIDER,
    serviceAreaId: area,
  });

  return result === null
    ? null
    : result.schedule.events.map((event) => `${event.date} ${event.wasteType}`);
};

/** Holds the first storage read naming `key` (after one naming `after`, if given) until released. */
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

/** Refuses the storage reads naming `key` whose ordinal (counted from now) satisfies `which`, until switched off. */
const refuseReads = (key: string, which: (n: number) => boolean) => {
  const original = fakeBrowser.storage.local.get.bind(fakeBrowser.storage.local);
  let count = 0;
  let active = true;

  vi.spyOn(fakeBrowser.storage.local, 'get').mockImplementation(async (keys) => {
    if (active && JSON.stringify(keys ?? null).includes(key) && which(++count)) {
      throw new Error('read refused');
    }

    return original(keys);
  });

  return () => {
    active = false;
  };
};

/** Refuses the storage writes of `key` whose ordinal (counted from now) satisfies `which`, until switched off. */
const refuseWrites = (key: string, which: (n: number) => boolean = () => true) => {
  const original = fakeBrowser.storage.local.set.bind(fakeBrowser.storage.local);
  let count = 0;
  let active = true;

  vi.spyOn(fakeBrowser.storage.local, 'set').mockImplementation(async (items) => {
    if (active && touchesStore(items, key) && which(++count)) {
      throw new Error('write refused');
    }

    return original(items);
  });

  return () => {
    active = false;
  };
};

afterEach(() => {
  vi.restoreAllMocks();
  fakeBrowser.reset();
});

describe('finding A: two valid answers of one API process never revive X or the cancelled px, in either order', () => {
  /** Delivers one exact answer through the worker's own collection-events path, for the range it answers. */
  const deliver = async (
    api: ReturnType<typeof server>,
    gateway: ReturnType<ReturnType<typeof server>['gateway']>,
    answer: typeof BEFORE | typeof AFTER | typeof STRONGER,
  ) => {
    api.routes.events = () => json(answer);

    return gateway.listCollectionEvents({
      ...SELECTION,
      from: answer.meta.range.from,
      to: answer.meta.range.to,
    });
  };

  const NO_X = ['2026-12-21 paper', '2026-12-22 paper'];

  it.each([
    ['AFTER, then BEFORE', [AFTER, BEFORE]],
    ['BEFORE, then AFTER', [BEFORE, AFTER]],
  ] as const)(
    '%s: no caller, restore, rebuilt worker or alarm presents them; Y stays, January waits for a newer reading',
    async (_order, [first, second]) => {
      const shown = notifications();
      const api = server();
      let clock = new Date('2026-12-20T17:00:01.000Z');
      const now = () => clock;
      const gateway = api.gateway(now);

      await settle(null);
      await deliver(api, gateway, first);

      const answered = datesOf(await deliver(api, gateway, second));

      for (const date of NO_X) {
        expect(answered).not.toContain(date);
      }

      api.routes.events = OFFLINE;

      // The evening of the 20th, about Monday the 21st.
      clock = new Date('2026-12-20T17:00:05.000Z');
      await showReminder({ gateway, now });

      // The evening of the 21st, about Tuesday the 22nd — and the same from a worker rebuilt over the same storage.
      clock = new Date('2026-12-21T17:00:00.000Z');

      const presented = await restored(gateway);

      /*
       * Y is stated by both answers. January is stated only by BEFORE, whose 2026 reading AFTER supersedes; AFTER could not
       * read January at all, so whether its newer 2026 reading changed January is unknown (ADR 0008, revision 5: what an
       * older retrieval said about a day the newer one did not state is unverified). Released builds showed AFTER's
       * schedule alone once it arrived last; this withholds January in both orders, until a reading as new as AFTER's
       * states it (the STRONGER case below).
       */
      expect(presented).toEqual(expect.arrayContaining(['2026-12-29 yellow_bag']));
      expect(presented).not.toContain('2027-01-07 paper');

      for (const date of NO_X) {
        expect(presented).not.toContain(date);
      }

      await showReminder({ gateway, now });

      const rebuilt = rebuild(api, now);
      const afterRestart = await restored(rebuilt);

      expect(afterRestart).toEqual(expect.arrayContaining(['2026-12-29 yellow_bag']));
      expect(afterRestart).not.toContain('2027-01-07 paper');

      for (const date of NO_X) {
        expect(afterRestart).not.toContain(date);
      }

      await showReminder({ gateway: rebuilt, now });

      expect(shown()).toEqual([]);
      expect(await lastReminder()).toBeUndefined();
    },
  );

  it.each([
    ['AFTER, then BEFORE', [AFTER, BEFORE]],
    ['BEFORE, then AFTER', [BEFORE, AFTER]],
  ] as const)(
    '%s, then stronger evidence: the 22nd stays silent, and an authoritative reinstatement is announced',
    async (_order, [first, second]) => {
      const shown = notifications();
      const api = server();
      let clock = new Date('2026-12-20T17:00:01.000Z');
      const now = () => clock;
      const gateway = api.gateway(now);

      await settle(null);
      await deliver(api, gateway, first);
      await deliver(api, gateway, second);

      clock = new Date('2026-12-21T00:00:00.000Z');
      await deliver(api, gateway, STRONGER);
      api.routes.events = OFFLINE;

      clock = new Date('2026-12-21T17:00:00.000Z');
      await showReminder({ gateway, now });

      expect(shown()).toEqual([]);

      // Both calendars read later still, now stating px again (a reinstatement at a higher sequence).
      const reinstated = structuredClone(STRONGER) as unknown as {
        data: unknown[];
        meta: { editions: { id: string; retrievedAt: string }[]; retrievedAt: string };
      };

      reinstated.data = [paper('2026-12-22'), ...reinstated.data];
      reinstated.meta.editions = reinstated.meta.editions.map((edition) => ({
        ...edition,
        retrievedAt: '2026-12-21T12:00:00.000Z',
      }));
      reinstated.meta.retrievedAt = '2026-12-21T12:00:00.000Z';
      api.routes.events = () => json(reinstated);
      await gateway.listCollectionEvents({ ...SELECTION, from: '2026-12-20', to: '2027-03-20' });
      api.routes.events = OFFLINE;

      await showReminder({ gateway, now });

      expect(shown()).toEqual([
        { id: `${AREA}:2026-12-22`, title: 'Morgen: Altpapier', message: CURBSIDE },
      ]);
    },
  );

  /** One full answer for `SPAN` with the given events and retrievals. */
  const full = (
    events: Answer['events'],
    editions: Answer['editions'],
    periods?: Answer['periods'],
  ) =>
    body(AREA, SPAN.from, SPAN.to, {
      events,
      editions,
      ...(periods === undefined ? {} : { periods }),
    });

  it.each([
    ['negative, disjoint slice, positive', 'negative'],
    ['positive, disjoint slice, negative', 'positive'],
  ])('equal retrievals (%s): the 21st is never announced or restored', async (_order, firstIs) => {
    const shown = notifications();
    const api = server();
    const gateway = api.gateway(() => T17);
    const negative = full([yellow('2026-12-29')], AT_10);
    const positive = full([paper('2026-12-21'), yellow('2026-12-29')], AT_10);
    const slice = body(AREA, '2026-12-25', '2027-01-02', {
      events: [yellow('2026-12-29')],
      editions: AT_10,
    });

    await settle(null);

    for (const answer of firstIs === 'negative'
      ? [negative, slice, positive]
      : [positive, slice, negative]) {
      api.routes.events = () => json(answer);
      await gateway.listCollectionEvents({
        ...SELECTION,
        from: answer.meta.range.from,
        to: answer.meta.range.to,
      });
    }

    api.routes.events = OFFLINE;

    expect(await restored(gateway)).not.toContain('2026-12-21 paper');

    await showReminder({ gateway, now: () => T17 });

    expect(shown()).toEqual([]);
  });

  it.each([
    ['the gap answer first', 'gap'],
    ['the full answer first', 'full'],
  ])(
    'crossed retrievals, one answer with a gap (%s): the contested 22nd is never announced',
    async (_order, firstIs) => {
      const shown = notifications();
      const api = server();
      let clock = T17;
      const now = () => clock;
      const gateway = api.gateway(now);
      // 2026 newer here, 2027 newer there: neither answer is newer for every calendar.
      const gap = full(
        [yellow('2026-12-29')],
        [
          { id: 'calendar-2026', retrievedAt: '2026-12-20T12:00:00.000Z' },
          { id: 'calendar-2027', retrievedAt: '2026-12-20T10:00:00.000Z' },
        ],
        [
          { from: '2026-12-20', to: '2026-12-20', state: 'fresh' },
          { from: '2026-12-21', to: '2026-12-21', state: 'invalid' },
          { from: '2026-12-22', to: '2027-03-20', state: 'fresh' },
        ],
      );
      const whole = full(
        [paper('2026-12-22'), yellow('2026-12-29')],
        [
          { id: 'calendar-2026', retrievedAt: '2026-12-20T10:00:00.000Z' },
          { id: 'calendar-2027', retrievedAt: '2026-12-20T12:00:00.000Z' },
        ],
      );

      await settle(null);

      for (const answer of firstIs === 'gap' ? [gap, whole] : [whole, gap]) {
        api.routes.events = () => json(answer);
        await gateway.listCollectionEvents(SPAN);
      }

      api.routes.events = OFFLINE;
      clock = new Date('2026-12-21T17:00:00.000Z');
      await showReminder({ gateway, now });

      expect(shown()).toEqual([]);

      // Safety and availability apart: the 29th is confirmed by both answers and stays presentable.
      const presented = await restored(gateway);

      expect(presented ?? []).toContain('2026-12-29 yellow_bag');
      expect(presented).not.toContain('2026-12-22 paper');
    },
  );
});

describe('finding E: a gap does not hide independent later reminders during an outage', () => {
  it('announces the confirmed yellow collection on the 22nd from a server answer with an invalid 21st', async () => {
    const shown = notifications();
    const api = server();
    let clock = T17;
    const now = () => clock;
    const gateway = api.gateway(now);
    const gap = body(AREA, '2026-12-19', '2027-01-31', {
      events: [
        paper('2026-12-20'),
        yellow('2026-12-22'),
        yellow('2026-12-29'),
        paper('2027-01-07'),
      ],
      editions: AT_10,
      periods: [
        { from: '2026-12-19', to: '2026-12-20', state: 'fresh' },
        { from: '2026-12-21', to: '2026-12-21', state: 'invalid' },
        { from: '2026-12-22', to: '2027-01-31', state: 'fresh' },
      ],
    });

    await settle(null);
    api.routes.events = () => json(gap);
    await gateway.listCollectionEvents({ ...SELECTION, from: '2026-12-19', to: '2027-01-31' });
    api.routes.events = OFFLINE;

    clock = new Date('2026-12-21T17:00:00.000Z');

    expect(await restored(gateway)).toEqual([
      '2026-12-22 yellow_bag',
      '2026-12-29 yellow_bag',
      '2027-01-07 paper',
    ]);

    await showReminder({ gateway, now });

    expect(shown()).toEqual([
      { id: `${AREA}:2026-12-22`, title: 'Morgen: Gelber Sack', message: CURBSIDE },
    ]);
  });

  it.each([
    ['with the paper first', true],
    ['without the paper first', false],
  ])(
    'announces it from two equal answers that disagree only about the 21st (%s)',
    async (_order, paperFirst) => {
      const shown = notifications();
      const api = server();
      let clock = T17;
      const now = () => clock;
      const gateway = api.gateway(now);
      const withPaper: Answer = {
        events: [paper('2026-12-21'), yellow('2026-12-22'), yellow('2026-12-29')],
        editions: AT_10,
      };
      const withoutPaper: Answer = { ...withPaper, events: withPaper.events.slice(1) };

      await settle(null);

      for (const answer of paperFirst ? [withPaper, withoutPaper] : [withoutPaper, withPaper]) {
        api.serve(answer);
        await gateway.listCollectionEvents(SPAN);
      }

      api.routes.events = OFFLINE;
      clock = new Date('2026-12-21T17:00:00.000Z');
      await showReminder({ gateway, now });

      expect(shown()).toEqual([
        { id: `${AREA}:2026-12-22`, title: 'Morgen: Gelber Sack', message: CURBSIDE },
      ]);
    },
  );
});

describe('finding D: the popup never keeps presenting a day the worker just disputed', () => {
  const ONLY_21 = [
    { from: '2026-12-20', to: '2026-12-20', state: 'unavailable' },
    { from: '2026-12-21', to: '2026-12-21', state: 'fresh' },
    { from: '2026-12-22', to: '2027-03-20', state: 'unavailable' },
  ];

  const presentedBy = (view: ScheduleView): string[] =>
    view.kind === 'live' || view.kind === 'cached'
      ? view.events.map((event) => `${event.date} ${event.type}`)
      : [];

  const settled = (view: ScheduleView): boolean =>
    view.kind !== 'loading' && !(view.kind === 'cached' && view.reason === 'refreshing');

  const open = (gateway: ReturnType<ReturnType<typeof server>['gateway']>) =>
    renderHook(() =>
      useSchedule({
        selection: SELECTION,
        providerVerification: {
          kind: 'offered',
          provider: { id: PROVIDER, name: 'Kommunaler Servicebetrieb', sourceKind: 'official_ics' },
        },
        onAreaUnavailable: () => {},
        client: createMessagingClient((message) => gateway.handle(message)),
        now: () => T17,
      }),
    );

  it('withholds the disputed paper in the first settled render, and does not call the valid answers unreadable on reopening', async () => {
    const api = server();
    const gateway = api.gateway(() => T17);

    await settle(null);
    api.serve({ events: [paper('2026-12-21')], editions: AT_10, periods: ONLY_21 });
    await gateway.listCollectionEvents(SPAN);

    // The same retrievals and the same coverage, without the paper: two valid answers that disagree.
    api.serve({ events: [], editions: AT_10, periods: ONLY_21 });

    const first = open(gateway);

    await waitFor(() => expect(settled(first.result.current.view)).toBe(true));

    expect(presentedBy(first.result.current.view)).not.toContain('2026-12-21 paper');

    first.unmount();

    const reopened = open(gateway);

    await waitFor(() => expect(settled(reopened.result.current.view)).toBe(true));

    expect(presentedBy(reopened.result.current.view)).not.toContain('2026-12-21 paper');
    expect(reopened.result.current.view).not.toMatchObject({
      kind: 'error',
      failure: { kind: 'invalid_response' },
    });
  });
});

describe('finding B: a rejected storage operation never returns a known loser or forgets a received cancellation', () => {
  const NARROW = { ...SELECTION, from: '2026-12-20', to: '2026-12-22' };

  /** The 10:00 paper answer for the narrow range is held while the 17:00 cancellation for the span completes. */
  const lateLoser = async () => {
    const api = server();
    const gateway = api.gateway(() => T17);
    const asked = deferred();
    const release = deferred();

    await settle(null);
    api.routes.events = async (query, area) => {
      if (query.get('to') === NARROW.to) {
        asked.resolve();
        await release.promise;

        return json(
          body(area, NARROW.from, NARROW.to, { events: [paper('2026-12-21')], editions: AT_10 }),
        );
      }

      return json(
        body(area, SPAN.from, SPAN.to, { events: [yellow('2026-12-29')], editions: AT_17 }),
      );
    };

    const late = gateway.listCollectionEvents(NARROW);

    await asked.promise;
    await gateway.listCollectionEvents(SPAN);

    return { api, gateway, late, release: release.resolve };
  };

  it.each([
    ['the first withdrawal-marker read', (n: number) => n === 1],
    ['the second withdrawal-marker read', (n: number) => n === 2],
    ['both withdrawal-marker reads', (n: number) => n <= 2],
  ])(
    'refusing %s while the older answer is processed: its caller never receives the cancelled paper',
    async (_case, which) => {
      const shown = notifications();
      const { api, gateway, late, release } = await lateLoser();

      const recover = refuseReads('schedule-tombstones', which);

      release();

      expect(datesOf(await late)).not.toContain('2026-12-21 paper');

      recover();
      api.routes.events = OFFLINE;

      expect(await restored(gateway)).not.toContain('2026-12-21 paper');

      await showReminder({ gateway, now: () => T17 });

      expect(shown()).toEqual([]);
    },
  );

  it('refusing the cache read the comparison needs: the cancellation is not forgotten by the next restore or alarm', async () => {
    const shown = notifications();
    const api = server();
    const gateway = api.gateway(() => T17);

    await settle(null);
    api.serve({ events: [paper('2026-12-21'), yellow('2026-12-29')], editions: AT_10 });
    await gateway.listCollectionEvents(SPAN);

    const recover = refuseReads('schedule-cache', (n) => n === 1);

    api.serve({ events: [yellow('2026-12-29')], editions: AT_17 });

    expect(datesOf(await gateway.listCollectionEvents(SPAN))).not.toContain('2026-12-21 paper');

    recover();
    api.routes.events = OFFLINE;

    expect(await restored(gateway)).not.toContain('2026-12-21 paper');

    await showReminder({ gateway, now: () => T17 });

    expect(shown()).toEqual([]);
  });

  it('refusing the replacement write, then a restart before any other write: the cancellation still holds', async () => {
    const shown = notifications();
    const api = server();
    const gateway = api.gateway(() => T17);

    await settle(null);
    api.serve({ events: [paper('2026-12-21'), yellow('2026-12-29')], editions: AT_10 });
    await gateway.listCollectionEvents(SPAN);

    const recover = refuseWrites('schedule-cache', (n) => n === 1);

    api.serve({ events: [yellow('2026-12-29')], editions: AT_17 });

    expect(datesOf(await gateway.listCollectionEvents(SPAN))).not.toContain('2026-12-21 paper');

    recover();
    api.routes.events = OFFLINE;

    const rebuilt = rebuild(api, () => T17);

    // Nothing restorable (the decision storage refused is gone with the worker) is as safe as the decision itself.
    expect((await restored(rebuilt)) ?? []).not.toContain('2026-12-21 paper');

    await showReminder({ gateway: rebuilt, now: () => T17 });

    expect(shown()).toEqual([]);
  });

  it('control: a successful intervening write carries the refused decision to disk before the restart', async () => {
    const shown = notifications();
    const api = server();
    const gateway = api.gateway(() => T17);

    await settle(null);
    api.serve({ events: [paper('2026-12-21'), yellow('2026-12-29')], editions: AT_10 });
    await gateway.listCollectionEvents(SPAN);

    const recover = refuseWrites('schedule-cache', (n) => n === 1);

    api.serve({ events: [yellow('2026-12-29')], editions: AT_17 });
    await gateway.listCollectionEvents(SPAN);
    recover();
    // Any later write storage accepts, here the same answer again.
    await gateway.listCollectionEvents(SPAN);

    api.routes.events = OFFLINE;

    const rebuilt = rebuild(api, () => T17);

    expect(await restored(rebuilt)).not.toContain('2026-12-21 paper');

    await showReminder({ gateway: rebuilt, now: () => T17 });

    expect(shown()).toEqual([]);
  });
});

describe('finding C: a withdrawn area never produces a calculated instruction', () => {
  it('cold: the area list reports the area without a calendar and clearing the selection is refused', async () => {
    const shown = notifications();
    const api = server();
    const gateway = api.gateway(() => T17);

    await settle(TUESDAY);
    api.routes.unavailable.add(AREA);

    const recover = refuseWrites('settings');

    await showReminder({ gateway, now: () => T17 });

    expect(shown()).toEqual([]);

    // The next alarm of the same worker and of a rebuilt one, with the calendar service now unreachable.
    api.routes.events = OFFLINE;
    await showReminder({ gateway, now: () => T17 });
    await showReminder({ gateway: rebuild(api, () => T17), now: () => T17 });

    expect(shown()).toEqual([]);
    expect(await lastReminder()).toBeUndefined();

    recover();
  });

  it('warm: withdrawn by the popup while the run waits for the household rules, the selection clear refused', async () => {
    const shown = notifications();
    const api = server();
    const gateway = api.gateway(() => T17);
    const asked = deferred();
    const release = deferred();

    await settle(TUESDAY);
    api.serve({ events: [paper('2026-12-21')], editions: AT_10 });
    await gateway.listCollectionEvents(SPAN);

    api.routes.rules = async () => {
      asked.resolve();
      await release.promise;

      return json(RULES);
    };

    const run = showReminder({ gateway, now: () => T17 });

    await asked.promise;

    const recover = refuseWrites('settings');

    // What the popup sends when a successful area list says the area publishes nothing any more.
    await gateway.handle({ kind: 'invalidate_cached_schedule', ...SELECTION });
    await gateway.handle({ kind: 'invalidate_selection_if_matches', expectedSelection: SELECTION });

    release.resolve();
    await run;
    recover();

    expect(shown()).toEqual([]);
    expect(await lastReminder()).toBeUndefined();
  });

  it('control: a selection made again after the area returns reminds about the calculated bin', async () => {
    const shown = notifications();
    const api = server();
    const gateway = api.gateway(() => T17);

    await settle(TUESDAY);
    api.routes.unavailable.add(AREA);
    await showReminder({ gateway, now: () => T17 });

    // The area publishes again, the person selects it again, and a refresh stores its calendar.
    api.routes.unavailable.delete(AREA);
    await settle(TUESDAY);
    api.serve({ events: [paper('2026-12-21')], editions: AT_17 });
    await gateway.listCollectionEvents(SPAN);
    await showReminder({ gateway, now: () => T17 });

    expect(shown().map((entry) => entry.title)).toEqual(['Morgen: Biotonne und Altpapier']);
  });
});

describe('finding F: one notification names one morning, and never "tomorrow" for the wrong day', () => {
  const rulesInZone = (timeZone: string) => {
    const rules = structuredClone(RULES);

    for (const edition of rules.data.editions) {
      edition.source = { ...edition.source, timeZone };
    }

    return rules;
  };

  it.each([
    ['in another zone than the official calendar', 'America/New_York'],
    ['in the same zone (control)', 'Europe/Berlin'],
  ])(
    'household rules %s: the notification is the official morning of the 29th only',
    async (_case, timeZone) => {
      const shown = notifications();
      const api = server();
      const at = new Date('2026-12-27T23:30:00.000Z');
      const gateway = api.gateway(() => at);

      await settle(MONDAY);
      api.routes.rules = () => json(rulesInZone(timeZone));
      api.serve({
        events: [paper('2026-12-29'), yellow('2026-12-29')],
        editions: [
          { id: 'calendar-2026', retrievedAt: '2026-12-27T20:00:00.000Z' },
          { id: 'calendar-2027', retrievedAt: '2026-12-27T20:00:00.000Z' },
        ],
      });

      await showReminder({ gateway, now: () => at });

      expect(shown()).toEqual([
        {
          id: `${AREA}:2026-12-29`,
          title: 'Morgen: Altpapier und Gelber Sack',
          message: CURBSIDE,
        },
      ]);
    },
  );

  it.each([
    [
      'New Year',
      '2026-12-31T22:59:59.000Z',
      '2026-12-31T23:00:01.000Z',
      '2027-01-01',
      '2027-01-02',
    ],
    [
      'an ordinary midnight',
      '2026-12-20T22:59:59.000Z',
      '2026-12-20T23:00:01.000Z',
      '2026-12-21',
      '2026-12-22',
    ],
    [
      'the last midnight before summer time',
      '2027-03-27T22:59:59.000Z',
      '2027-03-27T23:00:01.000Z',
      '2027-03-28',
      '2027-03-29',
    ],
    [
      'the last midnight of summer time',
      '2026-10-24T21:59:59.000Z',
      '2026-10-24T22:00:01.000Z',
      '2026-10-25',
      '2026-10-26',
    ],
  ])(
    'across %s in Berlin: a decision taken before midnight is not submitted after it',
    async (_case, before, after, stale, next) => {
      const shown = notifications();
      const api = server();
      let clock = new Date(before);
      const now = () => clock;
      const gateway = api.gateway(now);
      const editions = [
        { id: 'calendar-2026', retrievedAt: before },
        { id: 'calendar-2027', retrievedAt: before },
      ];

      await settle(null);
      api.serve({ events: [paper(stale)], editions });

      const held = holdRead('last-reminder');
      const run = showReminder({ gateway, now });

      await held.arrived;
      clock = new Date(after);
      held.release();
      await run;

      // At `after` the collection on `stale` is today's, and nothing is due on `next`.
      expect(shown()).toEqual([]);
      expect(await lastReminder()).toBeUndefined();

      // With a collection on `next`, the run re-decided at `after` announces that one, keyed by its own date. A new
      // profile, so nothing the first run stored stands in for the answer served now.
      vi.restoreAllMocks();
      fakeBrowser.reset();
      await settle(null);

      const shownAgain = notifications();

      api.serve({ events: [paper(stale), paper(next)], editions });
      clock = new Date(before);

      const heldAgain = holdRead('last-reminder');
      const rerun = showReminder({ gateway: rebuild(api, now), now });

      await heldAgain.arrived;
      clock = new Date(after);
      heldAgain.release();
      await rerun;

      expect(shownAgain()).toEqual([
        { id: `${AREA}:${next}`, title: 'Morgen: Altpapier', message: CURBSIDE },
      ]);
    },
  );
});

describe('finding G: switching areas does not let a restart announce a recorded morning again', () => {
  const both: Answer = { events: [], editions: AT_10 };

  const serveBothAreas = (api: ReturnType<typeof server>) => {
    api.routes.events = (query, area) =>
      json(
        body(area, query.get('from') ?? '', query.get('to') ?? '', {
          ...both,
          events: [paper('2026-12-21', area), paper('2026-12-22', area)],
        }),
      );
  };

  it('A, B, A in one worker, then a restart at A: two acceptances, and both areas still remind the next day', async () => {
    const shown = notifications();
    const api = server();
    let clock = T17;
    const now = () => clock;
    let gateway = api.gateway(now);

    serveBothAreas(api);

    await settle(null, AREA);
    await showReminder({ gateway, now });
    await settle(null, OTHER_AREA);
    await showReminder({ gateway, now });
    await settle(null, AREA);
    await showReminder({ gateway, now });

    gateway = rebuild(api, now);
    await showReminder({ gateway, now });

    expect(shown().map((entry) => entry.id)).toEqual([
      `${AREA}:2026-12-21`,
      `${OTHER_AREA}:2026-12-21`,
    ]);

    clock = new Date('2026-12-21T17:00:00.000Z');
    await showReminder({ gateway, now });
    await settle(null, OTHER_AREA);
    await showReminder({ gateway, now });

    expect(shown().map((entry) => entry.id)).toEqual([
      `${AREA}:2026-12-21`,
      `${OTHER_AREA}:2026-12-21`,
      `${AREA}:2026-12-22`,
      `${OTHER_AREA}:2026-12-22`,
    ]);
  });

  it('A, then a restart, then B and A in the rebuilt worker: A is not announced again', async () => {
    const shown = notifications();
    const api = server();
    const now = () => T17;
    let gateway = api.gateway(now);

    serveBothAreas(api);

    await settle(null, AREA);
    await showReminder({ gateway, now });

    gateway = rebuild(api, now);
    await showReminder({ gateway, now });
    await settle(null, OTHER_AREA);
    await showReminder({ gateway, now });
    await settle(null, AREA);
    await showReminder({ gateway, now });

    expect(shown().map((entry) => entry.id)).toEqual([
      `${AREA}:2026-12-21`,
      `${OTHER_AREA}:2026-12-21`,
    ]);
  });
});

describe('matrix: every arrival order of the three answers of one API process', () => {
  /*
   * Expected outcome, from the answers alone: STRONGER read both calendars after BEFORE and AFTER, so whatever order the
   * three arrive in, the 21st is unreadable, the 22nd has no paper, and the yellow bag on the 29th and the paper on
   * 7 January are presented — by the popup restore on the 21st, and to the alarm of the 21st (silent: nothing on the 22nd).
   */
  const permutations = <Item>(items: readonly Item[]): Item[][] =>
    items.length <= 1
      ? [[...items]]
      : items.flatMap((item, index) =>
          permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [
            item,
            ...rest,
          ]),
        );
  const named = { BEFORE, AFTER, STRONGER } as const;

  it.each(
    permutations(Object.keys(named) as (keyof typeof named)[]).map((order) => [
      order.join(' → '),
      order,
    ]),
  )('%s', async (_name, order) => {
    const shown = notifications();
    const api = server();
    let clock = new Date('2026-12-21T00:00:01.000Z');
    const now = () => clock;
    const gateway = api.gateway(now);

    await settle(null);

    for (const name of order) {
      const answer = named[name];

      api.routes.events = () => json(answer);
      await gateway.listCollectionEvents({
        ...SELECTION,
        from: answer.meta.range.from,
        to: answer.meta.range.to,
      });
    }

    api.routes.events = OFFLINE;
    clock = new Date('2026-12-21T17:00:00.000Z');

    for (const presented of [await restored(gateway), await restored(rebuild(api, now))]) {
      expect(presented).toEqual(
        expect.arrayContaining(['2026-12-29 yellow_bag', '2027-01-07 paper']),
      );
      expect(presented).not.toContain('2026-12-21 paper');
      expect(presented).not.toContain('2026-12-22 paper');
    }

    await showReminder({ gateway: rebuild(api, now), now });

    expect(shown()).toEqual([]);
  });
});

describe('withdrawal: switching areas both ways, an unreadable marker store, and restoration', () => {
  it('a withdrawal of one area does not silence the other, and switching back stays withheld until a fresh answer', async () => {
    const shown = notifications();
    const api = server();
    const gateway = api.gateway(() => T17);

    api.routes.events = (query, area) =>
      json(
        body(area, query.get('from') ?? '', query.get('to') ?? '', {
          events: [paper('2026-12-21', area)],
          editions: AT_10,
        }),
      );
    await settle(null, AREA);
    await gateway.listCollectionEvents(SPAN);
    // Withdrawn while another area is selected (the popup learned it from a successful area list).
    await settle(null, OTHER_AREA);
    await gateway.invalidateCachedSchedule(SELECTION);
    await showReminder({ gateway, now: () => T17 });

    expect(shown().map((entry) => entry.id)).toEqual([`${OTHER_AREA}:2026-12-21`]);

    // Back to the withdrawn area with the calendar service unreachable: nothing restorable, nothing announced.
    api.routes.events = OFFLINE;
    await settle(null, AREA);
    await showReminder({ gateway, now: () => T17 });

    expect(await restored(gateway)).toBeNull();
    expect(shown()).toHaveLength(1);

    // Reachable again: a fresh answer stored durably lifts the withdrawal, and the area reminds.
    api.serve({ events: [paper('2026-12-21')], editions: AT_17 });
    await showReminder({ gateway, now: () => T17 });

    expect(shown().map((entry) => entry.id)).toEqual([
      `${OTHER_AREA}:2026-12-21`,
      `${AREA}:2026-12-21`,
    ]);
  });

  it('gives no instruction, calculated bins included, while the marker store cannot be read; resumes once it can', async () => {
    const shown = notifications();
    const api = server();
    const gateway = api.gateway(() => T17);

    await settle(TUESDAY);
    api.routes.events = OFFLINE;

    const recover = refuseReads('schedule-tombstones', () => true);

    await showReminder({ gateway, now: () => T17 });

    expect(shown()).toEqual([]);

    recover();
    await showReminder({ gateway, now: () => T17 });

    expect(shown().map((entry) => entry.title)).toEqual(['Morgen: Biotonne']);
  });

  it('a pending answer lost with the worker leaves the older entry on disk withheld, not presented', async () => {
    const shown = notifications();
    const api = server();
    const gateway = api.gateway(() => T17);

    await settle(null);
    api.serve({ events: [paper('2026-12-21'), yellow('2026-12-29')], editions: AT_10 });
    await gateway.listCollectionEvents(SPAN);

    // The cancellation arrives while the cache cannot be read: it is pending, and the worker stops before any read.
    const recover = refuseReads('schedule-cache', () => true);

    api.serve({ events: [yellow('2026-12-29')], editions: AT_17 });
    await gateway.listCollectionEvents(SPAN);
    recover();
    api.routes.events = OFFLINE;

    const rebuilt = rebuild(api, () => T17);

    expect((await restored(rebuilt)) ?? []).not.toContain('2026-12-21 paper');

    await showReminder({ gateway: rebuilt, now: () => T17 });

    expect(shown()).toEqual([]);
  });
});

describe('finding B case 3: a refused replacement write is reported, not delivered', () => {
  it('the caller is told storage refused; the same worker still restores the decision, never the loser', async () => {
    // Expected (ADR 0008 I7): the write of the cancellation is refused, so its caller gets a failure naming the
    // requested range, not the answer as if it had been kept. In this worker the decision stands in memory.
    const api = server();
    const gateway = api.gateway(() => T17);

    await settle(null);
    api.serve({ events: [paper('2026-12-21'), yellow('2026-12-29')], editions: AT_10 });
    await gateway.listCollectionEvents(SPAN);

    const recover = refuseWrites('schedule-cache', (n) => n === 1);

    api.serve({ events: [yellow('2026-12-29')], editions: AT_17 });

    const reply = await gateway.listCollectionEvents(SPAN);

    recover();

    expect(reply).toMatchObject({
      ok: false,
      failure: {
        kind: 'withheld',
        periods: [{ from: SPAN.from, to: SPAN.to, state: 'unavailable' }],
      },
    });
    api.routes.events = OFFLINE;
    expect(await restored(gateway)).toEqual(['2026-12-29 yellow_bag']);
  });
});
