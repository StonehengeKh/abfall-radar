import type { FetchLike } from '@abfall-radar/data-providers/node';
import { afterEach, describe, expect, it } from 'vitest';
import type { ApiApp } from '../../app';
import { buildTestApp } from '../../test/build-test-app';

/**
 * The year boundary, end to end through HTTP.
 *
 * The operator publishes each year as its own calendar per area and keeps the previous one online. On
 * 2026-12-20 a person still has December collections left **and** needs to see January. These tests
 * pin that both are served together, from both editions, without the client choosing a year.
 *
 * Synthetic calendars only: no municipal file, excerpt or `cid` is committed, and retrieval is scripted
 * by URL so each edition answers with its own body.
 */

const AREA = '/api/v1/providers/koblenz-servicebetrieb/service-areas/koblenz-neuendorf';

const EVENTS = `${AREA}/collection-events`;

const CRLF = '\r\n';

const allDay = (uid: string, date: string, summary: string, location = 'Neuendorf'): string =>
  [
    'BEGIN:VEVENT',
    `UID:${uid}`,
    'DTSTAMP:20261111T094438Z',
    `DTSTART;VALUE=DATE:${date.replaceAll('-', '')}`,
    `LOCATION:${location}`,
    `SUMMARY:${summary}`,
    'END:VEVENT',
  ].join(CRLF);

const calendar = (events: readonly string[]): string =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//AbfallRadar test fixture//EN',
    'METHOD:PUBLISH',
    'X-WR-TIMEZONE:Europe/Berlin',
    ...events,
    'END:VCALENDAR',
    '',
  ].join(CRLF);

const DECEMBER = calendar([
  allDay('dec-paper', '2026-12-15', 'Altpapier'),
  allDay('dec-yellow', '2026-12-29', 'Gelber Sack'),
]);

const JANUARY = calendar([
  allDay('jan-yellow', '2027-01-02', 'Gelber Sack'),
  allDay('jan-paper', '2027-01-05', 'Altpapier'),
]);

type Answer = string | number;

/** Answers each edition by URL: a body, or an HTTP status. Records which editions were asked for. */
const byEdition =
  (answers: { readonly 2026: Answer; readonly 2027: Answer }, calls: string[] = []): FetchLike =>
  async (input) => {
    const url = String(input instanceof Request ? input.url : input);
    const year = url.includes('entsorgungstermine-2027-digital') ? 2027 : 2026;
    const answer = answers[year];

    calls.push(String(year));

    return typeof answer === 'number'
      ? new Response(null, { status: answer })
      : new Response(answer, { headers: { 'content-type': 'text/calendar' } });
  };

const ROLLOVER = 'from=2026-12-20&to=2027-01-31';

const dates = (body: { data: { date: string; wasteType: string }[] }) =>
  body.data.map((event) => `${event.date} ${event.wasteType}`);

describe('collection events across the year boundary', () => {
  let app: ApiApp;

  afterEach(async () => {
    await app?.close();
  });

  it('allows full published browsing while preserving the original strict size limit and envelope', async () => {
    const calls: string[] = [];
    app = await buildTestApp({
      providerRuntime: { fetch: byEdition({ 2026: DECEMBER, 2027: JANUARY }, calls) },
    });
    const range = `${EVENTS}?from=2026-12-23&to=`;
    expect((await app.inject({ url: `${range}2027-12-31` })).statusCode).toBe(400);
    expect((await app.inject({ url: `${range}2028-01-01&coverage=partial` })).statusCode).toBe(422);
    expect(calls).toEqual([]);
    const response = await app.inject({ url: `${range}2027-12-31&coverage=partial` });
    expect(response.statusCode).toBe(200);
    expect(response.json().meta.periods).toEqual([
      { from: '2026-12-23', to: '2027-12-31', state: 'fresh' },
    ]);
    expect(calls.sort()).toEqual(['2026', '2027']);
  });

  it('orders a singleton and a covering answer after moves, reversal, cancellation and reinstatement', async () => {
    let tick = Date.parse('2026-11-29T04:00Z');
    const entry = (date: string, n: number, status = 'CONFIRMED') =>
      allDay('x', date, 'Altpapier').replace(
        'END:VEVENT',
        [`SEQUENCE:${n}`, `STATUS:${status}`, 'END:VEVENT'].join(CRLF),
      );
    const files = {
      2026: calendar([entry('2026-11-30', 1), allDay('other', '2026-11-29', 'Altpapier')]),
      2027: JANUARY,
    };
    app = await buildTestApp({
      providerRuntime: { fetch: byEdition(files), clock: { now: () => new Date(tick) } },
    });
    const read = async (from: string, to = from) => {
      const result = await app.inject({ url: `${EVENTS}?from=${from}&to=${to}&coverage=partial` });
      expect(result.statusCode).toBe(200);
      return result.json();
    };
    const wide = () => read('2026-11-29', '2027-12-31');
    await read('2027-02-02');
    tick += 3 * 3600000;
    const before = await wide();
    expect(dates(before)).toContain('2026-11-30 paper');
    const revisions = [
      ['2026-12-01', 2, 'CONFIRMED'],
      ['2027-02-02', 3, 'CONFIRMED'],
      ['2026-12-01', 4, 'CONFIRMED'],
      ['2026-12-01', 5, 'CANCELLED'],
      ['2026-12-01', 6, 'CONFIRMED'],
    ] as const;
    for (const [date, sequence, status] of revisions) {
      tick += (sequence === 2 ? 4 : 7) * 3600000;
      files[2027] = calendar([
        allDay('z', '2027-01-07', 'Altpapier'),
        entry(date, sequence, status),
      ]);
      const single = await read(date);
      expect(single.meta.snapshot).toHaveLength(2);
      if (sequence === 2) expect(single.meta.snapshot[0]).toEqual(before.meta.snapshot[0]);
      if (sequence === 3) expect(single.meta.editions).toHaveLength(1);
      const current = await wide();
      expect(dates(current).sort()).toEqual(
        [
          '2026-11-29 paper',
          '2027-01-07 paper',
          ...(status === 'CANCELLED' ? [] : [`${date} paper`]),
        ].sort(),
      );
      expect(dates(single)).toEqual(status === 'CANCELLED' ? [] : [`${date} paper`]);
      expect(dates(await read('2026-11-30'))).toEqual([]);
    }
  });
  it('declares one validity window reaching through the newly published year', async () => {
    app = await buildTestApp({
      providerRuntime: { fetch: byEdition({ 2026: DECEMBER, 2027: JANUARY }) },
    });

    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/providers/koblenz-servicebetrieb/service-areas',
    });
    const area = response
      .json()
      .data.find((candidate: { id: string }) => candidate.id === 'koblenz-neuendorf');

    expect(area.collectionEvents).toEqual({
      availability: 'available',
      timeZone: 'Europe/Berlin',
      validity: { from: '2026-01-01', to: '2027-12-31' },
    });
  });

  it('serves the remaining December collections and January together', async () => {
    app = await buildTestApp({
      providerRuntime: { fetch: byEdition({ 2026: DECEMBER, 2027: JANUARY }) },
    });

    const response = await app.inject({
      method: 'GET',
      url: `${EVENTS}?from=2026-12-20&to=2027-01-31`,
    });

    expect(response.statusCode).toBe(200);
    expect(
      response
        .json()
        .data.map((event: { date: string; wasteType: string }) => [event.date, event.wasteType]),
    ).toEqual([
      ['2026-12-29', 'yellow_bag'],
      ['2027-01-02', 'yellow_bag'],
      ['2027-01-05', 'paper'],
    ]);
  });

  it('describes both periods as read', async () => {
    app = await buildTestApp({
      providerRuntime: { fetch: byEdition({ 2026: DECEMBER, 2027: JANUARY }) },
    });

    const response = await app.inject({ method: 'GET', url: `${EVENTS}?${ROLLOVER}` });

    expect(response.json().meta).toMatchObject({
      validFrom: '2026-01-01',
      validTo: '2027-12-31',
      range: { from: '2026-12-20', to: '2027-01-31' },
      periods: [{ from: '2026-12-20', to: '2027-01-31', state: 'fresh' }],
    });
  });

  it('reads only the edition a range far from the boundary needs', async () => {
    const calls: string[] = [];

    app = await buildTestApp({
      providerRuntime: { fetch: byEdition({ 2026: DECEMBER, 2027: JANUARY }, calls) },
    });

    await app.inject({ method: 'GET', url: `${EVENTS}?from=2026-06-01&to=2026-06-30` });

    expect(calls).toEqual(['2026']);
  });

  it('also consults the next edition near the boundary, where a moved collection may be printed', async () => {
    const calls: string[] = [];

    app = await buildTestApp({
      providerRuntime: { fetch: byEdition({ 2026: DECEMBER, 2027: JANUARY }, calls) },
    });

    await app.inject({ method: 'GET', url: `${EVENTS}?from=2026-12-20&to=2026-12-31` });

    expect(calls.toSorted()).toEqual(['2026', '2027']);
  });

  it('still answers the remaining December strictly when only the next edition is unreachable', async () => {
    app = await buildTestApp({
      providerRuntime: { fetch: byEdition({ 2026: DECEMBER, 2027: 503 }) },
    });

    const response = await app.inject({
      method: 'GET',
      url: `${EVENTS}?from=2026-12-20&to=2026-12-31`,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().meta.periods).toEqual([
      { from: '2026-12-20', to: '2026-12-31', state: 'fresh' },
    ]);
  });

  describe('when the new year cannot be read', () => {
    it('keeps the strict default: no 200 that silently lacks January', async () => {
      app = await buildTestApp({
        providerRuntime: { fetch: byEdition({ 2026: DECEMBER, 2027: 503 }) },
      });

      const response = await app.inject({ method: 'GET', url: `${EVENTS}?${ROLLOVER}` });

      // Exactly what an installed client already handles: the source could not be reached.
      expect(response.statusCode).toBe(503);
      expect(response.json().code).toBe('UPSTREAM_SOURCE_UNAVAILABLE');
    });

    it('serves December with January reported unavailable when the client accepts partial coverage', async () => {
      app = await buildTestApp({
        providerRuntime: { fetch: byEdition({ 2026: DECEMBER, 2027: 503 }) },
      });

      const response = await app.inject({
        method: 'GET',
        url: `${EVENTS}?${ROLLOVER}&coverage=partial`,
      });

      expect(response.statusCode).toBe(200);
      expect(dates(response.json())).toEqual(['2026-12-29 yellow_bag']);
      expect(response.json().meta.periods).toEqual([
        { from: '2026-12-20', to: '2026-12-31', state: 'fresh' },
        { from: '2027-01-01', to: '2027-01-31', state: 'unavailable' },
      ]);
    });

    it('still serves a range that does not reach the new year, strictly', async () => {
      app = await buildTestApp({
        providerRuntime: { fetch: byEdition({ 2026: DECEMBER, 2027: 503 }) },
      });

      const response = await app.inject({
        method: 'GET',
        url: `${EVENTS}?from=2026-12-20&to=2026-12-31`,
      });

      expect(response.statusCode).toBe(200);
      expect(dates(response.json())).toEqual(['2026-12-29 yellow_bag']);
    });
  });

  it('serves January when the old year cannot be read, if partial coverage is accepted', async () => {
    app = await buildTestApp({
      providerRuntime: { fetch: byEdition({ 2026: 500, 2027: JANUARY }) },
    });

    const response = await app.inject({
      method: 'GET',
      url: `${EVENTS}?${ROLLOVER}&coverage=partial`,
    });

    expect(dates(response.json())).toEqual(['2027-01-02 yellow_bag', '2027-01-05 paper']);
    expect(response.json().meta.periods).toEqual([
      { from: '2026-12-20', to: '2026-12-31', state: 'unavailable' },
      { from: '2027-01-01', to: '2027-01-31', state: 'fresh' },
    ]);
  });

  it('answers with the upstream failure, not an empty 200, when neither year can be read', async () => {
    app = await buildTestApp({ providerRuntime: { fetch: byEdition({ 2026: 503, 2027: 503 }) } });

    const response = await app.inject({
      method: 'GET',
      url: `${EVENTS}?${ROLLOVER}&coverage=partial`,
    });

    expect(response.statusCode).toBe(503);
  });

  it('reports an unusable new year as invalid, distinct from unreachable', async () => {
    app = await buildTestApp({
      providerRuntime: {
        fetch: byEdition({
          2026: DECEMBER,
          2027: 'BEGIN:VCALENDAR\r\nX-WR-TIMEZONE:Europe/Berlin\r\n',
        }),
      },
    });

    const strict = await app.inject({ method: 'GET', url: `${EVENTS}?${ROLLOVER}` });
    const partial = await app.inject({
      method: 'GET',
      url: `${EVENTS}?${ROLLOVER}&coverage=partial`,
    });

    expect(strict.statusCode).toBe(502);
    expect(partial.json().meta.periods.at(-1)).toEqual({
      from: '2027-01-01',
      to: '2027-01-31',
      state: 'invalid',
    });
  });

  it('rejects an unknown coverage mode as a validation error', async () => {
    app = await buildTestApp({
      providerRuntime: { fetch: byEdition({ 2026: DECEMBER, 2027: JANUARY }) },
    });

    const response = await app.inject({
      method: 'GET',
      url: `${EVENTS}?${ROLLOVER}&coverage=best-effort`,
    });

    expect(response.statusCode).toBe(400);
  });

  it('refuses a range beyond the last published year in either mode', async () => {
    app = await buildTestApp({
      providerRuntime: { fetch: byEdition({ 2026: DECEMBER, 2027: JANUARY }) },
    });

    for (const mode of ['complete', 'partial']) {
      const response = await app.inject({
        method: 'GET',
        url: `${EVENTS}?from=2027-12-20&to=2028-01-10&coverage=${mode}`,
      });

      expect(response.statusCode).toBe(422);
    }
  });
});

describe('the evidence and the accepted state behind a response', () => {
  let app: ApiApp;

  afterEach(async () => {
    await app?.close();
  });

  it('names each calendar it was computed from, with the retrieval its state comes from', async () => {
    app = await buildTestApp({
      providerRuntime: { fetch: byEdition({ 2026: DECEMBER, 2027: JANUARY }) },
    });

    const response = await app.inject({ method: 'GET', url: `${EVENTS}?${ROLLOVER}` });
    const editions = response.json().meta.editions as { id: string; retrievedAt: string }[];

    expect(editions.map((edition) => edition.id)).toEqual(['calendar-2026', 'calendar-2027']);

    for (const edition of editions) {
      expect(Date.parse(edition.retrievedAt)).not.toBeNaN();
    }
  });

  it('withholds a collection the next file omits, and does not answer that day strictly', async () => {
    let now = new Date('2026-12-20T09:00:00Z');
    const bodies = [DECEMBER, calendar([allDay('dec-yellow', '2026-12-29', 'Gelber Sack')])];
    const fetch: FetchLike = async (input) => {
      const url = String(input instanceof Request ? input.url : input);

      if (url.includes('entsorgungstermine-2027-digital')) {
        return new Response(JANUARY, { headers: { 'content-type': 'text/calendar' } });
      }

      const body = bodies.length > 1 ? bodies.shift() : bodies[0];

      return new Response(body, { headers: { 'content-type': 'text/calendar' } });
    };

    app = await buildTestApp({ providerRuntime: { fetch, clock: { now: () => now } } });

    const first = await app.inject({
      method: 'GET',
      url: `${EVENTS}?from=2026-12-01&to=2026-12-31`,
    });

    expect(dates(first.json())).toEqual(['2026-12-15 paper', '2026-12-29 yellow_bag']);

    now = new Date('2026-12-20T16:00:00Z');

    const strict = await app.inject({
      method: 'GET',
      url: `${EVENTS}?from=2026-12-01&to=2026-12-31`,
    });

    // The source is reachable but cannot vouch for 15 December: that is an unusable source, not a gap.
    expect(strict.statusCode).toBe(502);
    expect(strict.json().code).toBe('UPSTREAM_SOURCE_INVALID');

    const partial = await app.inject({
      method: 'GET',
      url: `${EVENTS}?from=2026-12-01&to=2026-12-31&coverage=partial`,
    });

    expect(dates(partial.json())).toEqual(['2026-12-29 yellow_bag']);
    expect(partial.json().meta.periods).toEqual([
      { from: '2026-12-01', to: '2026-12-14', state: 'fresh' },
      { from: '2026-12-15', to: '2026-12-15', state: 'invalid' },
      { from: '2026-12-16', to: '2026-12-31', state: 'fresh' },
    ]);
  });
});

describe('reader lifetime', () => {
  const range = (from: string, to: string) => ({
    url: `${EVENTS}?from=${from}&to=${to}&coverage=partial`,
  });
  const fresh = async (now: string, old: Answer, current: Answer) =>
    buildTestApp({
      providerRuntime: {
        fetch: byEdition({ 2026: old, 2027: current }),
        clock: { now: () => new Date(now) },
      },
    });
  const late = calendar(
    ['2027-02-10', '2027-02-24', '2027-03-10', '2027-04-07'].map((day, i) =>
      allDay(`entry-${i}`, day, 'Altpapier'),
    ),
  );
  it.each([404, 503, 'invalid', DECEMBER])(
    'can serve February after restart with an older source %s',
    async (old) => {
      const warm = await fresh('2027-01-20T08:00Z', DECEMBER, late);
      const initial = await warm.inject(range('2027-01-20', '2027-04-20'));
      await warm.close();
      expect(initial.statusCode).toBe(200);
      expect(initial.json().meta.snapshot).toHaveLength(2);
      const cold = await fresh('2027-02-08T08:00Z', old, late);
      try {
        const response = await cold.inject(range('2027-02-08', '2027-05-09'));
        expect(response.statusCode).toBe(200);
        expect(response.json().meta.snapshot).toEqual([
          { id: 'calendar-2027', retrievedAt: '2027-02-08T08:00:00.000Z' },
        ]);
        expect(response.json().meta.basis).toEqual([
          { from: '2027-02-08', to: '2027-05-09', editions: ['calendar-2027'] },
        ]);
        expect(dates(response.json())).toEqual(dates(initial.json()));
        const covering = await cold.inject(range('2026-01-01', '2027-12-31'));
        expect(covering.statusCode).toBe(200);
        expect(covering.json().meta.snapshot).toHaveLength(old === DECEMBER ? 2 : 1);
        expect(covering.json().meta.periods.at(-1).state).toBe('fresh');
      } finally {
        await cold.close();
      }
    },
  );
  it('anchors an explicit movement across processes without certifying a failed day', async () => {
    const x = (day: string, n: number) =>
      allDay('private-uid', day, 'Altpapier').replace(
        'END:VEVENT',
        `SEQUENCE:${n}${CRLF}END:VEVENT`,
      );
    const from = '2026-11-29',
      to = '2027-02-27',
      day = '2026-12-01';
    const a = await fresh('2026-11-29T07:00Z', calendar([x('2026-11-30', 1)]), JANUARY);
    const first = await a.inject(range(from, to));
    await a.close();
    expect(first.statusCode).toBe(200);
    const previous = first
      .json()
      .meta.revisions.find((r: { sequence: number }) => r.sequence === 1);
    expect(previous.key).toMatch(/^[a-f0-9]{16}$/);
    const b = await fresh(
      '2026-11-29T11:00Z',
      503,
      calendar([x(day, 2), allDay('z', '2027-01-07', 'Altpapier')]),
    );
    try {
      expect((await b.inject(range(day, day))).statusCode).toBe(503);
      const next = await b.inject(range(from, to));
      expect(next.statusCode).toBe(200);
      expect(next.body).not.toContain('private-uid');
      expect(next.json().meta.periods[0]).toEqual({ from, to: '2026-12-31', state: 'unavailable' });
      expect(dates(next.json())).toEqual(['2027-01-07 paper']);
      const [correction] = next.json().meta.spillovers;
      expect(correction.date).toBe(day);
      expect(next.json().meta.revisions).toContainEqual({
        ...previous,
        sequence: 2,
        ids: [correction.id],
      });
    } finally {
      await b.close();
    }
  });
});
