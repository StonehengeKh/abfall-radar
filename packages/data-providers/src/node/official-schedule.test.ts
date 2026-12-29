import { describe, expect, it } from 'vitest';
import type { CollectionSourceManifest, DateRange, ServiceAreaSource } from '../source';
import { createMutableClock } from '../test/fake-fetch';
import { allDayEvent, buildCalendar } from '../test/ics-fixtures';
import type { FetchLike } from './dependencies';
import type { SummaryMapping } from './normalize';
import { createOfficialScheduleReader } from './official-schedule';
import { FRESH_TTL_MS, STALE_IF_ERROR_MAX_MS } from './source-cache';

/**
 * Concurrent editions, reconciled — exercised through a fixture-only provider.
 *
 * Nothing here is Koblenz: a made-up host, a made-up area and a two-line summary table. That is the point:
 * the reconciliation is generic, so it must work for a municipality the code has never heard of, with its
 * edition boundaries wherever that municipality draws them.
 */

const HOST = 'calendar.example.test';

const mapping: SummaryMapping = new Map([
  ['Paper', { wasteTypes: ['paper'], timingKind: 'all_day', collectionMode: 'curbside' }],
  ['Packaging', { wasteTypes: ['yellow_bag'], timingKind: 'all_day', collectionMode: 'curbside' }],
]);

const edition = (
  editionId: string,
  validFrom: string,
  validTo: string,
): CollectionSourceManifest => ({
  providerId: 'fixture-provider',
  editionId,
  serviceAreaId: 'fixture-north',
  locality: 'Fixture City',
  areaName: 'North',
  sourceName: 'Fixture operator',
  attribution: 'Fixture operator',
  landingPageUrl: `https://${HOST}/`,
  calendarUrl: `https://${HOST}/${editionId}.ics`,
  origin: { scheme: 'https', hostname: HOST, port: 443 },
  acceptedContentTypes: ['text/calendar'],
  timeZone: 'Europe/Berlin',
  validFrom,
  validTo,
  coverage: ['paper', 'yellow_bag'],
});

const areaWith = (...editions: CollectionSourceManifest[]): ServiceAreaSource => ({
  providerId: 'fixture-provider',
  serviceAreaId: 'fixture-north',
  locality: 'Fixture City',
  areaName: 'North',
  timeZone: 'Europe/Berlin',
  editions,
});

const OLD = edition('old', '2026-01-01', '2026-12-31');
const NEW = edition('new', '2027-01-01', '2027-12-31');
const AREA = areaWith(OLD, NEW);
const ROLLOVER: DateRange = { from: '2026-12-20', to: '2027-01-31' };

const paper = (date: string, uid = `paper-${date}`, properties: readonly string[] = []): string =>
  allDayEvent({
    uid,
    summary: 'Paper',
    date: date.replaceAll('-', ''),
    location: 'North',
    properties,
  });

const packaging = (date: string, uid = `packaging-${date}`): string =>
  allDayEvent({ uid, summary: 'Packaging', date: date.replaceAll('-', ''), location: 'North' });

type Reply = { readonly status: number; readonly body?: string } | { readonly networkError: true };

/**
 * A fetch routed by path, answering each edition from its own script. The last reply repeats, so a script
 * of one answers every request, and `calls` records every edition that was asked.
 */
const routedFetch = (scripts: Record<string, readonly Reply[]>) => {
  const calls: string[] = [];
  const remaining = new Map(Object.entries(scripts).map(([key, replies]) => [key, [...replies]]));
  let inFlight = 0;
  let peak = 0;

  const fetch: FetchLike = async (input) => {
    const path = new URL(String(input)).pathname.slice(1).replace(/\.ics$/, '');
    const replies = remaining.get(path) ?? [];
    const reply = replies.length > 1 ? replies.shift() : replies[0];

    calls.push(path);
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    // Yield, so two concurrent retrievals are observably in flight together.
    await new Promise((resolve) => setTimeout(resolve, 0));
    inFlight -= 1;

    if (reply === undefined) {
      return new Response(null, { status: 404 });
    }

    if ('networkError' in reply) {
      throw new TypeError('fetch failed');
    }

    return new Response(reply.body ?? null, {
      status: reply.status,
      headers: { 'content-type': 'text/calendar' },
    });
  };

  return { fetch, calls, peak: () => peak };
};

const ok = (...events: string[]): Reply => ({ status: 200, body: buildCalendar({ events }) });

const START = new Date('2026-12-20T09:00:00Z');

const harness = (scripts: Record<string, readonly Reply[]>) => {
  const routed = routedFetch(scripts);
  const clock = createMutableClock(START);
  const reader = createOfficialScheduleReader({ fetch: routed.fetch, clock, mapping });

  return { ...routed, clock, read: (range: DateRange = ROLLOVER) => reader.read(AREA, range) };
};

const dated = (result: { events: readonly { date: string; type: string }[] }) =>
  result.events.map((event) => `${event.date} ${event.type}`);

const DECEMBER = ok(paper('2026-12-22'), packaging('2026-12-29'));
const JANUARY = ok(packaging('2027-01-02'), paper('2027-01-05'));

describe('two editions, both available', () => {
  it('serves the remaining December collections and January as one schedule', async () => {
    const { read } = harness({ old: [DECEMBER], new: [JANUARY] });
    const result = await read();

    expect(dated(result)).toEqual([
      '2026-12-22 paper',
      '2026-12-29 yellow_bag',
      '2027-01-02 yellow_bag',
      '2027-01-05 paper',
    ]);
    expect(result.periods).toEqual([{ ...ROLLOVER, state: 'fresh' }]);
    expect(result.validFrom).toBe('2026-01-01');
    expect(result.validTo).toBe('2027-12-31');
    expect(result.freshness).toBe('fresh');
  });

  it('reads both editions concurrently rather than one after the other', async () => {
    const { read, peak } = harness({ old: [DECEMBER], new: [JANUARY] });

    await read();

    expect(peak()).toBe(2);
  });

  it('reads only the editions that could speak about the range', async () => {
    const { read, calls } = harness({ old: [DECEMBER], new: [JANUARY] });

    // Further than the spillover margin from the other edition: one file each.
    await read({ from: '2026-06-01', to: '2026-06-30' });
    await read({ from: '2027-06-01', to: '2027-06-30' });

    expect(calls).toEqual(['old', 'new']);
  });

  it('keeps different waste types on one day as separate collections', async () => {
    const { read } = harness({
      old: [ok(paper('2026-12-29'), packaging('2026-12-29'))],
      new: [JANUARY],
    });

    expect(dated(await read()).filter((line) => line.startsWith('2026-12-29'))).toEqual([
      '2026-12-29 paper',
      '2026-12-29 yellow_bag',
    ]);
  });

  it('shows a collection two editions both publish exactly once', async () => {
    // The newer edition restates the last December date, under its own upstream identifier.
    const { read } = harness({
      old: [ok(paper('2026-12-29', 'old-uid'))],
      new: [ok(paper('2026-12-29', 'new-uid'), paper('2027-01-05'))],
    });
    const result = await read();

    expect(dated(result)).toEqual(['2026-12-29 paper', '2027-01-05 paper']);
    expect(new Set(result.events.map((event) => event.id)).size).toBe(2);
  });

  it('does not merge two different dates of one waste type because they are close', async () => {
    const { read } = harness({ old: [ok(paper('2026-12-30'))], new: [ok(paper('2027-01-02'))] });

    expect(dated(await read())).toEqual(['2026-12-30 paper', '2027-01-02 paper']);
  });

  it('serves a collection the new edition moved across the boundary', async () => {
    // 1 January moved to 31 December: printed in the arriving year's file, dated in the outgoing year.
    const { read } = harness({
      old: [DECEMBER],
      new: [ok(packaging('2026-12-31'), paper('2027-01-05'))],
    });

    expect(dated(await read())).toContain('2026-12-31 yellow_bag');
  });

  it('gives a repeated equivalent response the same identities, without duplicates', async () => {
    const { read, clock } = harness({ old: [DECEMBER], new: [JANUARY] });
    const first = await read();

    clock.advance(FRESH_TTL_MS + 1);

    const second = await read();

    expect(second.events).toEqual(first.events);
  });
});

describe('one edition failing never removes the other', () => {
  it('keeps December when the new edition is unreachable', async () => {
    const { read } = harness({ old: [DECEMBER], new: [{ status: 503 }] });
    const result = await read();

    expect(dated(result)).toEqual(['2026-12-22 paper', '2026-12-29 yellow_bag']);
    expect(result.periods).toEqual([
      { from: '2026-12-20', to: '2026-12-31', state: 'fresh' },
      { from: '2027-01-01', to: '2027-01-31', state: 'unavailable' },
    ]);
    expect(result.editions).toMatchObject([
      { editionId: 'old', status: 'read' },
      { editionId: 'new', status: 'failed', failure: { reason: 'status-rejected' } },
    ]);
  });

  it('keeps January when the old edition is unreachable', async () => {
    const { read } = harness({ old: [{ networkError: true }], new: [JANUARY] });
    const result = await read();

    expect(dated(result)).toEqual(['2027-01-02 yellow_bag', '2027-01-05 paper']);
    expect(result.periods).toEqual([
      { from: '2026-12-20', to: '2026-12-31', state: 'unavailable' },
      { from: '2027-01-01', to: '2027-01-31', state: 'fresh' },
    ]);
  });

  it('reports both periods unavailable, and no retrieval time, when neither can be read', async () => {
    const { read } = harness({ old: [{ status: 500 }], new: [{ status: 503 }] });
    const result = await read();

    expect(result.events).toEqual([]);
    expect(result.retrievedAt).toBeUndefined();
    // Adjacent days in one state are one period, whichever editions are behind them.
    expect(result.periods).toEqual([{ ...ROLLOVER, state: 'unavailable' }]);
  });

  it('withholds a moved-in collection on a day whose own edition failed', async () => {
    // The day is incomplete, so serving one collection on it would sit beside a notice saying so.
    const { read } = harness({
      old: [{ status: 503 }],
      new: [ok(packaging('2026-12-31'), paper('2027-01-05'))],
    });

    expect(dated(await read())).toEqual(['2027-01-05 paper']);
  });

  it.each([
    [
      'a truncated body',
      'BEGIN:VCALENDAR\r\nX-WR-TIMEZONE:Europe/Berlin\r\nBEGIN:VEVENT\r\nUID:x\r\n',
      'calendar-incomplete',
    ],
    [
      'a body cut between events',
      buildCalendar({ events: [packaging('2027-01-02')] }).replace('END:VCALENDAR', ''),
      'calendar-incomplete',
    ],
    ['an empty calendar', buildCalendar({ events: [] }), 'calendar-empty'],
    [
      'a malformed entry',
      buildCalendar({ events: [allDayEvent({ summary: 'Unknown', date: '20270102' })] }),
      'summary-unmapped',
    ],
  ])('treats %s as a failed edition, not as an empty one', async (_name, body, reason) => {
    const { read } = harness({ old: [DECEMBER], new: [{ status: 200, body }] });
    const result = await read();

    expect(dated(result)).toEqual(['2026-12-22 paper', '2026-12-29 yellow_bag']);
    expect(result.editions[1]).toMatchObject({
      status: 'failed',
      failure: { kind: 'invalid', reason },
    });
    expect(result.periods.at(-1)).toEqual({
      from: '2027-01-01',
      to: '2027-01-31',
      state: 'invalid',
    });
  });

  it('never lets a partial retrieval replace a complete one', async () => {
    const { read, clock } = harness({
      old: [DECEMBER],
      new: [
        JANUARY,
        {
          status: 200,
          body: buildCalendar({ events: [packaging('2027-01-02')] }).replace(
            /END:VCALENDAR\r\n$/,
            '',
          ),
        },
      ],
    });

    await read();
    clock.advance(FRESH_TTL_MS + 1);

    const result = await read();

    // Still both January dates, from the retained retrieval, and labelled as such.
    expect(dated(result)).toContain('2027-01-05 paper');
    expect(result.freshness).toBe('stale');
    expect(result.periods.at(-1)).toEqual({ from: '2027-01-01', to: '2027-01-31', state: 'stale' });
    expect(result.retrievedAt).toBe(START.toISOString());
  });

  it('recovers from a transient failure on the next read', async () => {
    const { read, clock } = harness({ old: [DECEMBER], new: [{ status: 503 }, JANUARY] });

    expect((await read()).periods.at(-1)?.state).toBe('unavailable');

    clock.advance(1);

    const recovered = await read();

    expect(recovered.periods).toEqual([{ ...ROLLOVER, state: 'fresh' }]);
    expect(dated(recovered)).toContain('2027-01-05 paper');
  });

  it('stops serving a retained edition once the stale limit is passed', async () => {
    const { read, clock } = harness({ old: [DECEMBER, { status: 503 }], new: [JANUARY] });

    await read();
    clock.advance(STALE_IF_ERROR_MAX_MS + 1);

    const result = await read();

    expect(dated(result)).toEqual(['2027-01-02 yellow_bag', '2027-01-05 paper']);
    expect(result.periods[0]).toEqual({
      from: '2026-12-20',
      to: '2026-12-31',
      state: 'unavailable',
    });
  });
});

describe('coverage shapes', () => {
  it('reports an interior gap between editions as unpublished, never as an empty period', async () => {
    const later = edition('later', '2027-02-01', '2027-12-31');
    const routed = routedFetch({ old: [DECEMBER], later: [ok(paper('2027-02-03'))] });
    const reader = createOfficialScheduleReader({
      fetch: routed.fetch,
      clock: createMutableClock(START),
      mapping,
    });
    const result = await reader.read(areaWith(OLD, later), {
      from: '2026-12-20',
      to: '2027-02-10',
    });

    expect(result.periods).toEqual([
      { from: '2026-12-20', to: '2026-12-31', state: 'fresh' },
      { from: '2027-01-01', to: '2027-01-31', state: 'not_published' },
      { from: '2027-02-01', to: '2027-02-10', state: 'fresh' },
    ]);
    expect(dated(result)).toEqual([
      '2026-12-22 paper',
      '2026-12-29 yellow_bag',
      '2027-02-03 paper',
    ]);
  });

  // Revision 1 served a collection on a day its own edition declares even when another edition declaring the same
  // day had failed. That edition may be the one that moved or cancelled it, so the day can no longer be vouched for:
  // a collection is served only on a day whose state is usable, and the healthy edition keeps every day it alone
  // declares.
  it('keeps a healthy edition visible where it alone decides, and withholds the days an overlapping failed one shares', async () => {
    const winter = edition('winter', '2026-12-01', '2027-01-15');
    const routed = routedFetch({
      winter: [{ status: 503 }],
      new: [ok(packaging('2027-01-02'), paper('2027-01-19'))],
    });
    const reader = createOfficialScheduleReader({
      fetch: routed.fetch,
      clock: createMutableClock(START),
      mapping,
    });
    const result = await reader.read(areaWith(winter, NEW), {
      from: '2027-01-01',
      to: '2027-01-31',
    });

    expect(dated(result)).toEqual(['2027-01-19 paper']);
    expect(result.periods).toEqual([
      { from: '2027-01-01', to: '2027-01-15', state: 'unavailable' },
      { from: '2027-01-16', to: '2027-01-31', state: 'fresh' },
    ]);
  });
});

describe('changes, cancellations and order', () => {
  it('serves a moved collection only on its new date after the edition is re-read', async () => {
    const { read, clock } = harness({
      old: [DECEMBER, ok(paper('2026-12-23'), packaging('2026-12-29'))],
      new: [JANUARY],
    });

    await read();
    clock.advance(FRESH_TTL_MS + 1);

    const result = await read();

    expect(dated(result)).toContain('2026-12-23 paper');
    expect(dated(result)).not.toContain('2026-12-22 paper');
    expect(dated(result)).toContain('2026-12-29 yellow_bag');
  });

  it('retires exactly the collection a later revision of its own entry cancels, in any edition', async () => {
    // The new edition cancels the last December packaging collection; paper on the same day survives.
    const { read } = harness({
      old: [ok(paper('2026-12-29'), packaging('2026-12-29', 'packaging'))],
      new: [
        ok(
          allDayEvent({
            uid: 'packaging',
            summary: 'Packaging',
            date: '20261229',
            location: 'North',
            properties: ['SEQUENCE:1', 'STATUS:CANCELLED'],
          }),
          paper('2027-01-05'),
        ),
      ],
    });
    const result = await read();

    expect(dated(result)).toEqual(['2026-12-29 paper', '2027-01-05 paper']);
    expect(result.periods.every((period) => period.state === 'fresh')).toBe(true);
  });

  // Revision 1 let a cancellation under any entry veto the same collection confirmed under another. The closure
  // review rejected that: nothing orders two different entries, so neither is allowed to silence the other.
  it('reports a cancellation under another entry as a contradiction, never as a veto', async () => {
    const { read } = harness({
      old: [ok(paper('2026-12-29'), packaging('2026-12-29'))],
      new: [
        ok(
          allDayEvent({
            uid: 'cancel',
            summary: 'Packaging',
            date: '20261229',
            location: 'North',
            properties: ['STATUS:CANCELLED'],
          }),
          paper('2027-01-05'),
        ),
      ],
    });
    const result = await read();

    expect(dated(result)).toEqual(['2027-01-05 paper']);
    expect(result.periods).toContainEqual({
      from: '2026-12-29',
      to: '2026-12-29',
      state: 'invalid',
    });
  });

  it('refuses an edition that both confirms and cancels one collection', async () => {
    const { read } = harness({
      old: [DECEMBER],
      new: [ok(paper('2027-01-05', 'a'), paper('2027-01-05', 'b', ['STATUS:CANCELLED']))],
    });

    expect((await read()).editions[1]).toMatchObject({
      status: 'failed',
      failure: { reason: 'event-invalid' },
    });
  });

  it('refuses a status it cannot act on rather than reading it as confirmed', async () => {
    const { read } = harness({
      old: [DECEMBER],
      new: [ok(paper('2027-01-05', 'a', ['STATUS:TENTATIVE']))],
    });

    expect((await read()).editions[1]).toMatchObject({
      status: 'failed',
      failure: { reason: 'event-invalid' },
    });
  });

  it('does not let an older response resurrect a superseded date', async () => {
    const moved = ok(
      paper('2027-01-06', 'paper-entry', ['SEQUENCE:1', 'LAST-MODIFIED:20261215T100000Z']),
    );
    const older = ok(
      paper('2027-01-05', 'paper-entry', ['SEQUENCE:0', 'LAST-MODIFIED:20261111T100000Z']),
    );
    const { read, clock } = harness({ old: [DECEMBER], new: [moved, older] });

    expect(dated(await read())).toContain('2027-01-06 paper');

    clock.advance(FRESH_TTL_MS + 1);

    const result = await read();

    expect(dated(result)).toContain('2027-01-06 paper');
    expect(dated(result)).not.toContain('2027-01-05 paper');
    expect(result.editions[1]).toMatchObject({
      status: 'read',
      freshness: 'stale',
      staleWarning: { reason: 'revision-regressed' },
    });
  });

  it('orders by modification time when the sequence is unchanged', async () => {
    const newer = ok(paper('2027-01-06', 'e', ['LAST-MODIFIED:20261215T100000Z']));
    const older = ok(paper('2027-01-05', 'e', ['LAST-MODIFIED:20261111T100000Z']));
    const { read, clock } = harness({ old: [DECEMBER], new: [newer, older] });

    await read();
    clock.advance(FRESH_TTL_MS + 1);

    expect(dated(await read())).not.toContain('2027-01-05 paper');
  });

  it('admits a later retrieval when no shared entry establishes an order', async () => {
    const { read, clock } = harness({
      old: [DECEMBER],
      new: [ok(paper('2027-01-05', 'first')), ok(paper('2027-01-06', 'second'))],
    });

    await read();
    clock.advance(FRESH_TTL_MS + 1);

    const result = await read();

    expect(dated(result)).toContain('2027-01-06 paper');
    expect(result.freshness).toBe('fresh');
  });
});

it('a cold reader can serve the surviving catalogue after an edition retires', async () => {
  const current = ok(paper('2027-02-16', 'source-uid', ['SEQUENCE:2']));
  const warm = harness({ old: [DECEMBER], new: [current] });
  const first = await warm.read({ from: '2027-01-20', to: '2027-04-20' });
  expect(first.snapshot?.map((e) => e.id)).toEqual(['old', 'new']);
  const routed = routedFetch({ new: [current] });
  const reader = createOfficialScheduleReader({
    fetch: routed.fetch,
    clock: createMutableClock(new Date('2027-02-08T08:00:00Z')),
    mapping,
  });
  const range = { from: '2027-02-08', to: '2027-05-09' };
  const next = await reader.read(areaWith(NEW), range);
  expect(next.validFrom).toBe(NEW.validFrom);
  expect(next.snapshot?.map((e) => e.id)).toEqual(['new']);
  expect(next.basis).toEqual([{ ...range, editionIds: ['new'] }]);
  expect(next.revisions).toEqual(first.revisions);
  expect(JSON.stringify(next)).not.toContain('source-uid');
  expect(dated(next)).toEqual(['2027-02-16 paper']);
  expect(routed.calls).toEqual(['new']);
});
