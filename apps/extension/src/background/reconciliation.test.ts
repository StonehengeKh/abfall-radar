import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing';
import { useSchedule } from '@/src/hooks/use-schedule';
import { createMessagingClient } from '@/src/messaging/client';
import type { ScheduleView } from '@/src/schedule/view-state';
import { resetWorkerMemory } from '@/src/storage/worker-memory';
import {
  annual,
  cut,
  hour,
  ordinary,
  valid0,
  valid7,
  valid21,
} from '@/src/test/closure-v4-answers';
import {
  type ApiBody,
  AREA,
  body,
  datesOf,
  deliver,
  eveningOf,
  idle,
  json,
  notifications,
  OFFLINE,
  OTHER_AREA,
  PROVIDER,
  paper,
  rebuild,
  restoredEvents,
  SELECTION,
  server,
  settle,
  storageControl,
  TUESDAY,
  type WorkerGateway,
  type World,
  yellow,
} from '@/src/test/worker-world';
import { showReminder } from './reminder';

/**
 * Revision 5 of Phase 3: the four findings of the independent closure review of revision 4, each through the real API
 * client, gateway, persisted cache, settings repository and reminder, and — for the popup — the real `useSchedule`
 * hook over the real message path. Only the network and `notifications.create` are replaced; every interleaving is a
 * promise the test releases.
 *
 * The answers are the reviewer's own (`closure-v4-answers`), and every expected outcome was written down before either
 * tree ran (`prefix/EXPECTED.md` of the revision 5 evidence). What is asserted is what a resident would see: what the
 * popup paints, what a rebuilt worker restores from disk, and which notifications reach the browser.
 */

afterEach(() => {
  vi.restoreAllMocks();
  fakeBrowser.reset();
  resetWorkerMemory();
});

/** Every order of a list. */
const orders = <Item>(items: readonly Item[]): Item[][] =>
  items.length === 0
    ? [[]]
    : items.flatMap((item, index) =>
        orders([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [
          item,
          ...rest,
        ]),
      );

const titled = (shown: readonly { id: string; title: string }[]) =>
  shown.map((notification) => `${notification.id} ${notification.title}`);

const paperOn = (date: string) => `${date} paper`;

/** What a caller of the gateway was handed, as `date type`; nothing for a failure or a missing result. */
const handed = (result: Parameters<typeof datesOf>[0] | undefined) =>
  result === undefined ? [] : datesOf(result);

/** Runs the evening alarm of each date in turn, on the given clock. */
const alarms = async (
  gateway: WorkerGateway,
  setClock: (at: Date) => void,
  now: () => Date,
  dates: readonly string[],
) => {
  for (const date of dates) {
    setClock(eveningOf(date));
    await showReminder({ gateway, now });
  }
};

/**
 * What the worker restores for one day — exactly what the reminder asks about that morning — as `date type`, or `null`
 * when the day is not presentable. The window restore stops at the first day it cannot present (the approved single
 * displayed interval), so a day beyond a disputed one is reached this way, as the reminder reaches it.
 */
const onDay = async (gateway: WorkerGateway, date: string) => {
  const result = await gateway.restoreCachedSchedule(SELECTION, undefined, {
    daysAhead: 0,
    at: new Date(`${date}T10:00:00.000Z`),
  });

  return result === null
    ? null
    : result.schedule.events.map((event) => `${event.date} ${event.wasteType}`);
};

const presentedBy = (view: ScheduleView): string[] =>
  view.kind === 'live' || view.kind === 'cached'
    ? view.events.map((event) => `${event.date} ${event.type}`)
    : [];

const settled = (view: ScheduleView): boolean =>
  view.kind !== 'loading' && !(view.kind === 'cached' && view.reason === 'refreshing');

/** The popup, opened against the worker: what it paints once it has settled. */
const popup = async (gateway: WorkerGateway, now: () => Date) => {
  const opened = renderHook(() =>
    useSchedule({
      selection: SELECTION,
      providerVerification: {
        kind: 'offered',
        provider: { id: PROVIDER, name: 'Kommunaler Servicebetrieb', sourceKind: 'official_ics' },
      },
      onAreaUnavailable: () => {},
      client: createMessagingClient((message) => gateway.handle(message)),
      now,
    }),
  );

  await waitFor(() => expect(settled(opened.result.current.view)).toBe(true));

  const painted = presentedBy(opened.result.current.view);

  opened.unmount();

  return painted;
};

describe('finding 1: a protected cancellation is lifted only by evidence that covers what it protects', () => {
  const T22 = new Date('2026-12-22T10:00:00.000Z');

  /**
   * The review's history: paper on the 23rd stored at 14:00, its cancellation (21:00) decided while storage refused the
   * schedule cache but accepted the protection marker, and the worker rebuilt with storage intact.
   */
  const protectedHistory = async () => {
    const shown = notifications();
    const api = server();
    const control = storageControl();
    let clock = T22;
    const now = () => clock;
    const setClock = (at: Date) => {
      clock = at;
    };

    await settle(null);
    await deliver(api, api.gateway(now), ordinary.all(2));

    control.refuse('schedule-cache');

    const first = api.gateway(now);
    const cancelled = await deliver(api, first, ordinary.all(3));

    expect(datesOf(cancelled)).not.toContain(paperOn('2026-12-23'));

    control.allow('schedule-cache');

    const gateway = rebuild(api, now);

    // Offline, the rebuilt worker presents the refused cancellation its guard holds, never what the record still holds.
    // Changed expectation (revision 6): revision 5 withheld everything here.
    const restored = await restoredEvents(gateway);

    expect(restored).not.toBeNull();
    expect(restored).not.toContain(paperOn('2026-12-23'));
    await alarms(gateway, setClock, now, ['2026-12-22']);
    expect(shown()).toEqual([]);
    setClock(T22);

    return { api, control, gateway, now, setClock, shown };
  };

  it('the exact review case: a 29 December answer neither presents nor announces the cancelled 23rd, and the 29th stays useful', async () => {
    const { api, gateway, now, setClock, shown } = await protectedHistory();

    await deliver(api, gateway, ordinary.other(3));

    const painted = await popup(gateway, now);

    expect(painted).not.toContain(paperOn('2026-12-23'));
    expect(painted).toContain('2026-12-29 yellow_bag');
    expect(await restoredEvents(gateway)).not.toContain(paperOn('2026-12-23'));

    await alarms(gateway, setClock, now, ['2026-12-22']);
    expect(shown()).toEqual([]);

    // And from a worker rebuilt again over the same storage.
    const again = rebuild(api, now);

    setClock(T22);
    expect(await restoredEvents(again)).not.toContain(paperOn('2026-12-23'));
    await alarms(again, setClock, now, ['2026-12-22']);
    expect(shown()).toEqual([]);

    // Eventual recovery: the cancellation itself, then the reinstatement, then the independent 29th.
    setClock(T22);
    await deliver(api, again, ordinary.all(3));
    expect(await restoredEvents(again)).toEqual(
      expect.arrayContaining(['2026-12-29 yellow_bag', paperOn('2027-01-07')]),
    );
    await alarms(again, setClock, now, ['2026-12-22']);
    expect(shown()).toEqual([]);

    setClock(T22);
    await deliver(api, again, ordinary.all(4));
    await alarms(again, setClock, now, ['2026-12-22', '2026-12-28']);
    expect(titled(shown())).toEqual([
      `${AREA}:2026-12-23 Morgen: Altpapier`,
      `${AREA}:2026-12-29 Morgen: Gelber Sack`,
    ]);
  });

  it.each([
    ['a partially overlapping answer of the newer retrieval (23–29 December)', 'overlap'],
    ['an unrelated answer carrying the older retrieval (29 December, 14:00)', 'older'],
    ['a successful answer for another area', 'other area'],
    ['a disjoint answer whose marker clean-up is refused, then a restart', 'marker refused'],
  ] as const)('%s: the 23rd stays unannounced, before and after a restart', async (_case, kind) => {
    const { api, control, gateway, now, setClock, shown } = await protectedHistory();

    if (kind === 'overlap') {
      await deliver(api, gateway, ordinary.range(3, '2026-12-23', '2026-12-29'));
    } else if (kind === 'older') {
      await deliver(api, gateway, ordinary.other(2));
    } else if (kind === 'other area') {
      await deliver(api, gateway, ordinary.all(4, OTHER_AREA));
    } else {
      control.refuse('schedule-tombstones');
      await deliver(api, gateway, ordinary.other(3));
      control.allow('schedule-tombstones');
    }

    for (const worker of [gateway, rebuild(api, now)]) {
      setClock(T22);

      const presented = await restoredEvents(worker);

      expect(presented ?? []).not.toContain(paperOn('2026-12-23'));

      if (kind === 'overlap' || kind === 'marker refused') {
        expect(presented).toContain('2026-12-29 yellow_bag');
      }

      await alarms(worker, setClock, now, ['2026-12-22']);
    }

    expect(shown()).toEqual([]);
  });
});

describe('finding 2: two requests after one withdrawal start one history, and the later one is compared against it', () => {
  const T20 = new Date('2026-12-20T16:00:00.000Z');
  const NARROW = { from: '2026-12-20', to: '2026-12-22' } as const;
  const N = () => valid7();
  const X = () => cut(valid0(), NARROW.from, NARROW.to);
  /**
   * The full 10:00 paper, asked for a range of its own: a request for N's range would join N's flight (the gateway
   * coalesces identical questions), and the third contender would never be answered.
   */
  const W = () => cut(valid0(), '2026-12-20', '2027-01-30');

  /**
   * The review's barriers: the area is withdrawn, the first recovery's schedule-cache write is held, every other
   * contender runs as far as it can, then the write is released and every request awaited.
   */
  const race = async (
    contenders: readonly ApiBody[],
    options: {
      /** Started while the first write is held and left running; awaited once the write is released. */
      readonly during?: (gateway: WorkerGateway) => Promise<void>;
      readonly refuseFirst?: boolean;
    } = {},
  ) => {
    const shown = notifications();
    const api = server();
    const control = storageControl();
    let clock = T20;
    const now = () => clock;
    const setClock = (at: Date) => {
      clock = at;
    };
    const gateway = api.gateway(now);

    await settle(TUESDAY);
    await gateway.invalidateCachedSchedule(SELECTION);

    const [first, ...rest] = contenders;

    if (first === undefined) {
      throw new Error('a race needs a contender');
    }

    api.routes.events = (query) =>
      json(
        contenders.find(
          (answer) =>
            answer.meta.range.from === query.get('from') &&
            answer.meta.range.to === query.get('to'),
        ) ?? first,
      );

    const ask = (answer: ApiBody) =>
      gateway.listCollectionEvents({
        ...SELECTION,
        from: answer.meta.range.from,
        to: answer.meta.range.to,
      });

    let results: Awaited<ReturnType<typeof ask>>[];

    if (options.refuseFirst === true) {
      control.refuse('schedule-cache');

      const refused = await ask(first);

      control.allow('schedule-cache');
      results = [refused];

      for (const answer of rest) {
        results.push(await ask(answer));
      }
    } else {
      const held = control.hold('schedule-cache');
      const leading = ask(first);

      await held.arrived;

      const following = rest.map((answer) => ask(answer));

      await idle();

      const during = options.during?.(gateway);

      await idle();
      held.release();
      await during;
      results = await Promise.all([leading, ...following]);
    }

    api.routes.events = OFFLINE;

    // Every contender was asked and answered with its own body: none joined another's flight.
    const asked = api.requests.filter((path) => path.includes('/collection-events'));

    for (const answer of contenders) {
      expect(
        asked.filter((path) =>
          path.includes(`from=${answer.meta.range.from}&to=${answer.meta.range.to}`),
        ),
      ).toHaveLength(1);
    }

    return { api, gateway, now, results, setClock, shown };
  };

  const expectNoPaperOn21 = async (world: {
    readonly api: World;
    readonly gateway: WorkerGateway;
    readonly now: () => Date;
  }) => {
    for (const worker of [world.gateway, rebuild(world.api, world.now)]) {
      const presented = await restoredEvents(worker);

      expect(presented).toEqual(
        expect.arrayContaining(['2026-12-29 yellow_bag', paperOn('2027-01-07')]),
      );
      expect(presented).not.toContain(paperOn('2026-12-21'));
    }
  };

  it.each([
    ['the 17:00 negative held first, the 10:00 paper second', [N(), X()]],
    ['the 10:00 paper held first, the 17:00 negative second', [X(), N()]],
  ] as const)(
    '%s: no paper on the 21st is stored, restored or announced; the calculated Bio stays',
    async (_order, contenders) => {
      const world = await race(contenders);

      // The newer answer's caller, and every caller decided after it, is never handed the older paper. Decided first,
      // the older paper is the only history there is at that moment, so its own caller may receive it.
      const decidedAfterNewer =
        contenders[0]?.meta.range.to === NARROW.to ? [world.results[1]] : world.results;

      for (const result of decidedAfterNewer) {
        expect(handed(result)).not.toContain(paperOn('2026-12-21'));
      }

      await expectNoPaperOn21(world);
      await alarms(world.gateway, world.setClock, world.now, ['2026-12-20']);
      expect(titled(world.shown())).toEqual([`${AREA}:2026-12-21 Morgen: Biotonne`]);
    },
  );

  it.each([
    ['the 17:00 negative', 0],
    ['the narrow 10:00 paper', 1],
    ['the full 10:00 paper', 2],
  ])(
    'three contenders, %s held first: no paper on the 21st in any outcome',
    async (_case, lead) => {
      const all = [N(), X(), W()];
      const contenders = [all[lead], ...all.filter((_answer, index) => index !== lead)].flatMap(
        (answer) => (answer === undefined ? [] : [answer]),
      );
      const world = await race(contenders);

      await expectNoPaperOn21(world);
      await alarms(world.gateway, world.setClock, world.now, ['2026-12-20']);
      expect(titled(world.shown())).toEqual([`${AREA}:2026-12-21 Morgen: Biotonne`]);
    },
  );

  it('a second withdrawal during the first recovery discards it: nothing is presented or announced', async () => {
    const world = await race([N(), X()], {
      during: (gateway) => gateway.invalidateCachedSchedule(SELECTION),
    });

    for (const result of world.results) {
      expect(handed(result)).not.toContain(paperOn('2026-12-21'));
    }

    expect(await restoredEvents(world.gateway)).toBeNull();
    expect(await restoredEvents(rebuild(world.api, world.now))).toBeNull();
    await alarms(world.gateway, world.setClock, world.now, ['2026-12-20']);
    expect(world.shown()).toEqual([]);
  });

  it('the first recovery refused by storage: the later, older contender never becomes the history', async () => {
    const world = await race([N(), X()], { refuseFirst: true });

    expect(handed(world.results[1])).not.toContain(paperOn('2026-12-21'));
    expect(await restoredEvents(world.gateway)).not.toContain(paperOn('2026-12-21'));
    expect((await restoredEvents(rebuild(world.api, world.now))) ?? []).not.toContain(
      paperOn('2026-12-21'),
    );
    await alarms(world.gateway, world.setClock, world.now, ['2026-12-20']);
    expect(titled(world.shown()).filter((line) => line.includes('Altpapier'))).toEqual([]);
  });

  it('another area withdrawn and recovered in between (A → B → A): each area keeps its own answer', async () => {
    const world = await race([N(), X()], {
      during: (gateway) =>
        gateway.invalidateCachedSchedule({ providerId: PROVIDER, serviceAreaId: OTHER_AREA }),
    });

    await expectNoPaperOn21(world);
    await deliver(world.api, world.gateway, ordinary.all(4, OTHER_AREA));
    expect(await restoredEvents(world.gateway, OTHER_AREA)).toContain(paperOn('2026-12-23'));
    await expectNoPaperOn21(world);
  });
});

describe('finding 2 (revision 5): incomparable contenders after one withdrawal', () => {
  const T20 = new Date('2026-12-20T16:00:00.000Z');
  /** Read at 12:00 for 2026 and 10:00 for 2027, with the paper; and the reverse, without it, for a range of its own. */
  const P = () => valid0(hour(12), hour(10));
  const Q = () => cut(valid7(hour(10), hour(12)), '2026-12-20', '2027-01-30');

  it.each([
    ['P first', [P, Q]],
    ['Q first', [Q, P]],
  ] as const)(
    '%s: the 21st is disputed in every outcome; 29 December and 7 January stay',
    async (_order, makers) => {
      const shown = notifications();
      const api = server();
      let clock = T20;
      const now = () => clock;
      const gateway = api.gateway(now);

      await settle(TUESDAY);
      await gateway.invalidateCachedSchedule(SELECTION);

      const [first, second] = makers.map((make) => make());

      if (first === undefined || second === undefined) {
        throw new Error('two contenders');
      }

      await deliver(api, gateway, first);

      const later = await deliver(api, gateway, second);

      expect(handed(later)).not.toContain(paperOn('2026-12-21'));

      for (const worker of [gateway, rebuild(api, now)]) {
        expect(await onDay(worker, '2026-12-21')).toBeNull();
        expect(await onDay(worker, '2026-12-29')).toEqual(['2026-12-29 yellow_bag']);
        expect(await onDay(worker, '2027-01-07')).toEqual([paperOn('2027-01-07')]);
      }

      await alarms(
        gateway,
        (value) => {
          clock = value;
        },
        now,
        ['2026-12-20'],
      );
      expect(titled(shown())).toEqual([`${AREA}:2026-12-21 Morgen: Biotonne`]);
    },
  );
});

describe('finding 3: agreement between incomparable answers manufactures no authority', () => {
  const T20 = new Date('2026-12-20T16:00:00.000Z');
  const P = () => valid0(hour(12), hour(10));
  const Q = () => valid0(hour(10), hour(12));
  const N = () => valid7(hour(11), hour(11));
  const named = { P, Q, N } as const;

  it.each(orders(['P', 'Q', 'N'] as const).map((order) => [order.join(', '), order] as const))(
    '%s: the 21st is never presented or announced; the 29th and 7 January stay; a genuinely newer answer decides',
    async (_order, order) => {
      const shown = notifications();
      const api = server();
      let clock = T20;
      const now = () => clock;
      const setClock = (at: Date) => {
        clock = at;
      };
      const gateway = api.gateway(now);

      await settle(null);

      for (const name of order) {
        await deliver(api, gateway, named[name]());
      }

      // A repetition of the first changes nothing.
      const [repeated] = order;

      if (repeated !== undefined) {
        await deliver(api, gateway, named[repeated]());
      }

      const rebuilt = rebuild(api, now);

      expect((await restoredEvents(rebuilt)) ?? []).not.toContain(paperOn('2026-12-21'));
      expect(await onDay(rebuilt, '2026-12-21')).toBeNull();
      expect(await onDay(rebuilt, '2026-12-29')).toEqual(['2026-12-29 yellow_bag']);
      expect(await onDay(rebuilt, '2027-01-07')).toEqual([paperOn('2027-01-07')]);

      await alarms(rebuilt, setClock, now, ['2026-12-20']);
      expect(shown()).toEqual([]);

      // Read at 17:00 for both calendars: newer than every answer above, and without the paper.
      setClock(T20);
      await deliver(api, rebuilt, valid7());
      await alarms(rebuilt, setClock, now, ['2026-12-20']);
      expect(shown()).toEqual([]);

      // Read again the next morning, the paper stated once more: announced.
      setClock(T20);
      await deliver(api, rebuilt, valid21());
      await alarms(rebuilt, setClock, now, ['2026-12-20']);
      expect(titled(shown())).toEqual([`${AREA}:2026-12-21 Morgen: Altpapier`]);
    },
  );

  it('four answers where one dominates the three others: its paper is presented in all 24 orders', async () => {
    const S = () => valid0(hour(12), hour(12));
    const four = { ...named, S } as const;

    for (const order of orders(['P', 'Q', 'N', 'S'] as const)) {
      fakeBrowser.reset();
      resetWorkerMemory();

      const api = server();
      const gateway = api.gateway(() => T20);

      await settle(null);

      for (const name of order) {
        await deliver(api, gateway, four[name]());
      }

      expect(await restoredEvents(rebuild(api, () => T20)), order.join(', ')).toContain(
        paperOn('2026-12-21'),
      );
    }
  });
});

describe('finding 4: a collection moved twice is presented and announced at its latest date only', () => {
  const T20 = new Date('2026-12-20T16:00:00.000Z');
  const T30 = new Date('2026-12-30T10:00:00.000Z');

  const replay = async (bodies: readonly ApiBody[], at: Date) => {
    const shown = notifications();
    const api = server();
    let clock = at;
    const now = () => clock;
    const setClock = (value: Date) => {
      clock = value;
    };
    const gateway = api.gateway(now);

    await settle(null);

    for (const answer of bodies) {
      await deliver(api, gateway, answer);
    }

    return { api, gateway: rebuild(api, now), now, setClock, shown };
  };

  const ORDINARY = { A: ordinary.all(0), B: ordinary.one(1), C: ordinary.one(2) } as const;
  const ANNUAL = { A: annual.all(0), B: annual.one(1), C: annual.one(2) } as const;

  it.each(orders(['A', 'B', 'C'] as const).map((order) => [order.join(' → '), order] as const))(
    'ordinary series %s: only 23 December is presented or announced',
    async (_order, order) => {
      const world = await replay(
        order.map((name) => ORDINARY[name]),
        T20,
      );
      // Offline on the 20th: of the three dates, the latest alone; nothing the newer answers did not cover.
      expect(await restoredEvents(world.gateway)).toEqual([paperOn('2026-12-23')]);

      await alarms(world.gateway, world.setClock, world.now, [
        '2026-12-20',
        '2026-12-21',
        '2026-12-22',
      ]);
      expect(titled(world.shown())).toEqual([`${AREA}:2026-12-23 Morgen: Altpapier`]);
    },
  );

  it.each(orders(['A', 'B', 'C'] as const).map((order) => [order.join(' → '), order] as const))(
    'annual series across the editions %s: only 2 January is announced',
    async (_order, order) => {
      const world = await replay(
        order.map((name) => ANNUAL[name]),
        T30,
      );

      await alarms(world.gateway, world.setClock, world.now, [
        '2026-12-30',
        '2026-12-31',
        '2027-01-01',
      ]);
      expect(titled(world.shown())).toEqual([`${AREA}:2027-01-02 Morgen: Altpapier`]);
    },
  );

  it('after the moves, a covering answer restores the independent collections; cancellation and reinstatement follow', async () => {
    const world = await replay([ORDINARY.A, ORDINARY.B, ORDINARY.C, ORDINARY.C], T20);

    world.setClock(T20);
    await deliver(world.api, world.gateway, ordinary.all(2));
    expect(await restoredEvents(world.gateway)).toEqual([
      paperOn('2026-12-23'),
      '2026-12-29 yellow_bag',
      paperOn('2027-01-07'),
    ]);

    await deliver(world.api, world.gateway, ordinary.all(3));
    await alarms(world.gateway, world.setClock, world.now, ['2026-12-22']);
    expect(world.shown()).toEqual([]);

    // Stored on the 22nd, so the 28 December alarm is inside the seven-day retention.
    world.setClock(new Date('2026-12-22T10:00:00.000Z'));
    await deliver(world.api, world.gateway, ordinary.all(4));
    await alarms(world.gateway, world.setClock, world.now, ['2026-12-22', '2026-12-28']);
    expect(titled(world.shown())).toEqual([
      `${AREA}:2026-12-23 Morgen: Altpapier`,
      `${AREA}:2026-12-29 Morgen: Gelber Sack`,
    ]);
  });

  it('partial availability after the moves: the latest retrievals with January unreadable restore December only', async () => {
    const world = await replay([ORDINARY.A, ORDINARY.B, ORDINARY.C], T20);
    const latest = ordinary.all(2);

    world.setClock(T20);
    await deliver(
      world.api,
      world.gateway,
      body(AREA, '2026-12-20', '2027-01-10', {
        events: [paper('2026-12-23'), yellow('2026-12-29')],
        editions: latest.meta.editions,
        periods: [
          { from: '2026-12-20', to: '2026-12-31', state: 'fresh' },
          { from: '2027-01-01', to: '2027-01-10', state: 'invalid' },
        ],
      }),
    );

    // December as the latest retrievals state it, the independent paper on 7 January not presented: nothing as new
    // speaks for it.
    expect(await restoredEvents(world.gateway)).toEqual([
      paperOn('2026-12-23'),
      '2026-12-29 yellow_bag',
    ]);
    expect(await onDay(world.gateway, '2027-01-07')).toBeNull();
    await alarms(world.gateway, world.setClock, world.now, ['2026-12-22']);
    expect(titled(world.shown())).toEqual([`${AREA}:2026-12-23 Morgen: Altpapier`]);
  });

  it('wide overlapping answers converge in every order (control)', async () => {
    for (const order of orders([0, 1, 2] as const)) {
      fakeBrowser.reset();
      resetWorkerMemory();

      const world = await replay(
        order.map((revision) => ordinary.all(revision)),
        T20,
      );

      expect(await restoredEvents(world.gateway), order.join(', ')).toEqual([
        paperOn('2026-12-23'),
        '2026-12-29 yellow_bag',
        paperOn('2027-01-07'),
      ]);
    }
  });

  it('movement, withdrawal, then recovery by the narrow latest answer and a late older one: only the 23rd', async () => {
    const shown = notifications();
    const api = server();
    let clock = T20;
    const now = () => clock;
    const gateway = api.gateway(now);

    await settle(null);
    await deliver(api, gateway, ORDINARY.A);
    await deliver(api, gateway, ORDINARY.B);
    await gateway.invalidateCachedSchedule(SELECTION);
    await deliver(api, gateway, ORDINARY.C);
    await deliver(api, gateway, ORDINARY.A);

    const rebuilt = rebuild(api, now);

    await alarms(
      rebuilt,
      (at) => {
        clock = at;
      },
      now,
      ['2026-12-20', '2026-12-21', '2026-12-22'],
    );
    expect(titled(shown())).toEqual([`${AREA}:2026-12-23 Morgen: Altpapier`]);
  });
});
