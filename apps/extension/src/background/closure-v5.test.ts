import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing';
import { useSchedule } from '@/src/hooks/use-schedule';
import { createMessagingClient } from '@/src/messaging/client';
import type { ScheduleView } from '@/src/schedule/view-state';
import { resetWorkerMemory } from '@/src/storage/worker-memory';
import { cut } from '@/src/test/closure-v4-answers';
import { february, februaryWithoutBasis, minus, plus } from '@/src/test/closure-v5-answers';
import { CLOCK, faults, world } from '@/src/test/closure-world';
import {
  type ApiBody,
  body,
  datesOf,
  json,
  OFFLINE,
  PROVIDER,
  paper,
  recordedEvents,
  restoredEvents,
  SELECTION,
  storedRecords,
  type WorkerGateway,
  type World,
} from '@/src/test/worker-world';
import { showReminder } from './reminder';

/**
 * The seven findings of the independent closure review of revision 5, each through the real API client, gateway,
 * persisted store, settings repository and reminder — and, where the review used it, the real `useSchedule` hook over
 * the real message path. Only the network, `notifications.create` and storage faults are replaced.
 *
 * Expected outcomes, written before either implementation ran (the review's "Expected"):
 *
 * | Finding | Sequence (review, "Reproduce") | Expected |
 * | --- | --- | --- |
 * | 1 | X; cache write refused for N; restart; one cache read refused while cut(X, 29 Dec) at (10,10) arrives; restart | no restore, popup or alarm presents paper on 21 Dec; also with a full X |
 * | 2 | X; cache write refused for minus at X's own vector; restart (optionally the 29th alone at that vector) | 21 Dec never presented or announced |
 * | 3 | X; the first read of the marker store refused once while N arrives; worker stops; restart offline | no paper on 21 Dec |
 * | 4 | the API's February correction: 31 Jan answer, 1 Feb answer (calendar-2026 no longer needed) | 2 Feb presented live, in the popup and announced on the evening of 1 Feb, without a manual wider request |
 * | 5 | minus(1,9), plus(i,10−i) for i = 2…9, restart, plus(10,8); also n = 12 | 21 Dec never presented or announced |
 * | 6 | X cut to 21 Dec; the very same paper event on 22 Dec at the same clocks | neither 21 nor 22 Dec announced |
 * | 7 | clock fixed; withdraw; recover with X; withdraw again with one cache read refused; restart offline | no paper on 21 Dec |
 */

afterEach(() => {
  vi.restoreAllMocks();
  fakeBrowser.reset();
  resetWorkerMemory();
});

const titled = (shown: readonly { id: string; title: string }[]) =>
  shown.map((notification) => `${notification.id} ${notification.title}`);

const handed = (result: Parameters<typeof datesOf>[0]) => datesOf(result);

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

const PAPER_21 = 'koblenz-neuendorf:2026-12-21 Morgen: Altpapier';

/** Every date the stored records hold a collection on, read raw. */
const recordedDates = (items: Record<string, unknown>): string[] =>
  Object.values(storedRecords(items)).flatMap((entry) =>
    recordedEvents(entry).map((event) => event.date),
  );

describe('finding 1: a failed comparison may strengthen protection, never relax it', () => {
  it.each([
    ['cut to 29 December, one refused read', (answer: ApiBody) => cut(answer, '2026-12-29'), 1],
    ['the full older answer, one refused read', (answer: ApiBody) => answer, 1],
    ['cut to 29 December, the cache unreadable', (answer: ApiBody) => cut(answer, '2026-12-29'), 2],
    ['the full older answer, the cache unreadable', (answer: ApiBody) => answer, 2],
  ])('no paper on 21 December after the older %s', async (_case, shape, refusals) => {
    const fault = faults();
    const row = await world();

    await row.feed(plus(10, 10));
    fault.refuse('set', 'schedule-cache', 1);

    expect(handed(await row.feed(minus(17, 17)))).toEqual([]);

    row.restart();

    // Changed expectation (revision 6): the refused cancellation is in the guard as stated, so the restarted worker
    // presents it — without the 21st — where revision 5 withheld everything.
    expect(await restoredEvents(row.gateway)).toEqual([
      '2026-12-29 yellow_bag',
      '2027-01-07 paper',
    ]);

    fault.refuse('get', 'schedule-cache', refusals);
    await row.feed(shape(plus(10, 10)));

    // Revision 6 retries a refused read once, so a single refusal is absorbed and a second makes the record unreadable.
    expect(fault.reached).toEqual([
      'set schedule-cache',
      ...Array.from({ length: refusals }, () => 'get schedule-cache'),
    ]);

    row.restart();

    expect((await restoredEvents(row.gateway)) ?? []).not.toContain('2026-12-21 paper');
    // The cancellation itself is known, so the day is presentable as having no paper, not merely withheld.
    expect((await row.day('2026-12-21')) ?? []).not.toContain('2026-12-21 paper');

    await row.alarm('2026-12-20');

    expect(titled(row.shown())).not.toContain(PAPER_21);
  });

  it('positive control: a reading newer on every calendar reinstates the 21st after both refusals', async () => {
    const fault = faults();
    const row = await world();

    await row.feed(plus(10, 10));
    fault.refuse('set', 'schedule-cache', 1);
    await row.feed(minus(17, 17));
    row.restart();
    fault.refuse('get', 'schedule-cache', 2);
    await row.feed(cut(plus(10, 10), '2026-12-29'));
    row.restart();

    expect(handed(await row.feed(plus(31, 31)))).toContain('2026-12-21 paper');

    row.restart();
    await row.alarm('2026-12-20');

    expect(titled(row.shown())).toEqual([PAPER_21]);
  });
});
describe('finding 2: a refused write of a contradiction at an equal retrieval keeps the day unusable', () => {
  it.each([
    ['restored at once', false],
    ['after the 29th alone at that same retrieval', true],
  ])('never presents 21 December after a restart, %s', async (_case, unrelated) => {
    const fault = faults();
    const row = await world();

    await row.feed(plus(10, 10));
    fault.refuse('set', 'schedule-cache', 1);
    await row.feed(minus(10, 10));

    expect(fault.reached).toEqual(['set schedule-cache']);

    row.restart();

    if (unrelated) {
      await row.feed(cut(minus(10, 10), '2026-12-29'));
    }

    expect((await restoredEvents(row.gateway)) ?? []).not.toContain('2026-12-21 paper');
    expect(await row.day('2026-12-21')).toBeNull();

    await row.alarm('2026-12-20');

    expect(titled(row.shown())).not.toContain(PAPER_21);
  });

  it('control: the live worker that kept refusing writes stays silent', async () => {
    const fault = faults();
    const row = await world();

    await row.feed(plus(10, 10));
    fault.refuse('set', 'schedule-cache');
    await row.feed(minus(10, 10));
    await row.alarm('2026-12-20');

    expect(titled(row.shown())).not.toContain(PAPER_21);
  });
});

describe('finding 3: one transient marker-read error does not leave a validated cancellation volatile', () => {
  it.each([
    // Changed expectation (revision 6): a single refused guard read is retried, so the caller is no longer refused.
    ['one refused guard read', 1, ['2026-12-29 yellow_bag', '2027-01-07 paper']],
    ['the guard unreadable', 2, []],
  ])(
    'no paper on 21 December after %s, the worker stopping at once',
    async (_case, refusals, delivered) => {
      const fault = faults();
      const row = await world();

      await row.feed(plus(10, 10));
      fault.refuse('get', 'schedule-tombstones', refusals);

      const fed = await row.feed(minus(17, 17));

      expect(handed(fed)).toEqual(delivered);
      expect(fault.reached).toEqual(
        Array.from({ length: refusals }, () => 'get schedule-tombstones'),
      );

      // Before anything else reads storage: the cancellation is in the record itself.
      expect(recordedDates(await fakeBrowser.storage.local.get(null))).not.toContain('2026-12-21');

      row.restart();
      await row.alarm('2026-12-20');

      expect(titled(row.shown())).not.toContain(PAPER_21);
    },
  );
});
describe('finding 4: an online correction is not missed when the old calendar drops out of the ordinary request', () => {
  const FIRST = '2027-01-31T17:00:00.000Z';
  const SECOND = '2027-02-01T17:00:00.000Z';
  const PAPER_2 = 'koblenz-neuendorf:2027-02-02 Morgen: Altpapier';

  /** The API in one process: every ordinary request is answered with the answer of its own day. */
  const online = (api: World, answer: unknown) => {
    api.routes.events = () => json(answer);
  };

  const deliverExact = async (
    row: Awaited<ReturnType<typeof world>>,
    answer: { meta: { range: { from: string; to: string } } },
  ) => {
    online(row.api, answer);

    try {
      return await row.gateway.listCollectionEvents({ ...SELECTION, ...answer.meta.range });
    } finally {
      row.api.routes.events = OFFLINE;
    }
  };

  it('presents 2 February live, in the popup after a restart, and announces it on the evening of 1 February', async () => {
    const row = await world(FIRST);

    await deliverExact(row, february.first);
    row.setClock(SECOND);

    const second = await deliverExact(row, february.second);

    expect(handed(second)).toEqual(['2027-02-02 paper']);

    row.restart();
    online(row.api, february.second);

    expect(await popup(row.gateway, row.now)).toContain('2027-02-02 paper');

    await showReminder({ gateway: row.gateway, now: row.now });

    expect(titled(row.shown())).toEqual([PAPER_2]);
  });

  it('against a server without meta.basis, misses the move but never announces the old date', async () => {
    // The compatibility limit, unchanged from revision 5: without a per-day basis the two answers cannot be ordered.
    const row = await world(FIRST);

    await deliverExact(row, februaryWithoutBasis.first);
    row.setClock(SECOND);
    await deliverExact(row, februaryWithoutBasis.second);
    row.restart();
    online(row.api, februaryWithoutBasis.second);
    await showReminder({ gateway: row.gateway, now: row.now });

    expect(titled(row.shown())).toEqual([]);
  });
});
describe('finding 5: overflow never forgets the only contradictory witness', () => {
  /** minus(1, n) and plus(i, n + 1 − i) for i = 2…n, the observation clock advancing one second each. */
  const history = (n: number, minusLast: boolean) => {
    const pluses = Array.from({ length: n - 1 }, (_value, index) => plus(index + 2, n - index - 1));

    return minusLast ? [...pluses, minus(1, n)] : [minus(1, n), ...pluses];
  };

  it.each([
    [8, false],
    [9, false],
    [9, true],
    [10, false],
    [12, false],
  ])(
    'n = %i (minus last: %s): plus(n + 1, n − 1) after a restart does not bring back 21 December',
    async (n, minusLast) => {
      const row = await world();
      // Observations in the minute before the alarm instant, so none of them is stamped after a clock that reads it.
      const start = Date.parse(CLOCK) - 60_000;
      let second = 0;

      for (const answer of history(n, minusLast)) {
        row.setClock(new Date(start + second * 1000).toISOString());
        second += 1;
        await row.feed(answer);
      }

      row.restart();
      row.setClock(new Date(start + second * 1000).toISOString());
      await row.feed(plus(n + 1, n - 1));
      row.restart();
      row.setClock(CLOCK);

      expect((await restoredEvents(row.gateway)) ?? []).not.toContain('2026-12-21 paper');
      expect(await row.day('2026-12-21')).toBeNull();

      await row.alarm('2026-12-20');

      expect(titled(row.shown())).not.toContain(PAPER_21);
    },
  );

  it.each([8, 9, 12])('n = %i: a reading newer on every calendar recovers the 21st', async (n) => {
    const row = await world();
    const start = Date.parse(CLOCK) - 60_000;

    for (const [index, answer] of [
      minus(1, n),
      ...Array.from({ length: n - 1 }, (_value, i) => plus(i + 2, n - i - 1)),
    ].entries()) {
      row.setClock(new Date(start + index * 1000).toISOString());
      await row.feed(answer);
    }

    row.setClock(new Date(start + n * 1000).toISOString());
    await row.feed(plus(n + 2, n + 2));
    row.restart();
    row.setClock(CLOCK);
    await row.alarm('2026-12-20');

    expect(titled(row.shown())).toEqual([PAPER_21]);
  });
});
describe('finding 6: one occurrence identity cannot authorize two mornings', () => {
  it.each([
    ['21st first', false],
    ['22nd first', true],
  ])('neither 21 nor 22 December is announced (%s)', async (_case, reversed) => {
    const row = await world();
    const x = plus(10, 10);
    const on21 = cut(x, '2026-12-21');
    const event = paper('2026-12-21');
    const on22 = body(on21.meta.serviceArea.id, '2026-12-22', '2026-12-22', {
      events: [{ ...event, date: '2026-12-22' }],
      editions: on21.meta.editions,
    });

    for (const answer of reversed ? [on22, on21] : [on21, on22]) {
      await row.feed(answer);
    }

    row.restart();
    await row.alarm('2026-12-20');
    await row.alarm('2026-12-21');

    expect(titled(row.shown())).toEqual([]);
  });
});

describe('finding 7: a second withdrawal is never mistaken for an already recovered one', () => {
  it.each([
    ['at the same instant', 0],
    ['one millisecond later', 1],
  ])(
    'no paper on 21 December after a second withdrawal %s with the cache unreadable',
    async (_case, later) => {
      const fault = faults();
      // The whole sequence in the minute before the alarm instant, so no stamp lies after a clock that reads it; the
      // recovery and the second withdrawal share one instant, or are one millisecond apart.
      const instant = Date.parse(CLOCK) - 60_000;
      const row = await world(new Date(instant).toISOString());

      await row.gateway.invalidateCachedSchedule(SELECTION);
      await row.feed(plus(10, 10));

      row.setClock(new Date(instant + later).toISOString());
      fault.refuse('get', 'schedule-cache', 2);
      await row.gateway.invalidateCachedSchedule(SELECTION);

      // Changed expectation (revision 6): a withdrawal is written blind and reads nothing, so the refusal is not reached.
      expect(fault.reached).toEqual([]);

      fault.allow('get', 'schedule-cache');
      row.restart();

      expect(await restoredEvents(row.gateway)).toBeNull();

      await row.alarm('2026-12-20');

      expect(titled(row.shown())).toEqual([]);
    },
  );

  it.each([
    ['the record', 'schedule-cache'],
    ['the guard', 'schedule-tombstones'],
  ])(
    'either write alone withdraws: %s refused during the second withdrawal',
    async (_case, refused) => {
      const fault = faults();
      const instant = Date.parse(CLOCK) - 60_000;
      const row = await world(new Date(instant).toISOString());

      await row.gateway.invalidateCachedSchedule(SELECTION);
      await row.feed(plus(10, 10));
      fault.refuse('set', refused);
      await row.gateway.invalidateCachedSchedule(SELECTION);
      fault.allow('set', refused);
      row.restart();

      expect(await restoredEvents(row.gateway)).toBeNull();

      await row.alarm('2026-12-20');

      expect(titled(row.shown())).toEqual([]);
    },
  );

  it('positive control: a recovery after the second withdrawal is announced', async () => {
    const instant = Date.parse(CLOCK) - 60_000;
    const row = await world(new Date(instant).toISOString());

    await row.gateway.invalidateCachedSchedule(SELECTION);
    await row.feed(plus(10, 10));
    await row.gateway.invalidateCachedSchedule(SELECTION);
    await row.feed(plus(10, 10));
    row.restart();
    await row.alarm('2026-12-20');

    expect(titled(row.shown())).toEqual([PAPER_21]);
  });
});

/**
 * The cross-cutting acceptance matrix (revision 6 brief, §9): every scenario of the seven findings' kind, with every
 * storage boundary refused once or until the worker stops, followed by a restart and the evening alarm, offline.
 *
 * Expectations are fixed **before** the client runs, by a reference model that knows nothing of witnesses, claims or
 * guards — only the server's ledger: after the latest withdrawal, the answers no other answer dominates (read every
 * calendar no earlier and one later) decide the 21st when they agree, and nothing is known otherwise. The alarm then
 * announces the paper exactly when the reference says paper. With one boundary refused, the other still records what
 * was decided, so the outcome after the restart is the reference's **exactly** — never more, and not less. With both
 * writes refused, a restarted worker has only the disk from before the step: ADR 0008's total-failure limit, asserted
 * as such so the matrix names it rather than hides it.
 */
describe('cross-cutting acceptance matrix', () => {
  type Step =
    | {
        readonly kind: 'feed';
        readonly c2026: number;
        readonly c2027: number;
        readonly paper: boolean;
      }
    | { readonly kind: 'withdraw' };

  const feed = (c2026: number, c2027: number, paperOn21: boolean): Step => ({
    kind: 'feed',
    c2026,
    c2027,
    paper: paperOn21,
  });
  const WITHDRAW: Step = { kind: 'withdraw' };

  /** The reference: what the 21st is, from the steps alone; `undefined` when nothing may be said. */
  const reference = (steps: readonly Step[]): boolean | undefined => {
    const last = steps.findLastIndex((step) => step.kind === 'withdraw');
    const answers = steps.slice(last + 1).flatMap((step) => (step.kind === 'feed' ? [step] : []));
    const dominates = (
      left: { c2026: number; c2027: number },
      right: { c2026: number; c2027: number },
    ) =>
      left.c2026 >= right.c2026 &&
      left.c2027 >= right.c2027 &&
      (left.c2026 > right.c2026 || left.c2027 > right.c2027);
    const latest = answers.filter((answer) => !answers.some((other) => dominates(other, answer)));
    const stated = new Set(latest.map((answer) => answer.paper));

    return stated.size === 1 ? [...stated][0] : undefined;
  };

  const SCENARIOS: readonly (readonly [string, readonly Step[]])[] = [
    ['a newer cancellation', [feed(10, 10, true), feed(17, 17, false)]],
    ['a newer reinstatement', [feed(10, 10, false), feed(17, 17, true)]],
    ['an older answer after a newer one', [feed(17, 17, false), feed(10, 10, true)]],
    ['a contradiction at an equal retrieval', [feed(10, 10, true), feed(10, 10, false)]],
    ['incomparable answers that disagree', [feed(10, 17, true), feed(17, 10, false)]],
    ['a second withdrawal', [feed(10, 10, true), WITHDRAW, feed(11, 11, true), WITHDRAW]],
    ['a recovery after a withdrawal', [feed(10, 10, false), WITHDRAW, feed(11, 11, true)]],
  ];

  type Boundary = readonly ['get' | 'set' | 'remove', string];

  const BOUNDARIES: readonly (readonly [string, Boundary])[] = [
    ['record read', ['get', 'schedule-cache']],
    ['guard read', ['get', 'schedule-tombstones']],
    ['record write', ['set', 'schedule-cache']],
    ['guard write', ['set', 'schedule-tombstones']],
    ['guard removal', ['remove', 'schedule-tombstones']],
  ];

  const FAULTS: readonly (readonly [string, readonly Boundary[], number])[] = [
    ['no fault', [], 0],
    ...BOUNDARIES.flatMap(([name, boundary]) => [
      [`${name} refused once`, [boundary], 1] as const,
      [`${name} refused until the worker stops`, [boundary], Number.POSITIVE_INFINITY] as const,
    ]),
    [
      'both writes refused until the worker stops',
      [
        ['set', 'schedule-cache'],
        ['set', 'schedule-tombstones'],
        ['remove', 'schedule-tombstones'],
      ],
      Number.POSITIVE_INFINITY,
    ],
  ];

  const ROWS = SCENARIOS.flatMap(([scenario, steps]) =>
    FAULTS.map(([fault, boundaries, times]) => {
      // The total-failure limit: what the disk held before the faulted step.
      const expected = reference(boundaries.length > 1 ? steps.slice(0, -1) : steps);

      return [`${scenario}, ${fault}`, steps, boundaries, times, expected === true] as const;
    }),
  );

  const run = (row: Awaited<ReturnType<typeof world>>, step: Step) =>
    step.kind === 'withdraw'
      ? row.gateway.invalidateCachedSchedule(SELECTION)
      : row.feed((step.paper ? plus : minus)(step.c2026, step.c2027));

  it.each(ROWS)(
    '%s: the alarm announces the 21st exactly when the reference says paper',
    async (_case, steps, boundaries, times, announced) => {
      const fault = faults();
      const row = await world();
      const live = reference(steps) === true;

      for (const step of steps.slice(0, -1)) {
        await run(row, step);
      }

      for (const [operation, name] of boundaries) {
        fault.refuse(operation, name, times);
      }

      const last = steps.at(-1);

      if (last !== undefined) {
        await run(row, last);
      }

      // The worker that took the faults never presents more than the reference allows.
      if (!live) {
        expect((await restoredEvents(row.gateway)) ?? []).not.toContain('2026-12-21 paper');
      }

      for (const [operation, name] of boundaries) {
        fault.allow(operation, name);
      }

      row.restart();
      await row.alarm('2026-12-20');

      expect(titled(row.shown())).toEqual(announced ? [PAPER_21] : []);
    },
  );
});
