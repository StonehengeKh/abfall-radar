import { describe, expect, it } from 'vitest';
import type { CollectionSourceManifest, DateRange, ServiceAreaSource } from '../source';
import { createMutableClock } from '../test/fake-fetch';
import { allDayEvent, buildCalendar } from '../test/ics-fixtures';
import type { FetchLike } from './dependencies';
import type { EntryStatement, NormalizedEdition, SummaryMapping } from './normalize';
import { createOfficialScheduleReader } from './official-schedule';
import { FRESH_TTL_MS, STALE_IF_ERROR_MAX_MS } from './source-cache';
import { admitRetrieval, emptyLedger, type SourceLedger } from './source-ledger';

/**
 * The accepted ledger of an area, and what a later retrieval may and may not change about it.
 *
 * Generic on purpose, like the reconciliation itself: a made-up operator, two made-up editions. Every sequence
 * here is one the independent review of Phase 3 found to go wrong, written as a permanent invariant rather than
 * as the reviewer's single fixture. Expectations are written out by hand from the calendar text each case
 * serves; nothing is derived from the code under test.
 *
 * - **A well-framed file is not proof of a complete replacement.** A collection the previous retrieval
 *   confirmed and the next one merely omits is neither erased nor kept as current: it is withheld and its day is
 *   reported `invalid`, so no surface reads the silence as "nothing scheduled" and no reminder acts on it.
 * - **A body must belong to its edition.** One with nothing inside the declared period, or with entries far
 *   outside it, is refused, and so is a redirect that leaves the approved path.
 * - **Revisions only move forward, per entry, for the life of the process.** A cancellation survives a later
 *   omission, and an entry that once reached a revision can never be re-admitted below it — not merely below
 *   the immediately previous retrieval.
 * - **One accepted state, one answer.** Which edition, revision or cancellation wins is decided before any date
 *   filter, so a narrower request returns exactly the wider answer filtered to it.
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

const OLD = edition('old', '2026-01-01', '2026-12-31');
const NEW = edition('new', '2027-01-01', '2027-12-31');
const AREA: ServiceAreaSource = {
  providerId: 'fixture-provider',
  serviceAreaId: 'fixture-north',
  locality: 'Fixture City',
  areaName: 'North',
  timeZone: 'Europe/Berlin',
  editions: [OLD, NEW],
};

const WIDE: DateRange = { from: '2026-12-01', to: '2027-01-31' };
const DECEMBER: DateRange = { from: '2026-12-01', to: '2026-12-31' };
const JANUARY: DateRange = { from: '2027-01-01', to: '2027-01-31' };

interface Entry {
  readonly uid: string;
  readonly date: string;
  readonly summary?: 'Paper' | 'Packaging';
  readonly sequence?: number;
  readonly lastModified?: string;
  readonly cancelled?: boolean;
}

const entry = ({ uid, date, summary = 'Paper', sequence, lastModified, cancelled }: Entry) =>
  allDayEvent({
    uid,
    summary,
    date: date.replaceAll('-', ''),
    location: 'North',
    properties: [
      ...(sequence === undefined ? [] : [`SEQUENCE:${sequence}`]),
      ...(lastModified === undefined ? [] : [`LAST-MODIFIED:${lastModified}`]),
      ...(cancelled === true ? ['STATUS:CANCELLED'] : []),
    ],
  });

type Reply =
  | { readonly status: number; readonly body?: string; readonly location?: string }
  | { readonly networkError: true };

const file = (...entries: Entry[]): Reply => ({
  status: 200,
  body: buildCalendar({ events: entries.map(entry) }),
});

/** Answers each path from its own script, one reply per request; the last reply repeats. */
const harness = (scripts: Record<string, readonly Reply[]>) => {
  const remaining = new Map(Object.entries(scripts).map(([key, replies]) => [key, [...replies]]));
  const calls: string[] = [];
  const fetch: FetchLike = async (input) => {
    const path = new URL(String(input)).pathname.slice(1).replace(/\.ics$/, '');
    const replies = remaining.get(path) ?? [];
    const reply = replies.length > 1 ? replies.shift() : replies[0];

    calls.push(path);

    if (reply === undefined) {
      return new Response(null, { status: 404 });
    }

    if ('networkError' in reply) {
      throw new TypeError('fetch failed');
    }

    return new Response(reply.body ?? null, {
      status: reply.status,
      headers: {
        'content-type': 'text/calendar',
        ...(reply.location === undefined ? {} : { location: reply.location }),
      },
    });
  };
  const clock = createMutableClock(new Date('2026-12-02T09:00:00Z'));
  const reader = createOfficialScheduleReader({ fetch, clock, mapping });

  return {
    calls,
    clock,
    read: (range: DateRange = WIDE) => reader.read(AREA, range),
    /** Moves past the fresh window, so the next read retrieves again. */
    expire: () => clock.advance(FRESH_TTL_MS + 1),
  };
};

const dated = (result: { events: readonly { date: string; type: string }[] }) =>
  result.events.map((event) => `${event.date} ${event.type}`);

const stateOn = (
  result: { periods: readonly { from: string; to: string; state: string }[] },
  date: string,
) => result.periods.find((period) => date >= period.from && date <= period.to)?.state;

const X1: Entry = { uid: 'x', date: '2026-12-10', sequence: 1 };
const Y: Entry = { uid: 'y', date: '2026-12-15', summary: 'Packaging' };
const Z: Entry = { uid: 'z', date: '2027-01-05' };

describe('an omission is not a replacement', () => {
  it('withholds a collection the next file merely omits, and reports its day as unconfirmed', async () => {
    const { read, expire } = harness({ old: [file(X1, Y), file(Y)], new: [file(Z)] });

    expect(dated(await read())).toEqual([
      '2026-12-10 paper',
      '2026-12-15 yellow_bag',
      '2027-01-05 paper',
    ]);

    expire();

    const result = await read();

    // Neither shown as current nor silently erased into "no collection that day".
    expect(dated(result)).toEqual(['2026-12-15 yellow_bag', '2027-01-05 paper']);
    expect(stateOn(result, '2026-12-10')).toBe('invalid');
    // Every other day is exactly as confirmed as before.
    expect(stateOn(result, '2026-12-09')).toBe('fresh');
    expect(stateOn(result, '2026-12-11')).toBe('fresh');
    expect(stateOn(result, '2026-12-15')).toBe('fresh');
  });

  it('recovers when the omitted collection is confirmed again', async () => {
    const { read, expire } = harness({ old: [file(X1, Y), file(Y), file(X1, Y)], new: [file(Z)] });

    await read();
    expire();
    await read();
    expire();

    const result = await read();

    expect(dated(result)).toContain('2026-12-10 paper');
    expect(stateOn(result, '2026-12-10')).toBe('fresh');
  });

  it('accepts a collection restated under a new UID as the same collection, not an omission', async () => {
    const { read, expire } = harness({
      old: [file(X1, Y), file({ ...X1, uid: 'x-regenerated' }, Y)],
      new: [file(Z)],
    });

    await read();
    expire();

    const result = await read();

    expect(dated(result)).toContain('2026-12-10 paper');
    expect(result.periods.every((period) => period.state === 'fresh')).toBe(true);
  });

  // Revision 1 let an omission expire with the stale limit, after which the absence read as "nothing scheduled".
  // The closure review rejected that: how old the last confirmation is says nothing about whether the collection
  // was withdrawn. Only a statement resolves an omission, so the day stays unconfirmed however long it takes.
  it('keeps the absence unconfirmed past the stale limit: time alone never turns it into nothing scheduled', async () => {
    const { read, clock } = harness({ old: [file(X1, Y), file(Y)], new: [file(Z)] });

    await read();
    clock.advance(STALE_IF_ERROR_MAX_MS + 1);

    const result = await read();

    expect(dated(result)).not.toContain('2026-12-10 paper');
    expect(stateOn(result, '2026-12-10')).toBe('invalid');
  });
});

describe('a body must belong to its edition', () => {
  it('refuses a file for the wrong year at the approved address and keeps the retained one', async () => {
    const { read, expire } = harness({ old: [file(X1, Y), file(Z)], new: [file(Z)] });

    await read();
    expire();

    const result = await read();

    expect(dated(result)).toEqual([
      '2026-12-10 paper',
      '2026-12-15 yellow_bag',
      '2027-01-05 paper',
    ]);
    expect(stateOn(result, '2026-12-10')).toBe('stale');
    expect(result.editions[0]).toMatchObject({
      status: 'read',
      freshness: 'stale',
      staleWarning: { reason: 'edition-mismatch' },
    });
  });

  it('refuses a file with an entry far outside its declared period', async () => {
    const { read } = harness({
      old: [file(X1, { uid: 'far', date: '2027-03-01' })],
      new: [file(Z)],
    });

    expect((await read()).editions[0]).toMatchObject({
      status: 'failed',
      failure: { reason: 'edition-mismatch' },
    });
  });

  it('refuses a redirect from the approved path to another edition’s path on the same origin', async () => {
    const { read, calls } = harness({
      old: [{ status: 302, location: `https://${HOST}/new.ics` }],
      new: [file(Z)],
    });

    const result = await read(DECEMBER);

    expect(result.editions[0]).toMatchObject({
      status: 'failed',
      failure: { reason: 'redirect-off-path' },
    });
    // The redirect was not followed.
    expect(calls.filter((call) => call === 'new')).toHaveLength(1);
  });

  it('still follows a redirect that keeps the approved path', async () => {
    const { read } = harness({
      old: [{ status: 302, location: `https://${HOST}/old.ics?session=abc` }, file(X1, Y)],
      new: [file(Z)],
    });

    expect(dated(await read(DECEMBER))).toEqual(['2026-12-10 paper', '2026-12-15 yellow_bag']);
  });
});

describe('revisions only move forward', () => {
  it('keeps a cancellation through a later omission and refuses the older confirmation after it', async () => {
    const { read, expire } = harness({
      old: [file(X1, Y), file({ ...X1, sequence: 3, cancelled: true }, Y), file(Y), file(X1, Y)],
      new: [file(Z)],
    });

    await read();
    expire();
    expect(dated(await read())).not.toContain('2026-12-10 paper');
    expire();
    expect(dated(await read())).not.toContain('2026-12-10 paper');
    expire();

    const result = await read();

    expect(dated(result)).not.toContain('2026-12-10 paper');
    expect(result.editions[0]).toMatchObject({
      status: 'read',
      freshness: 'stale',
      staleWarning: { reason: 'revision-regressed' },
    });
  });

  it('remembers a modification time through a retrieval that omits it', async () => {
    const { read, expire } = harness({
      old: [
        file({ ...X1, lastModified: '20261102T100000Z' }, Y),
        file(X1, Y),
        file({ ...X1, date: '2026-12-11', lastModified: '20261101T100000Z' }, Y),
      ],
      new: [file(Z)],
    });

    await read();
    expire();
    await read();
    expire();

    const result = await read();

    expect(dated(result)).toContain('2026-12-10 paper');
    expect(dated(result)).not.toContain('2026-12-11 paper');
  });
});

describe('one accepted state, one answer, whatever the range', () => {
  /** Reads the wide range first, so every narrower read below sees the same accepted evidence. */
  const agreeing = async (scripts: Record<string, readonly Reply[]>) => {
    const { read } = harness(scripts);
    const wide = await read(WIDE);
    const within = (range: DateRange) =>
      dated(wide).filter(
        (line) => line.slice(0, 10) >= range.from && line.slice(0, 10) <= range.to,
      );

    return { read, wide, within };
  };

  const days = (range: DateRange): DateRange[] => {
    const out: DateRange[] = [];

    for (
      let day = range.from;
      day <= range.to;
      day = new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
    ) {
      out.push({ from: day, to: day });
    }

    return out;
  };

  const assertInvariant = async (scripts: Record<string, readonly Reply[]>) => {
    const { read, wide, within } = await agreeing(scripts);

    for (const range of [DECEMBER, JANUARY, ...days({ from: '2026-12-08', to: '2027-01-06' })]) {
      expect(dated(await read(range)), `${range.from}..${range.to}`).toEqual(within(range));
    }

    // Adjacent ranges joined give the combined request.
    const joined = [
      ...dated(await read({ from: '2026-12-01', to: '2026-12-30' })),
      ...dated(await read({ from: '2026-12-31', to: '2027-01-31' })),
    ];

    expect(joined).toEqual(dated(wide));

    return dated(wide);
  };

  it('applies a later cancellation in the other edition to December alone', async () => {
    const wide = await assertInvariant({
      old: [file(X1, Y)],
      new: [file({ ...X1, sequence: 3, cancelled: true }, Z)],
    });

    expect(wide).toEqual(['2026-12-15 yellow_bag', '2027-01-05 paper']);
  });

  it('moves a collection across the boundary into January, once', async () => {
    const wide = await assertInvariant({
      old: [file({ ...X1, date: '2026-12-31' }, Y)],
      new: [file({ ...X1, date: '2027-01-02', sequence: 2 }, Z)],
    });

    expect(wide).toEqual(['2026-12-15 yellow_bag', '2027-01-02 paper', '2027-01-05 paper']);
  });

  it('moves a collection across the boundary into December, once', async () => {
    const wide = await assertInvariant({
      old: [file(Y)],
      new: [file({ uid: 'w', date: '2027-01-02', sequence: 0 }, Z)],
    });

    expect(wide).toEqual(['2026-12-15 yellow_bag', '2027-01-02 paper', '2027-01-05 paper']);

    const back = await assertInvariant({
      old: [file({ uid: 'w', date: '2027-01-02', sequence: 0 }, Y)],
      new: [file({ uid: 'w', date: '2026-12-30', sequence: 1 }, Z)],
    });

    expect(back).toEqual(['2026-12-15 yellow_bag', '2026-12-30 paper', '2027-01-05 paper']);
  });

  it('serves a spillover from the outgoing file to January alone', async () => {
    const wide = await assertInvariant({
      old: [file({ ...X1, date: '2027-01-02', sequence: 2 }, Y)],
      new: [file(Z)],
    });

    expect(wide).toContain('2027-01-02 paper');
    expect(
      dated(
        await harness({
          old: [file({ ...X1, date: '2027-01-02', sequence: 2 }, Y)],
          new: [file(Z)],
        }).read(JANUARY),
      ),
    ).toContain('2027-01-02 paper');
  });

  it('lets the newer of two statements about one entry win, whichever edition holds it', async () => {
    const wide = await assertInvariant({
      old: [file({ ...X1, sequence: 5 }, Y)],
      new: [file({ ...X1, sequence: 3, cancelled: true }, Z)],
    });

    expect(wide).toContain('2026-12-10 paper');
  });

  it('shows one collection two entries restate once, and keeps same-day categories apart', async () => {
    const wide = await assertInvariant({
      old: [
        file(
          X1,
          { uid: 'x-copy', date: '2026-12-10' },
          { uid: 'pack', date: '2026-12-10', summary: 'Packaging' },
        ),
      ],
      new: [file({ uid: 'x-third', date: '2026-12-10' }, Z)],
    });

    expect(wide).toEqual(['2026-12-10 paper', '2026-12-10 yellow_bag', '2027-01-05 paper']);
  });

  it('withholds both readings of one entry two editions state differently at an equal revision', async () => {
    const { read } = harness({
      old: [file({ ...X1, date: '2026-12-30' }, Y)],
      new: [file({ ...X1, date: '2027-01-02' }, Z)],
    });
    const result = await read();

    expect(dated(result)).toEqual(['2026-12-15 yellow_bag', '2027-01-05 paper']);
    expect(stateOn(result, '2026-12-30')).toBe('invalid');
    expect(stateOn(result, '2027-01-02')).toBe('invalid');
    expect(stateOn(result, '2026-12-31')).toBe('fresh');
  });

  it('reads the neighbouring edition near the boundary and not far from it', async () => {
    const { read, calls } = harness({ old: [file(X1, Y)], new: [file(Z)] });

    await read({ from: '2026-06-01', to: '2026-06-30' });
    expect(calls).toEqual(['old']);

    await read({ from: '2026-12-20', to: '2026-12-24' });
    expect(calls).toEqual(['old', 'new']);
  });

  it('keeps December when the neighbouring edition is unavailable', async () => {
    const { read } = harness({ old: [file(X1, Y)], new: [{ status: 503 }] });
    const result = await read(DECEMBER);

    expect(dated(result)).toEqual(['2026-12-10 paper', '2026-12-15 yellow_bag']);
    expect(result.periods).toEqual([{ ...DECEMBER, state: 'fresh' }]);
  });
});

describe('the ledger itself: what leads does not depend on the order retrievals arrive in', () => {
  const statement = (
    uid: string,
    sequence: number,
    status: 'confirmed' | 'cancelled',
    date: string,
    lastModified?: string,
  ): EntryStatement => ({
    uid,
    revision: { sequence, lastModified },
    status,
    occurrences: [{ eventId: `${uid}-${date}`, date }],
  });
  const snapshotOf = (...statements: EntryStatement[]): NormalizedEdition => ({
    events: [],
    cancelledEventIds: [],
    revisions: new Map(statements.map((entry) => [entry.uid, entry.revision])),
    statements: new Map(statements.map((entry) => [entry.uid, entry])),
  });
  const leadingOf = (ledger: SourceLedger) =>
    [...ledger.lineages]
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([uid, decisions]) => [
        uid,
        decisions
          .map(
            (decision) =>
              `${decision.statement.status}@${decision.statement.revision.sequence}:${decision.statement.occurrences
                .map((occurrence) => occurrence.date)
                .join(',')} by ${decision.editionIds.join('+')}`,
          )
          .toSorted(),
      ]);

  /** Retrievals from different editions; one per edition, so no edition can regress against itself. */
  const RETRIEVALS: readonly [string, NormalizedEdition][] = [
    [
      'a',
      snapshotOf(
        statement('x', 1, 'confirmed', '2026-12-21'),
        statement('y', 1, 'confirmed', '2026-12-29'),
      ),
    ],
    ['b', snapshotOf(statement('x', 2, 'confirmed', '2027-01-02'))],
    [
      'c',
      snapshotOf(
        statement('x', 2, 'cancelled', '2027-01-02'),
        statement('y', 1, 'confirmed', '2026-12-29'),
      ),
    ],
    [
      'd',
      snapshotOf(
        statement('x', 2, 'confirmed', '2027-01-02'),
        statement('z', 0, 'confirmed', '2027-01-07'),
      ),
    ],
  ];

  const permutations = <T>(items: readonly T[]): T[][] =>
    items.length <= 1
      ? [[...items]]
      : items.flatMap((item, index) =>
          permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [
            item,
            ...rest,
          ]),
        );

  /** Admission that a test expects to succeed. */
  const admitted = (ledger: SourceLedger, editionId: string, snapshot: NormalizedEdition) => {
    const next = admitRetrieval(ledger, editionId, snapshot);

    if (typeof next === 'string') {
      throw new Error(`refused ${editionId}: ${next}`);
    }

    return next;
  };

  const admitAll = (order: readonly (readonly [string, NormalizedEdition])[]) =>
    order.reduce<SourceLedger>(
      (ledger, [editionId, snapshot]) => admitted(ledger, editionId, snapshot),
      emptyLedger(),
    );

  it('gives one result for all 24 orders, worked out by hand', () => {
    const results = permutations(RETRIEVALS).map((order) =>
      JSON.stringify(leadingOf(admitAll(order))),
    );

    expect(new Set(results).size).toBe(1);
    // x: SEQUENCE 1 is history; at SEQUENCE 2, b and d agree and c disagrees with no order between them.
    expect(leadingOf(admitAll(RETRIEVALS))).toEqual([
      ['x', ['cancelled@2:2027-01-02 by c', 'confirmed@2:2027-01-02 by b+d']],
      ['y', ['confirmed@1:2026-12-29 by a+c']],
      ['z', ['confirmed@0:2027-01-07 by d']],
    ]);
  });

  it('resolves a dispute with one ordered statement, in any edition', () => {
    const resolved = admitted(
      admitAll(RETRIEVALS),
      'a',
      snapshotOf(
        statement('x', 3, 'confirmed', '2027-01-03'),
        statement('y', 1, 'confirmed', '2026-12-29'),
      ),
    );

    expect(leadingOf(resolved)[0]).toEqual(['x', ['confirmed@3:2027-01-03 by a']]);
  });

  it('orders equal sequences by LAST-MODIFIED only when both state one', () => {
    const dated = admitAll([
      ['a', snapshotOf(statement('x', 1, 'confirmed', '2026-12-21', '2026-11-01T00:00:00Z'))],
      ['b', snapshotOf(statement('x', 1, 'cancelled', '2026-12-21', '2026-11-02T00:00:00Z'))],
    ]);
    const undated = admitAll([
      ['a', snapshotOf(statement('x', 1, 'confirmed', '2026-12-21', '2026-11-01T00:00:00Z'))],
      ['b', snapshotOf(statement('x', 1, 'cancelled', '2026-12-21'))],
    ]);

    expect(leadingOf(dated)).toEqual([['x', ['cancelled@1:2026-12-21 by b']]]);
    expect(leadingOf(undated)).toEqual([
      ['x', ['cancelled@1:2026-12-21 by b', 'confirmed@1:2026-12-21 by a']],
    ]);
  });

  it('refuses an edition going below itself, and lets it fall silent', () => {
    const once = admitAll([['a', snapshotOf(statement('x', 3, 'cancelled', '2026-12-21'))]]);

    expect(
      admitRetrieval(once, 'a', snapshotOf(statement('x', 1, 'confirmed', '2026-12-21'))),
    ).toBe('revision-regressed');
    // A neighbour's older statement is history, not a regression.
    expect(
      typeof admitRetrieval(once, 'b', snapshotOf(statement('x', 1, 'confirmed', '2026-12-21'))),
    ).not.toBe('string');

    const silent = admitted(once, 'a', snapshotOf(statement('y', 1, 'confirmed', '2026-12-29')));

    // Silence changes no decision; the high-water mark of the silent entry stays.
    expect(leadingOf(silent)[0]).toEqual(['x', ['cancelled@3:2026-12-21 by a']]);
    expect(
      admitRetrieval(silent, 'a', snapshotOf(statement('x', 2, 'confirmed', '2026-12-21'))),
    ).toBe('revision-regressed');
  });

  /*
   * Closure review of revision 2, finding 2: three statements of one entry at SEQUENCE 3. The dated cancellation
   * provably precedes the dated confirmation; the undated cancellation is provably neither earlier nor later than
   * either. The leading statements are the dated confirmation and the undated cancellation — a dispute — in every
   * order, however the publications are split between editions or retrievals.
   */
  const DATED_CANCEL = statement('x', 3, 'cancelled', '2026-12-21', '2026-11-01T08:00:00Z');
  const UNDATED_CANCEL = statement('x', 3, 'cancelled', '2026-12-21');
  const DATED_CONFIRM = statement('x', 3, 'confirmed', '2026-12-21', '2026-11-02T08:00:00Z');
  const DISPUTE = ['cancelled@3:2026-12-21 by u', 'confirmed@3:2026-12-21 by p'];

  it('keeps an incomparable witness however its equals arrive: all 6 orders across editions', () => {
    const publications: [string, NormalizedEdition][] = [
      ['d', snapshotOf(DATED_CANCEL)],
      ['u', snapshotOf(UNDATED_CANCEL)],
      ['p', snapshotOf(DATED_CONFIRM)],
    ];

    for (const order of permutations(publications)) {
      expect(leadingOf(admitAll(order)), order.map(([id]) => id).join('')).toEqual([
        ['x', DISPUTE],
      ]);
    }
  });

  it('keeps it too when one edition publishes all three, refusing only what goes below itself', () => {
    const outcomes = permutations([DATED_CANCEL, UNDATED_CANCEL, DATED_CONFIRM]).map((order) =>
      order.reduce<{ ledger: SourceLedger; refused: string[] }>(
        ({ ledger, refused }, entry) => {
          const next = admitRetrieval(ledger, 'a', snapshotOf(entry));

          return typeof next === 'string'
            ? {
                ledger,
                refused: [...refused, `${entry.status}@${entry.revision.lastModified ?? '-'}`],
              }
            : { ledger: next, refused };
        },
        { ledger: emptyLedger(), refused: [] },
      ),
    );

    for (const { ledger } of outcomes) {
      expect(leadingOf(ledger)).toEqual([
        ['x', ['cancelled@3:2026-12-21 by a', 'confirmed@3:2026-12-21 by a']],
      ]);
    }

    // Only the dated cancellation can go below the edition, and only once the later dated confirmation is in.
    expect(outcomes.map(({ refused }) => refused.join(','))).toEqual([
      '',
      '',
      '',
      'cancelled@2026-11-01T08:00:00Z',
      'cancelled@2026-11-01T08:00:00Z',
      'cancelled@2026-11-01T08:00:00Z',
    ]);
  });

  it('settles the dispute with a SEQUENCE 4 statement, before or after any of the three', () => {
    const SETTLING = statement('x', 4, 'confirmed', '2026-12-22');
    const publications: [string, NormalizedEdition][] = [
      ['d', snapshotOf(DATED_CANCEL)],
      ['u', snapshotOf(UNDATED_CANCEL)],
      ['p', snapshotOf(DATED_CONFIRM)],
      ['s', snapshotOf(SETTLING)],
    ];

    for (const order of permutations(publications)) {
      expect(leadingOf(admitAll(order))).toEqual([['x', ['confirmed@4:2026-12-22 by s']]]);
    }
  });

  it('merges only the same statement at the same revision, and unions who published it', () => {
    const twice = admitAll([
      ['a', snapshotOf(UNDATED_CANCEL)],
      ['b', snapshotOf(UNDATED_CANCEL)],
    ]);
    // The same content at two incomparable revisions is two witnesses, not one: each can be superseded alone.
    const apart = admitAll([
      ['a', snapshotOf(UNDATED_CANCEL)],
      ['b', snapshotOf(DATED_CANCEL)],
    ]);

    expect(leadingOf(twice)).toEqual([['x', ['cancelled@3:2026-12-21 by a+b']]]);
    expect(leadingOf(apart)).toEqual([
      ['x', ['cancelled@3:2026-12-21 by a', 'cancelled@3:2026-12-21 by b']],
    ]);
    // Superseding the dated one leaves the undated one, which still disagrees with the confirmation.
    expect(leadingOf(admitted(apart, 'c', snapshotOf(DATED_CONFIRM)))).toEqual([
      ['x', ['cancelled@3:2026-12-21 by a', 'confirmed@3:2026-12-21 by c']],
    ]);
  });

  it('keeps every revision an edition reached when deciding a regression, in either order', () => {
    // An edition that published SEQUENCE 3 undated and SEQUENCE 3 dated 1 November has gone past both.
    for (const order of permutations([UNDATED_CANCEL, DATED_CANCEL])) {
      const reached = order.reduce(
        (ledger, entry) => admitted(ledger, 'a', snapshotOf(entry)),
        emptyLedger(),
      );

      expect(
        admitRetrieval(reached, 'a', snapshotOf(statement('x', 2, 'cancelled', '2026-12-21'))),
      ).toBe('revision-regressed');
      expect(
        admitRetrieval(
          reached,
          'a',
          snapshotOf(statement('x', 3, 'cancelled', '2026-12-21', '2026-10-31T08:00:00Z')),
        ),
      ).toBe('revision-regressed');
      expect(typeof admitRetrieval(reached, 'a', snapshotOf(UNDATED_CANCEL))).not.toBe('string');
      expect(typeof admitRetrieval(reached, 'a', snapshotOf(DATED_CONFIRM))).not.toBe('string');
    }
  });
});
