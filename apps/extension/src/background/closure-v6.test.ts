import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing';
import { resetWorkerMemory } from '@/src/storage/worker-memory';
import { cut } from '@/src/test/closure-v4-answers';
import { minus, plus } from '@/src/test/closure-v5-answers';
import { CLOCK, faults, world } from '@/src/test/closure-world';
import {
  AREA,
  body,
  datesOf,
  json,
  OFFLINE,
  OTHER_AREA,
  paper,
  recordedEvents,
  restoredEvents,
  SELECTION,
  storedRecords,
  yellow,
} from '@/src/test/worker-world';
import { showReminder } from './reminder';

afterEach(() => {
  vi.restoreAllMocks();
  fakeBrowser.reset();
  resetWorkerMemory();
});
const X = plus(10, 10),
  N = minus(17, 17),
  R = plus(31, 31);
const day = '2026-12-21',
  later = '2026-12-29';
const record = 'schedule-cache:',
  guard = 'schedule-tombstones:';
const rawDates = async () =>
  Object.values(storedRecords(await fakeBrowser.storage.local.get(null))).flatMap((r) =>
    recordedEvents(r).map((e) => e.date),
  );

// Observable oracle: after the last withdrawal only answers from that epoch count.
// N wins over X, ties disagree, unrelated dates cannot decide paper, R restores.
const silentThenRecovered = async (row: Awaited<ReturnType<typeof world>>) => {
  await row.alarm('2026-12-20');
  expect(row.shown()).toEqual([]);
  expect((await row.day(day)) ?? []).not.toContain(`${day} paper`);
  expect(datesOf(await row.feed(R))).toContain(`${day} paper`);
  row.restart();
  await row.alarm('2026-12-20');
  expect(row.shown().map((call) => call.id)).toEqual([`${AREA}:${day}`]);
};
const nov = '2026-11-30';
const move = (after: boolean, far: boolean, covering = false) => {
  const destination = far ? '2027-02-02' : '2026-12-01';
  const range =
    after && !covering
      ? { from: destination, to: destination }
      : { from: '2026-11-29', to: '2027-02-27' };
  const ids = ['calendar-2026', 'calendar-2027'];
  const both = ids.map((id, i) => ({
    id,
    retrievedAt: `2026-11-29T${after && (i || far) ? '11' : i || far ? '04' : '07'}:00:00.000Z`,
  }));
  const editions = after && far && !covering ? both.slice(1) : both;
  const b = body(AREA, range.from, range.to, {
    editions,
    events:
      after && !covering
        ? [paper(destination)]
        : [paper(after ? destination : nov), yellow(later), paper('2027-01-07')],
  });
  return {
    ...b,
    meta: {
      ...b.meta,
      basis:
        after && !covering
          ? [{ ...range, editions: editions.map((e) => e.id) }]
          : [
              { from: range.from, to: after ? range.from : nov, editions: ids.slice(0, 1) },
              { from: after ? nov : '2026-12-01', to: '2027-01-31', editions: ids },
              { from: '2027-02-01', to: range.to, editions: ids.slice(1) },
            ],
    },
  };
};
describe('closure v6', () => {
  it.each([
    [false, false],
    [false, true],
    [true, false],
    [true, true],
  ])('A: cross-edition move, far=%s reverse=%s', async (far, reverse) => {
    const row = await world('2026-11-29T17:00:00.000Z');
    const answers = [move(false, far), move(true, far)];
    for (const a of reverse ? answers.reverse() : answers) await row.feed(a);
    row.restart();
    await row.alarm('2026-11-29');
    expect(row.shown()).toEqual([]);
    expect(await row.day(far ? '2027-02-02' : '2026-12-01')).toEqual([
      `${far ? '2027-02-02' : '2026-12-01'} paper`,
    ]);
    if (!far) {
      await row.alarm(nov);
      expect(row.shown().map((x) => x.id)).toEqual([`${AREA}:2026-12-01`]);
    }
    expect(datesOf(await row.feed(move(true, far, true))).sort()).toEqual(
      [
        `${far ? '2027-02-02' : '2026-12-01'} paper`,
        `${later} yellow_bag`,
        '2027-01-07 paper',
      ].sort(),
    );
  });
  it.each([
    [false, false],
    [false, true],
    [true, false],
    [true, true],
  ])('B: preserve a durable negative, reverse=%s restart=%s', async (reverse, restart) => {
    const f = faults(),
      row = await world();
    await row.gateway.invalidateCachedSchedule(SELECTION);
    f.refuse('get', guard, 2);
    expect((await row.feed(reverse ? X : N)).ok).toBe(false);
    expect(f.reached).toHaveLength(2);
    expect(await rawDates()).toContain(later);
    if (restart) row.restart();
    expect(datesOf(await row.feed(reverse ? N : X))).not.toContain(`${day} paper`);
    expect(await rawDates()).not.toContain(day);
    row.restart();
    await silentThenRecovered(row);
  });
  it.each([guard, record])('C: partial withdrawal, refusing %s', async (key) => {
    const f = faults(),
      row = await world();
    f.refuse('set', record, 1);
    await row.feed(X);
    f.refuse('set', key);
    await row.gateway.invalidateCachedSchedule(SELECTION);
    expect(f.reached).toHaveLength(3);
    f.allow('set', key);
    row.restart();
    expect(await restoredEvents(row.gateway)).toBeNull();
    f.refuse('remove', guard);
    expect(datesOf(await row.feed(cut(X, later)))).toEqual([`${later} yellow_bag`]);
    row.restart();
    expect(await row.day(later)).toEqual([`${later} yellow_bag`]);
    expect(await rawDates()).toEqual([later]);
    await silentThenRecovered(row);
  });
  for (const refused of [true, false]) {
    it.each(['neither', guard, record, 'both'])(
      `D: held set refused=${refused}, W2 refuses %s`,
      async (key) => {
        const f = faults(),
          row = await world();
        await row.gateway.invalidateCachedSchedule(SELECTION);
        const gate = f.gateNextRecord();
        const old = row.feed(cut(X, '2026-12-20', '2026-12-22'));
        await gate.entered;
        const withdrawal = row.gateway.invalidateCachedSchedule(SELECTION);
        for (const target of [guard, record])
          if (key === target || key === 'both') f.refuse('set', target);
        gate.finish(refused);
        expect((await old).ok).toBe(false);
        await withdrawal;
        for (const target of [guard, record]) f.allow('set', target);
        expect(await restoredEvents(row.gateway)).toBeNull();
        await row.alarm('2026-12-20');
        expect(row.shown()).toEqual([]);
        await row.feed(cut(X, later));
        row.restart();
        expect(await row.day(later)).toEqual([`${later} yellow_bag`]);
        await silentThenRecovered(row);
      },
    );
  }
  it.each(['neither', record, guard])('E: unreadable pair, refused write %s', async (key) => {
    const f = faults(),
      row = await world();
    await row.feed(X);
    const before = await fakeBrowser.storage.local.get(null);
    f.refuse('get', record, 2);
    f.refuse('get', guard, 2);
    if (key !== 'neither') f.refuse('set', key);
    expect((await row.feed(N)).ok).toBe(false);
    expect(f.reached.filter((x) => x.startsWith('get'))).toHaveLength(4);
    expect(await fakeBrowser.storage.local.get(null)).not.toEqual(before);
    f.allow('set', key);
    row.restart();
    await row.alarm('2026-12-20');
    expect(row.shown()).toEqual([]);
    await row.feed(X);
    row.restart();
    await silentThenRecovered(row);
  });
  const idSeries = (i: number) => {
    const date = i === 1 ? '2026-12-22' : i === 9 ? day : later;
    const editions = plus(i, 10 - i).meta.editions.map((e) => ({
      ...e,
      retrievedAt: e.retrievedAt.replace('-19T', '-12T'),
    }));
    const b = body(AREA, date, date, {
      editions,
      events: [date === later ? yellow(later) : { ...paper(day), date }],
    });
    return {
      ...b,
      meta: {
        ...b.meta,
        basis: [{ ...b.meta.range, editions: editions.slice(0, i === 9 ? 1 : 2).map((e) => e.id) }],
      },
    };
  };
  it.each([
    [false, false],
    [false, true],
    [true, false],
    [true, true],
  ])('F: identity survives expiry=%s reverse=%s', async (expiry, reverse) => {
    const row = await world(),
      t = Date.parse(CLOCK);
    const series = [...(reverse ? [9, 1] : [1, 9]), ...(expiry ? [] : [2, 3, 4, 5, 6, 7, 8])];
    if (!expiry) series.splice(1, 0, ...series.splice(2, 1));
    for (const [j, i] of series.entries()) {
      row.setClock(new Date(t + (expiry && j === 0 ? -604799999 : j)).toISOString());
      await row.feed(idSeries(i));
    }
    row.setClock(new Date(t + 2000).toISOString());
    row.restart();
    await showReminder({ gateway: row.gateway, now: row.now });
    expect(row.shown()).toEqual([]);
    await row.alarm('2026-12-21');
    await silentThenRecovered(row);
  });
});

describe('combinations across authority, storage and presentation', () => {
  it.each([record, guard])(
    'keeps a guard-only recovery when %s cannot be committed',
    async (key) => {
      const f = faults(),
        row = await world();
      await row.feed(X);
      f.refuse('set', key);
      await row.gateway.invalidateCachedSchedule(SELECTION);
      f.allow('set', key);
      f.refuse('set', record);
      await row.feed(N);
      f.allow('set', record);
      row.restart();
      expect(datesOf(await row.feed(X))).not.toContain(`${day} paper`);
      await silentThenRecovered(row);
    },
  );

  it.each([true, false])(
    'keeps a post-withdrawal tie through partial read, restart and independent area (both=%s)',
    async (both) => {
      const f = faults(),
        row = await world();
      await row.feed(
        body(OTHER_AREA, X.meta.range.from, X.meta.range.to, {
          editions: X.meta.editions,
          events: [paper(day, OTHER_AREA)],
        }),
      );
      await row.gateway.invalidateCachedSchedule(SELECTION);
      f.refuse('get', guard, 2);
      if (both) f.refuse('get', record, 2);
      expect((await row.feed(minus(10, 10))).ok).toBe(false);
      row.restart();
      await row.feed(cut(X, later));
      await row.feed(X);
      row.restart();
      expect(await restoredEvents(row.gateway, OTHER_AREA)).toEqual([`${day} paper`]);
      await silentThenRecovered(row);
    },
  );

  it('keeps a linked identity dispute through guard-only persistence and expiry', async () => {
    const row = await world(),
      f = faults();
    row.setClock(new Date(Date.parse(CLOCK) - 604799999).toISOString());
    await row.feed(cut(X, day));
    row.setClock(CLOCK);
    const date = '2026-12-22';
    f.refuse('set', record, 1);
    expect(
      (
        await row.feed(
          body(AREA, date, date, { editions: X.meta.editions, events: [{ ...paper(day), date }] }),
        )
      ).ok,
    ).toBe(false);
    row.restart();
    row.setClock(new Date(Date.parse(CLOCK) + 2000).toISOString());
    expect((await row.day(date)) ?? []).not.toContain(`${date} paper`);
    await silentThenRecovered(row);
  });

  it('browses one replacement across a hole and a boundary, and cannot rearm a superseded day on restart', async () => {
    const row = await world();
    const from = X.meta.range.from,
      old = '2027-03-20',
      moved = '2027-03-21',
      to = '2027-06-18';
    const initial = body(AREA, from, old, {
      editions: X.meta.editions,
      events: [paper(day), paper(old), yellow(later)],
    });
    const page = { ...initial, meta: { ...initial.meta, snapshot: initial.meta.editions } };
    await row.feed(page);
    const wider = body(AREA, from, to, {
      editions: N.meta.editions,
      periods: [
        { from, to: old, state: 'fresh' },
        { from: moved, to: moved, state: 'fresh' },
        { from: '2027-03-22', to: '2027-03-23', state: 'unavailable' },
        { from: '2027-03-24', to, state: 'fresh' },
      ],
      events: [yellow(later), paper(moved), yellow(moved), paper(to)],
    });
    row.api.routes.events = () =>
      json({ ...wider, meta: { ...wider.meta, snapshot: wider.meta.editions } });
    const result = await row.gateway.listCollectionEvents({ ...SELECTION, from, to, browse: true });
    row.api.routes.events = OFFLINE;
    expect(datesOf(result)).toEqual([
      `${later} yellow_bag`,
      `${moved} paper`,
      `${moved} yellow_bag`,
      `${to} paper`,
    ]);
    expect(result).toMatchObject({
      ok: true,
      data: {
        kind: 'live',
        schedule: { uncovered: [{ from: '2027-03-22', to: '2027-03-23', state: 'unavailable' }] },
      },
    });
    expect(await rawDates()).toEqual([later]);
    // The later page ties the previous version and contradicts its last
    // collection. Withhold the disputed day even though it is beyond 91 days.
    const extra = body(AREA, from, '2027-07-01', {
      editions: N.meta.editions,
      events: [yellow(later), paper(moved), yellow(moved), paper('2027-07-01')],
    });
    row.api.routes.events = () =>
      json({ ...extra, meta: { ...extra.meta, snapshot: extra.meta.editions } });
    const expanded = await row.gateway.listCollectionEvents({
      ...SELECTION,
      ...extra.meta.range,
      browse: true,
    });
    row.api.routes.events = OFFLINE;
    expect(datesOf(expanded)).toContain('2027-07-01 paper');
    expect(datesOf(expanded)).not.toContain(`${to} paper`);
    row.restart();
    expect((await row.day(to)) ?? []).not.toContain(`${to} paper`);
    expect(await row.day(later)).toEqual([`${later} yellow_bag`]);
    await row.feed(initial);
    await silentThenRecovered(row);
  });
});

it.each([false, true])(
  'revalidates incomparable backend snapshots once across process loss, online=%s',
  async (online) => {
    const row = await world('2026-11-29T17:00:00.000Z');
    const snapshot = (value: ReturnType<typeof body>) => ({
      ...value,
      meta: { ...value.meta, snapshot: value.meta.editions },
    });
    await row.feed(snapshot(move(false, true)));
    const current = move(true, true);
    const target = current.meta.range;
    const requests: string[] = [];
    row.api.routes.events = (q, area) => {
      const from = q.get('from') ?? '',
        to = q.get('to') ?? '';
      requests.push(from);
      if (from === target.from) return json(snapshot(current));
      if (!online) return OFFLINE(q, area);
      return json(
        snapshot(
          body(AREA, from, to, {
            editions: move(true, true, true).meta.editions,
            events: [paper(target.from), paper('2027-01-07'), yellow(later)],
          }),
        ),
      );
    };
    const result = await row.gateway.listCollectionEvents({ ...SELECTION, ...target });
    expect(requests).toEqual([target.from, current.meta.validFrom]);
    expect(datesOf(result)).toEqual(online ? ['2027-02-02 paper'] : []);
    row.api.routes.events = OFFLINE;
    row.restart();
    await row.alarm('2026-11-29');
    expect(row.shown()).toEqual([]);
    expect(datesOf(await row.feed(snapshot(move(true, true, true))))).toContain('2027-02-02 paper');
  },
);
