import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing';
import { resetWorkerMemory } from '@/src/storage/worker-memory';
import { faults, world } from '@/src/test/closure-world';
import {
  AREA,
  body,
  CURBSIDE,
  datesOf,
  deferred,
  json,
  OFFLINE,
  paper,
  SELECTION,
  stored,
  yellow,
} from '@/src/test/worker-world';

afterEach(() => {
  vi.restoreAllMocks();
  fakeBrowser.reset();
  resetWorkerMemory();
});

const january = '2027-01-20';
const february = '2027-02-08';
const at = (date: string) => `${date}T08:00:00.000Z`;
const old = 'calendar-2026';
const current = 'calendar-2027';
const events = [yellow('2027-02-13'), paper('2027-02-16'), yellow('2027-03-05')];

// Shape of a January read followed by a cold provider answering only from 2027.
// A February request never even attempts to fetch 2026.
const answer = (from: string, to: string, stamp: string, warm = false) => {
  const both = [old, current].map((id) => ({ id, retrievedAt: stamp }));
  const editions = from <= '2027-01-31' ? both : both.slice(1);
  const result = body(AREA, from, to, {
    editions,
    events: events.filter((e) => e.date >= from && e.date <= to),
  });
  const basis =
    from <= '2027-01-31'
      ? [
          { from, to: '2027-01-31', editions: [old, current] },
          { from: '2027-02-01', to, editions: [current] },
        ]
      : [{ from, to, editions: [current] }];
  return { ...result, meta: { ...result.meta, snapshot: warm ? both : editions, basis } };
};

describe('G: a new provider without the historical calendar', () => {
  it('serves independent dates after restart and submits each due reminder once', async () => {
    const row = await world(at(january));
    expect((await row.feed(answer(january, '2027-04-20', at(january)))).ok).toBe(true);
    row.restart();
    row.setClock(at(february));
    const calls: string[] = [];
    row.api.routes.events = (q) => {
      const from = q.get('from') ?? '';
      calls.push(from);
      return from < february
        ? json({}, 503)
        : json(answer(from, q.get('to') ?? '', row.now().toISOString()));
    };
    const response = await row.gateway.listCollectionEvents({
      ...SELECTION,
      from: february,
      to: '2027-05-09',
    });
    expect.soft(response).toMatchObject({ ok: true, data: { kind: 'live' } });
    expect.soft(calls).toEqual([february]);
    expect.soft(datesOf(response)).toEqual(events.map((e) => `${e.date} ${e.wasteType}`));
    row.restart();
    expect.soft(await stored(row.now())).toContain('2027-02-13 yellow_bag');
    for (const eve of ['2027-02-12', '2027-02-15', '2027-03-04']) {
      await row.alarm(eve);
      await row.alarm(eve);
    }
    expect(row.shown()).toEqual(
      events.map((e) => ({
        id: `${AREA}:${e.date}`,
        title: `Morgen: ${e.title}`,
        message: CURBSIDE,
      })),
    );
  });
});

const revision = (sequence: number, cancelled: boolean, id: string, key = '0123456789abcdef') => ({
  key,
  sequence,
  modified: null,
  cancelled,
  ids: [id],
});
const target = paper('2027-02-16');
const version = (hour: number, seq: number, cancelled = false) => {
  const stamp = `2027-02-08T${String(hour).padStart(2, '0')}:00:00.000Z`;
  const raw = answer(february, '2027-05-09', stamp);
  return {
    ...raw,
    data: cancelled ? events.filter((e) => e.id !== target.id) : events,
    meta: {
      ...raw.meta,
      revisions: [
        revision(seq, cancelled, target.id),
        revision(1, false, events[0]?.id ?? '', '1123456789abcdef'),
        revision(1, false, events[2]?.id ?? '', '2123456789abcdef'),
      ],
    },
  };
};

it('does not let a later fetch of an earlier publication undo a cancellation', async () => {
  const row = await world(at(february));
  expect(datesOf(await row.feed(version(8, 1)))).toContain('2027-02-16 paper');
  expect(datesOf(await row.feed(version(9, 2, true)))).not.toContain('2027-02-16 paper');
  row.setClock(at('2027-02-16'));
  row.restart();
  const replay = await row.feed(version(10, 1));
  expect.soft(datesOf(replay)).not.toContain('2027-02-16 paper');
  expect.soft(await stored(row.now())).toContain('2027-03-05 yellow_bag');
  expect.soft(await stored(row.now())).not.toContain('2027-02-16 paper');
  expect(datesOf(await row.feed(version(11, 3)))).toContain('2027-02-16 paper');
});

it.each([0, 1])('retains the day basis across the seven-day boundary (+%i ms)', async (offset) => {
  const row = await world(at('2027-01-25'));
  await row.feed(answer('2027-01-25', '2027-04-25', at('2027-01-25')));
  row.setClock(new Date(Date.parse(at('2027-02-01')) + offset).toISOString());
  row.restart();
  expect((await row.day('2027-02-13')) ?? []).toEqual(offset ? [] : ['2027-02-13 yellow_bag']);
  expect(datesOf(await row.feed(answer('2027-02-01', '2027-05-02', at('2027-02-01'))))).toContain(
    '2027-02-13 yellow_bag',
  );
});

it('recovers after catalogue retirement, repeated cold starts and the return of a historical file', async () => {
  const row = await world(at(january));
  await row.feed(answer(january, '2027-04-20', at(january)));
  for (const [date, warm] of [
    [february, false],
    ['2027-02-20', true],
    ['2027-03-05', false],
    ['2027-04-15', false],
  ] as const) {
    row.setClock(at(date));
    row.restart();
    const raw = answer(date, '2027-07-14', at(date), warm);
    const item = paper('2027-04-20');
    const result = await row.feed({
      ...raw,
      data: [item],
      meta: { ...raw.meta, validFrom: warm ? '2026-01-01' : '2027-01-01' },
    });
    expect(result).toMatchObject({ ok: true, data: { kind: 'live' } });
    expect(datesOf(result)).toEqual(['2027-04-20 paper']);
    expect(await stored(row.now())).toContain('2027-04-20 paper');
  }
});

it.each(['guard', 'late', 'withdraw'] as const)('keeps recovery fenced during %s', async (mode) => {
  const row = await world(at(february));
  const control = faults();
  const positive = version(8, 1);
  const first = await row.feed(positive);
  expect(datesOf(first)).toContain('2027-02-16 paper');
  const cancelled = version(10, 2, true);
  if (mode === 'guard') {
    control.refuse('set', 'schedule-cache:', 1);
    expect((await row.feed(cancelled)).ok).toBe(false);
    expect(control.reached).toEqual(['set schedule-cache:']);
  } else {
    const entered = deferred(),
      release = deferred();
    const range = positive.meta.range;
    row.api.routes.events = async () => {
      entered.resolve();
      await release.promise;
      return json(positive);
    };
    const late = row.gateway.listCollectionEvents({ ...SELECTION, ...range });
    await entered.promise;
    if (mode === 'withdraw') await row.gateway.invalidateCachedSchedule(SELECTION);
    else {
      const wide = { ...range, to: '2027-05-10' };
      const next = {
        ...cancelled,
        meta: {
          ...cancelled.meta,
          range: wide,
          periods: [{ ...wide, state: 'fresh' }],
          basis: [{ ...wide, editions: [current] }],
        },
      };
      expect((await row.feed(next)).ok).toBe(true);
    }
    release.resolve();
    expect(datesOf(await late)).not.toContain('2027-02-16 paper');
    row.api.routes.events = OFFLINE;
  }
  row.restart();
  expect((await row.day('2027-02-16')) ?? []).toEqual([]);
  if (mode !== 'withdraw') {
    expect(datesOf(await row.feed(version(11, 1)))).not.toContain('2027-02-16 paper');
    expect(await row.day('2027-03-05')).toEqual(['2027-03-05 yellow_bag']);
  } else expect(await stored(row.now())).toBeNull();
  expect(datesOf(await row.feed(version(12, 3)))).toContain('2027-02-16 paper');
});

it.each([true, false])(
  'reads a valid intermediate API answer with basis=%s and no snapshot',
  async (hasBasis) => {
    const row = await world(at(february));
    const raw = answer(february, '2027-05-09', at(february));
    const { snapshot: _, basis, ...meta } = raw.meta;
    const wire = { data: raw.data, meta: hasBasis ? { ...meta, basis } : meta };
    expect(datesOf(await row.feed(wire))).toContain('2027-02-13 yellow_bag');
    row.restart();
    await row.alarm('2027-02-12');
    expect(row.shown().map((call) => call.id)).toEqual([`${AREA}:2027-02-13`]);
  },
);

it.each(['move', 'unlinked', 'withdraw'] as const)(
  'one-day outage while an adjacent publication reports a %s',
  async (mode) => {
    const row = await world('2026-11-29T17:00:00Z');
    const from = '2026-11-29',
      to = '2027-02-27',
      day = '2026-12-01',
      before = paper('2026-11-30'),
      after = paper(day),
      later = paper('2027-01-07');
    const editions = [old, current].map((id) => ({ id, retrievedAt: '2026-11-29T07:00:00Z' }));
    const seed = body(AREA, from, to, { editions, events: [before] });
    const basis = [
      { from, to: before.date, editions: [old] },
      { from: day, to: '2027-01-31', editions: [old, current] },
      { from: '2027-02-01', to, editions: [current] },
    ];
    const previous = {
      ...seed,
      meta: { ...seed.meta, snapshot: editions, basis, revisions: [revision(1, false, before.id)] },
    };
    expect((await row.feed(previous)).ok).toBe(true);
    const cold = [{ id: current, retrievedAt: '2026-11-29T11:00:00Z' }];
    const wide = body(AREA, from, to, {
      editions: cold,
      events: [later],
      periods: [
        { from, to: '2026-12-31', state: 'unavailable' },
        { from: '2027-01-01', to, state: 'fresh' },
      ],
    });
    const revisions = [
      revision(2, false, after.id, mode === 'unlinked' ? '9123456789abcdef' : undefined),
      revision(1, false, later.id, '8123456789abcdef'),
    ];
    const requests: string[] = [];
    row.api.routes.events = async (q) => {
      const start = q.get('from') ?? '';
      requests.push(start);
      if (start === day)
        return new Response(
          JSON.stringify({
            type: 'urn:test',
            title: 'Unavailable',
            status: 503,
            detail: '',
            instance: '/test',
            requestId: 'r',
            code: 'UPSTREAM_SOURCE_UNAVAILABLE',
          }),
          { status: 503, headers: { 'content-type': 'application/problem+json' } },
        );
      if (mode === 'withdraw') await row.gateway.invalidateCachedSchedule(SELECTION);
      return json({
        ...wide,
        meta: {
          ...wide.meta,
          snapshot: cold,
          revisions,
          spillovers: [after],
          basis: [
            { from, to: before.date, editions: [] },
            { from: day, to, editions: [current] },
          ],
        },
      });
    };
    const result = await row.gateway.listCollectionEvents({ ...SELECTION, from: day, to: day });
    expect(requests).toEqual([day, from]);
    expect(datesOf(result)).toEqual(mode === 'move' ? ['2026-12-01 paper'] : []);
    row.api.routes.events = OFFLINE;
    row.restart();
    await row.alarm(from);
    await row.alarm(before.date);
    expect(row.shown().map((c) => c.id)).toEqual(mode === 'move' ? [`${AREA}:${day}`] : []);
  },
);

it('a process remembering an extra file cannot defeat a wider read tied on the only dependency', async () => {
  const row = await world(at(february));
  const initial = answer(february, '2027-05-09', at(february), true);
  await row.feed(initial);
  const page = answer(february, '2027-08-07', at(february));
  const wire = { ...page, data: [...events, paper('2027-07-13')] };
  row.api.routes.events = () => json(wire);
  const next = await row.gateway.listCollectionEvents({
    ...SELECTION,
    ...page.meta.range,
    browse: true,
  });
  expect(next).toMatchObject({ ok: true, data: { kind: 'live' } });
  expect(datesOf(next)).toContain('2027-07-13 paper');
});

it('keeps the stronger reading on the only deciding calendar across incomparable process histories', async () => {
  const row = await world(at(february));
  const split = (hour: number, historical: string) => {
    const response = version(hour, 1);
    return {
      ...response,
      meta: {
        ...response.meta,
        snapshot: [{ id: old, retrievedAt: historical }, ...response.meta.editions],
      },
    };
  };
  const earlier = split(8, '2027-02-08T07:00:00Z');
  const later = split(9, '2027-01-20T08:00:00Z');
  await row.feed(earlier);
  expect(datesOf(await row.feed(later))).toContain('2027-02-16 paper');
  row.restart();
  await row.feed(earlier);
  expect(await row.day('2027-02-16')).toEqual(['2027-02-16 paper']);
});
