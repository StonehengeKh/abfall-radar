import type { FetchLike } from '@abfall-radar/data-providers/node';
import { afterEach, describe, expect, it } from 'vitest';
import type { ApiApp } from '../../app';
import { buildTestApp } from '../../test/build-test-app';

/**
 * Accepted source state through the real route, in both coverage modes.
 *
 * The independent closure review of Phase 3 revision 1 reproduced these sequences against this route with this
 * exact calendar framing and fixture key: `x`, `y`, `z` are `UID`s; X1 is `x` on 21 December at `SEQUENCE:1`, Y
 * the yellow bag on 29 December, Z paper on 7 January. Every status code and period below is derived by hand from
 * the files each step serves. Strict requests are made with `coverage` omitted and with `complete`, because both are
 * the contract installed clients rely on.
 */

const CRLF = '\r\n';
const HOUR = 60 * 60 * 1000;
const EVENTS =
  '/api/v1/providers/koblenz-servicebetrieb/service-areas/koblenz-neuendorf/collection-events';
const WIDE = 'from=2026-12-01&to=2027-01-31';
const DECEMBER = 'from=2026-12-01&to=2026-12-31';

interface Entry {
  readonly uid: string;
  readonly date: string;
  readonly summary?: string;
  readonly sequence?: number;
  readonly status?: string;
  readonly extra?: readonly string[];
}

const vevent = ({
  uid,
  date,
  summary = 'Altpapier',
  sequence,
  status = 'CONFIRMED',
  extra = [],
}: Entry) => [
  'BEGIN:VEVENT',
  `UID:${uid}`,
  'DTSTAMP:20260901T000000Z',
  `DTSTART;VALUE=DATE:${date.replaceAll('-', '')}`,
  `SUMMARY:${summary}`,
  'LOCATION:Neuendorf',
  ...(sequence === undefined ? [] : [`SEQUENCE:${sequence}`]),
  ...(extra.length === 0 ? [`STATUS:${status}`] : extra),
  'END:VEVENT',
];

const calendar = (...entries: Entry[]) =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//test//EN',
    'METHOD:PUBLISH',
    'X-WR-TIMEZONE:Europe/Berlin',
    ...entries.flatMap(vevent),
    'END:VCALENDAR',
    '',
  ].join(CRLF);

const X1: Entry = { uid: 'x', date: '2026-12-21', sequence: 1 };
const Y: Entry = { uid: 'y', date: '2026-12-29', summary: 'Gelber Sack', sequence: 1 };
const Z: Entry = { uid: 'z', date: '2027-01-07', sequence: 1 };
const X2_MOVED: Entry = { uid: 'x', date: '2027-01-02', sequence: 2 };
const X2_LOCAL: Entry = { uid: 'x', date: '2026-12-22', sequence: 2 };
const X3_CANCELLED: Entry = { uid: 'x', date: '2026-12-21', sequence: 3, status: 'CANCELLED' };

type Answer = string | number;

const scenario = async (initial: { 2026: Answer; 2027: Answer }) => {
  const published = { ...initial };
  const start = Date.parse('2026-12-02T09:00:00Z');
  let now = start;
  const fetch: FetchLike = async (input) => {
    const url = String(input instanceof Request ? input.url : input);
    const answer = url.includes('2027') ? published[2027] : published[2026];

    return typeof answer === 'number'
      ? new Response(null, { status: answer })
      : new Response(answer, { headers: { 'content-type': 'text/calendar' } });
  };
  const app = await buildTestApp({
    providerRuntime: { fetch, clock: { now: () => new Date(now) } },
  });

  const get = async (range: string, coverage?: 'complete' | 'partial') => {
    const response = await app.inject({
      method: 'GET',
      url: `${EVENTS}?${range}${coverage === undefined ? '' : `&coverage=${coverage}`}`,
    });
    const body = response.json();

    return {
      status: response.statusCode,
      code: body.code as string | undefined,
      events: ((body.data ?? []) as { date: string; wasteType: string }[]).map(
        (event) => `${event.date} ${event.wasteType}`,
      ),
      periods: (body.meta?.periods ?? []) as { from: string; to: string; state: string }[],
      freshness: body.meta?.freshness as string | undefined,
    };
  };

  /** Both strict spellings must agree; returns the one result. */
  const strict = async (range: string) => {
    const omitted = await get(range);
    const complete = await get(range, 'complete');

    expect(complete).toEqual(omitted);

    return omitted;
  };

  return {
    app,
    strict,
    partial: (range: string) => get(range, 'partial'),
    publish: (next: { 2026?: Answer; 2027?: Answer }) => Object.assign(published, next),
    at: (hours: number) => {
      now = start + hours * HOUR;
    },
  };
};

const stateOn = (periods: readonly { from: string; to: string; state: string }[], date: string) =>
  periods.find((period) => date >= period.from && date <= period.to)?.state;

let app: ApiApp | undefined;

/** A promise the test resolves itself, to hold one retrieval at a chosen point. */
const deferred = () => {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });

  return { promise, resolve };
};

afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe('accepted source state at the route', () => {
  it('row 1: a move omitted from the next year withholds January 2 and never restores December 21', async () => {
    const s = await scenario({ 2026: calendar(X1, Y), 2027: calendar(X2_MOVED, Z) });

    app = s.app;
    expect((await s.strict(WIDE)).events).toEqual([
      '2026-12-29 yellow_bag',
      '2027-01-02 paper',
      '2027-01-07 paper',
    ]);

    s.at(7);
    s.publish({ 2027: calendar(Z) });

    expect(await s.strict(WIDE)).toMatchObject({ status: 502, code: 'UPSTREAM_SOURCE_INVALID' });
    expect(await s.strict(DECEMBER)).toMatchObject({
      status: 200,
      events: ['2026-12-29 yellow_bag'],
    });

    const partial = await s.partial(WIDE);

    expect(partial.events).toEqual(['2026-12-29 yellow_bag', '2027-01-07 paper']);
    expect(stateOn(partial.periods, '2027-01-02')).toBe('invalid');
    expect(stateOn(partial.periods, '2026-12-21')).toBe('fresh');
  });

  it('row 2: past the stale limit a retained cancellation still withholds, and strict December fails', async () => {
    const s = await scenario({ 2026: calendar(X1, Y), 2027: calendar(X3_CANCELLED, Z) });

    app = s.app;
    expect((await s.strict(DECEMBER)).events).toEqual(['2026-12-29 yellow_bag']);

    s.publish({ 2027: 503 });
    s.at(168);

    expect(await s.strict(DECEMBER)).toMatchObject({
      status: 200,
      events: ['2026-12-29 yellow_bag'],
      freshness: 'stale',
    });

    s.at(169);

    expect(await s.strict(DECEMBER)).toMatchObject({ status: 503 });

    const partial = await s.partial(WIDE);

    expect(partial.events).toEqual(['2026-12-29 yellow_bag']);
    expect(stateOn(partial.periods, '2026-12-21')).toBe('unavailable');
    expect(stateOn(partial.periods, '2026-12-29')).toBe('fresh');
    expect(stateOn(partial.periods, '2027-01-07')).toBe('unavailable');
  });

  it('row 3: an ordered move resolves the omission of the same entry', async () => {
    const s = await scenario({ 2026: calendar(X1, Y), 2027: calendar(Z) });

    app = s.app;
    await s.strict(DECEMBER);
    s.at(7);
    s.publish({ 2026: calendar(Y) });

    expect(await s.strict(DECEMBER)).toMatchObject({ status: 502 });

    s.at(14);
    s.publish({ 2026: calendar(X2_LOCAL, Y) });

    expect(await s.strict(DECEMBER)).toMatchObject({
      status: 200,
      events: ['2026-12-22 paper', '2026-12-29 yellow_bag'],
    });
  });

  it('row 4: an unexplained omission never becomes a fresh empty day', async () => {
    const s = await scenario({ 2026: calendar(X1, Y), 2027: calendar(Z) });

    app = s.app;
    await s.strict(DECEMBER);
    s.publish({ 2026: calendar(Y) });

    for (const hours of [7, 168, 169]) {
      s.at(hours);

      expect(await s.strict('from=2026-12-21&to=2026-12-21')).toMatchObject({
        status: 502,
        code: 'UPSTREAM_SOURCE_INVALID',
      });
    }
  });

  it('row 5: a retained cancellation and a new UID for the same collection stay a visible conflict', async () => {
    const s = await scenario({ 2026: calendar(X3_CANCELLED, Y), 2027: calendar(Z) });

    app = s.app;
    await s.strict(DECEMBER);
    s.publish({
      2026: calendar(
        { uid: 'x4', date: '2026-12-21', sequence: 9 },
        { uid: 'y4', date: '2026-12-29', summary: 'Gelber Sack' },
      ),
    });
    s.at(180);

    expect(await s.strict(DECEMBER)).toMatchObject({ status: 502 });

    const partial = await s.partial(DECEMBER);

    expect(partial.events).toEqual(['2026-12-29 yellow_bag']);
    expect(stateOn(partial.periods, '2026-12-21')).toBe('invalid');
  });

  it('refuses an entry stating its status twice, and keeps January usable in a partial answer', async () => {
    const s = await scenario({
      2026: calendar({ ...X1, extra: ['STATUS:CANCELLED', 'STATUS:CANCELLED'] }, Y),
      2027: calendar(Z),
    });

    app = s.app;
    expect(await s.strict(WIDE)).toMatchObject({ status: 502 });

    const partial = await s.partial(WIDE);

    expect(partial.events).toEqual(['2027-01-07 paper']);
    expect(stateOn(partial.periods, '2026-12-21')).toBe('invalid');
    expect(stateOn(partial.periods, '2027-01-07')).toBe('fresh');
  });

  it('does not let an equally ordered confirmation undo a cancellation', async () => {
    const s = await scenario({ 2026: calendar(X3_CANCELLED, Y), 2027: calendar(Z) });

    app = s.app;
    await s.strict(DECEMBER);
    s.at(7);
    s.publish({ 2026: calendar({ uid: 'x', date: '2026-12-21', sequence: 3 }, Y) });

    expect(await s.strict(DECEMBER)).toMatchObject({ status: 502 });
    expect((await s.partial(DECEMBER)).events).toEqual(['2026-12-29 yellow_bag']);

    s.at(14);
    s.publish({ 2026: calendar({ uid: 'x', date: '2026-12-21', sequence: 4 }, Y) });

    expect(await s.strict(DECEMBER)).toMatchObject({
      status: 200,
      events: ['2026-12-21 paper', '2026-12-29 yellow_bag'],
    });
  });
});

describe('revision 3: the order retrievals complete in never decides between incomparable statements', () => {
  /*
   * Closure review of revision 2, finding 2. At hour 0 the 2026 file cancels X at SEQUENCE 3, LAST-MODIFIED
   * 1 November. At hour 7 it confirms X at SEQUENCE 3, LAST-MODIFIED 2 November — provably later than the dated
   * cancellation — while the 2027 file cancels X at SEQUENCE 3 with no LAST-MODIFIED, which is provably neither
   * earlier nor later than either. The leading statements are therefore the dated confirmation and the undated
   * cancellation, which disagree: 21 December is unresolved whichever edition's retrieval completes first. A
   * SEQUENCE 4 confirmation then provably follows both and settles it.
   */
  const DATED_CANCEL: Entry = {
    uid: 'x',
    date: '2026-12-21',
    sequence: 3,
    extra: ['STATUS:CANCELLED', 'LAST-MODIFIED:20261101T080000Z'],
  };
  const UNDATED_CANCEL: Entry = { uid: 'x', date: '2026-12-21', sequence: 3, status: 'CANCELLED' };
  const DATED_CONFIRM: Entry = {
    uid: 'x',
    date: '2026-12-21',
    sequence: 3,
    extra: ['STATUS:CONFIRMED', 'LAST-MODIFIED:20261102T080000Z'],
  };
  const SETTLING: Entry = { uid: 'x', date: '2026-12-21', sequence: 4 };

  it.each([
    ['the 2027 retrieval completes first', '2027', '2027-02-01'],
    ['the 2026 retrieval completes first', '2026', '2026-11-01'],
  ])(
    '%s: 21 December is unresolved, then settled by SEQUENCE 4',
    async (_case, first, overtaking) => {
      const start = Date.parse('2026-12-19T10:00:00Z');
      let hours = 0;
      let settled = false;
      const entered = deferred();
      const gate = deferred();
      const fetch: FetchLike = async (input) => {
        const url = String(input instanceof Request ? input.url : input);
        const is2027 = url.includes('2027');

        // At hour 7, the edition that is not to complete first is held until the other one has.
        if (hours === 7 && is2027 !== (first === '2027')) {
          entered.resolve();
          await gate.promise;
        }

        const body = is2027
          ? hours === 0
            ? calendar(Z)
            : calendar(UNDATED_CANCEL, Z)
          : hours === 0
            ? calendar(DATED_CANCEL, Y)
            : settled
              ? calendar(SETTLING, Y)
              : calendar(DATED_CONFIRM, Y);

        return new Response(body, { headers: { 'content-type': 'text/calendar' } });
      };

      app = await buildTestApp({
        providerRuntime: { fetch, clock: { now: () => new Date(start + hours * HOUR) } },
      });

      const local = app;
      const get = async (from: string, to: string, coverage?: 'partial') => {
        const response = await local.inject({
          method: 'GET',
          url: `${EVENTS}?from=${from}&to=${to}${coverage === undefined ? '' : `&coverage=${coverage}`}`,
        });
        const body = response.json();

        return {
          status: response.statusCode,
          events: ((body.data ?? []) as { date: string; wasteType: string }[]).map(
            (event) => `${event.date} ${event.wasteType}`,
          ),
          periods: (body.meta?.periods ?? []) as { from: string; to: string; state: string }[],
        };
      };

      expect((await get('2026-12-20', '2027-01-31')).events).toEqual([
        '2026-12-29 yellow_bag',
        '2027-01-07 paper',
      ]);

      hours = 7;

      const wide = get('2026-12-20', '2027-01-31', 'partial');

      await entered.promise;
      await get(overtaking, overtaking, 'partial');
      gate.resolve();

      const disputed = await wide;

      expect(disputed.events).toEqual(['2026-12-29 yellow_bag', '2027-01-07 paper']);
      expect(stateOn(disputed.periods, '2026-12-21')).toBe('invalid');
      expect(stateOn(disputed.periods, '2026-12-20')).toBe('fresh');
      expect(stateOn(disputed.periods, '2026-12-22')).toBe('fresh');
      expect(await get('2026-12-21', '2026-12-21')).toMatchObject({ status: 502 });

      hours = 14;
      settled = true;

      expect(await get('2026-12-21', '2026-12-21')).toMatchObject({
        status: 200,
        events: ['2026-12-21 paper'],
      });
    },
  );
});

describe('revision 3: an error status says what is wrong with the requested days, not with a neighbour', () => {
  /*
   * Closure review of revision 2, finding 8. A cold singleton near the year boundary consults both editions. Each
   * row names what each file answers and the requested day; the expected status follows from the state of that
   * day alone: `unavailable` (the source did not answer) is a 503, `invalid` (it answered unusably) a 502.
   */
  const EMPTY = calendar();

  it.each([
    ['2026 empty, 2027 down, 7 January', EMPTY, 503, '2027-01-07', 'unavailable', 503],
    ['2026 down, 2027 empty, 7 January', 503, EMPTY, '2027-01-07', 'invalid', 502],
    ['2026 down, 2027 empty, 21 December', 503, EMPTY, '2026-12-21', 'unavailable', 503],
    ['2026 empty, 2027 down, 21 December', EMPTY, 503, '2026-12-21', 'invalid', 502],
  ] as const)('%s', async (_case, in2026, in2027, day, state, status) => {
    const s = await scenario({ 2026: in2026, 2027: in2027 });

    app = s.app;

    const partial = await s.partial(`from=${day}&to=${day}`);

    expect(partial.status).toBe(status);
    expect(await s.strict(`from=${day}&to=${day}`)).toMatchObject({ status });

    // The provider's own decision about the day, which the status has to agree with.
    const provider = app.providerCatalogue.find(
      (entry) => 'getCollectionSchedule' in entry.provider,
    )?.provider;
    const schedule =
      provider !== undefined && 'getCollectionSchedule' in provider
        ? await provider.getCollectionSchedule('koblenz-neuendorf', { from: day, to: day })
        : undefined;

    expect(schedule?.periods).toEqual([{ from: day, to: day, state }]);
  });
});
