import { describe, expect, it } from 'vitest';
import {
  DECEMBER,
  DOWN,
  dated,
  type Entry,
  expectRangeInvariant,
  file,
  stateOn,
  world,
  X1,
  X2_LOCAL,
  X2_MOVED,
  X3_CANCELLED,
  Y,
  Z,
} from '../test/edition-world';

/**
 * Accepted source state across successive publications, at the provider boundary.
 *
 * Every sequence is one the independent closure review of Phase 3 revision 1 reproduced (`B` and `C` there), with
 * its fixture key: `x`, `y` and `z` are the operator's `UID`s; X1 is `x` on 21 December at `SEQUENCE:1`, Y the
 * packaging round on 29 December, Z paper on 7 January. Each expectation is written out by hand from the files the
 * step serves and the rules stated below — nothing is computed by the code under test.
 *
 * - **Only an ordered revision changes a decision.** A later `SEQUENCE`, or an equal one with a later
 *   `LAST-MODIFIED` on both sides. Anything else that says something different is a dispute: neither reading is
 *   served and its days are `invalid`, until an ordered statement resolves it.
 * - **Knowledge outlives evidence.** An omission, an outage or an expired retrieval never re-enables an older
 *   statement, and never turns "no longer confirmed" into "nothing scheduled".
 * - **Unrelated entries are not matched by content.** A cancellation of one `UID` and a confirmation of the same
 *   collection under another is a conflict, never a silent veto.
 * - **A day takes the state of every edition that decides it**, so a decision held by a calendar that cannot be
 *   read right now is reported as such rather than as fresh.
 */

describe('decision properties are stated once, in the entry itself', () => {
  it.each([
    ['two STATUS:CANCELLED lines', ['STATUS:CANCELLED', 'STATUS:CANCELLED']],
    ['CONFIRMED, then CANCELLED', ['STATUS:CONFIRMED', 'STATUS:CANCELLED']],
    ['CANCELLED, then CONFIRMED', ['STATUS:CANCELLED', 'STATUS:CONFIRMED']],
    ['two SEQUENCE lines', ['SEQUENCE:1', 'SEQUENCE:4']],
    [
      'two LAST-MODIFIED lines',
      ['LAST-MODIFIED:20261101T000000Z', 'LAST-MODIFIED:20261102T000000Z'],
    ],
    ['two SUMMARY lines', ['SUMMARY:Packaging']],
    ['a LAST-MODIFIED that is not a UTC instant', ['LAST-MODIFIED:20261101T000000']],
  ])('refuses the edition for %s, and keeps the neighbouring year usable', async (_case, extra) => {
    const w = world({
      old: file({ uid: 'x', date: '2026-12-21', extra }, Y),
      new: file(Z),
    });
    const result = await w.read();

    expect(dated(result)).toEqual(['2027-01-07 paper']);
    expect(stateOn(result, '2026-12-21')).toBe('invalid');
    expect(stateOn(result, '2026-12-29')).toBe('invalid');
    expect(stateOn(result, '2027-01-07')).toBe('fresh');
  });

  it('still removes a collection that one STATUS:CANCELLED names', async () => {
    const w = world({ old: file(X3_CANCELLED, Y), new: file(Z) });

    expect(dated(await w.read())).toEqual(['2026-12-29 yellow_bag', '2027-01-07 paper']);
  });
});

describe('a cancellation is undone only by an ordered reinstatement', () => {
  it.each([
    [
      'an equal SEQUENCE without a later LAST-MODIFIED',
      X3_CANCELLED,
      { uid: 'x', date: '2026-12-21', sequence: 3, status: 'CONFIRMED' } satisfies Entry,
    ],
    [
      'no SEQUENCE on either side',
      { uid: 'x', date: '2026-12-21', status: 'CANCELLED' } satisfies Entry,
      { uid: 'x', date: '2026-12-21', status: 'CONFIRMED' } satisfies Entry,
    ],
    [
      'a dated cancellation and an undated confirmation',
      {
        uid: 'x',
        date: '2026-12-21',
        sequence: 1,
        lastModified: '20261102T120000Z',
        status: 'CANCELLED',
      } satisfies Entry,
      { uid: 'x', date: '2026-12-21', sequence: 1, status: 'CONFIRMED' } satisfies Entry,
    ],
  ])('withholds the collection and reports its day for %s', async (_case, cancelled, confirmed) => {
    const w = world({ old: file(cancelled, Y), new: file(Z) });

    expect(dated(await w.read())).toEqual(['2026-12-29 yellow_bag', '2027-01-07 paper']);

    w.later();
    w.publish({ old: file(confirmed, Y) });

    const result = await w.read();

    expect(dated(result)).toEqual(['2026-12-29 yellow_bag', '2027-01-07 paper']);
    expect(stateOn(result, '2026-12-21')).toBe('invalid');
    expect(stateOn(result, '2026-12-29')).toBe('fresh');
    expect(stateOn(result, '2027-01-07')).toBe('fresh');
    await expectRangeInvariant(w);
  });

  it('is the same dispute whichever order the file lists its entries in', async () => {
    const w = world({ old: file(Y, X3_CANCELLED), new: file(Z) });

    await w.read();
    w.later();
    w.publish({ old: file({ uid: 'x', date: '2026-12-21', sequence: 3 }, Y) });

    expect(stateOn(await w.read(), '2026-12-21')).toBe('invalid');
  });

  it('restores the collection on a genuinely newer confirmation, and clears the dispute', async () => {
    const w = world({ old: file(X3_CANCELLED, Y), new: file(Z) });

    await w.read();
    w.later();
    w.publish({ old: file({ uid: 'x', date: '2026-12-21', sequence: 3 }, Y) });
    await w.read();
    w.later();
    w.publish({ old: file({ uid: 'x', date: '2026-12-21', sequence: 4 }, Y) });

    const result = await w.read();

    expect(dated(result)).toEqual([
      '2026-12-21 paper',
      '2026-12-29 yellow_bag',
      '2027-01-07 paper',
    ]);
    expect(result.periods.every((period) => period.state === 'fresh')).toBe(true);
    await expectRangeInvariant(w);
  });

  it('keeps repeated identical cancellations quiet: no dispute, no collection', async () => {
    const w = world({ old: file(X3_CANCELLED, Y), new: file(Z) });

    for (let step = 0; step < 4; step += 1) {
      const result = await w.read();

      expect(dated(result)).toEqual(['2026-12-29 yellow_bag', '2027-01-07 paper']);
      expect(result.periods.every((period) => period.state === 'fresh')).toBe(true);
      w.later();
    }
  });
});

describe('omission and expiry never undo an accepted correction', () => {
  it('row 1: a move into the next year, then omitted there, does not bring back the old date', async () => {
    const w = world({ old: file(X1, Y), new: file(X2_MOVED, Z) });

    expect(dated(await w.read())).toEqual([
      '2026-12-29 yellow_bag',
      '2027-01-02 paper',
      '2027-01-07 paper',
    ]);

    w.later();
    w.publish({ new: file(Z) });

    const result = await w.read();

    expect(dated(result)).toEqual(['2026-12-29 yellow_bag', '2027-01-07 paper']);
    expect(stateOn(result, '2026-12-21')).toBe('fresh');
    expect(stateOn(result, '2027-01-02')).toBe('invalid');
    expect(dated(await w.read(DECEMBER))).toEqual(['2026-12-29 yellow_bag']);
    await expectRangeInvariant(w);

    w.later();
    w.publish({ new: file(X2_MOVED, Z) });

    const recovered = await w.read();

    expect(dated(recovered)).toEqual([
      '2026-12-29 yellow_bag',
      '2027-01-02 paper',
      '2027-01-07 paper',
    ]);
    expect(recovered.periods.every((period) => period.state === 'fresh')).toBe(true);
  });

  it('row 2: a cancellation outlives the outage of the calendar that published it', async () => {
    const w = world({ old: file(X1, Y), new: file(X3_CANCELLED, Z) });

    expect(dated(await w.read())).toEqual(['2026-12-29 yellow_bag', '2027-01-07 paper']);

    w.publish({ new: DOWN });

    for (const hours of [7, 168]) {
      w.at(hours);

      const result = await w.read();

      expect(dated(result)).toEqual(['2026-12-29 yellow_bag', '2027-01-07 paper']);
      // Decided by the retained cancellation: as old as that calendar's last retrieval, not fresh.
      expect(stateOn(result, '2026-12-21')).toBe('stale');
      expect(stateOn(result, '2026-12-29')).toBe('fresh');
      expect(result.freshness).toBe('stale');
    }

    w.at(169);

    const expired = await w.read();

    // Past the stale limit the cancellation still withholds X1; the day it decides can no longer be vouched for.
    expect(dated(expired)).toEqual(['2026-12-29 yellow_bag']);
    expect(stateOn(expired, '2026-12-21')).toBe('unavailable');
    expect(stateOn(expired, '2026-12-29')).toBe('fresh');
    expect(stateOn(expired, '2027-01-07')).toBe('unavailable');
    await expectRangeInvariant(w);
  });

  it('row 3: an ordered move of the same entry resolves its earlier omission', async () => {
    const w = world({ old: file(X1, Y), new: file(Z) });

    await w.read();
    w.later();
    w.publish({ old: file(Y) });

    const omitted = await w.read();

    expect(stateOn(omitted, '2026-12-21')).toBe('invalid');

    w.later();
    w.publish({ old: file(X2_LOCAL, Y) });

    const moved = await w.read();

    expect(dated(moved)).toEqual(['2026-12-22 paper', '2026-12-29 yellow_bag', '2027-01-07 paper']);
    expect(moved.periods.every((period) => period.state === 'fresh')).toBe(true);
    await expectRangeInvariant(w);
  });

  it('row 4: silence stays distinguishable from deletion, however long it lasts', async () => {
    const w = world({ old: file(X1, Y), new: file(Z) });

    await w.read();
    w.publish({ old: file(Y) });

    for (const hours of [7, 168, 169, 180]) {
      w.at(hours);

      const result = await w.read();

      expect(dated(result)).toEqual(['2026-12-29 yellow_bag', '2027-01-07 paper']);
      expect(stateOn(result, '2026-12-21')).toBe('invalid');
      expect(stateOn(result, '2026-12-29')).toBe('fresh');
    }

    await expectRangeInvariant(w);
  });

  it('row 5: a cancellation and the same collection under a new UID are a conflict, not a veto', async () => {
    const X4: Entry = { uid: 'x4', date: '2026-12-21', sequence: 9 };
    const Y4: Entry = { uid: 'y4', date: '2026-12-29', summary: 'Packaging' };
    const w = world({ old: file(X3_CANCELLED, Y), new: file(Z) });

    await w.read();
    w.publish({ old: file(X4, Y4) });

    for (const hours of [7, 180]) {
      w.at(hours);

      const result = await w.read();

      expect(dated(result)).toEqual(['2026-12-29 yellow_bag', '2027-01-07 paper']);
      expect(stateOn(result, '2026-12-21')).toBe('invalid');
      expect(stateOn(result, '2026-12-29')).toBe('fresh');
    }

    await expectRangeInvariant(w);

    // Recovery through the entry that was cancelled: a newer confirmation of `x` agrees with `x4`.
    w.later();
    w.publish({ old: file({ uid: 'x', date: '2026-12-21', sequence: 4 }, X4, Y4) });

    const resolved = await w.read();

    expect(dated(resolved)).toEqual([
      '2026-12-21 paper',
      '2026-12-29 yellow_bag',
      '2027-01-07 paper',
    ]);
    expect(resolved.periods.every((period) => period.state === 'fresh')).toBe(true);
  });

  it('row 5, other recovery: cancelling the new entry as well settles the day as nothing scheduled', async () => {
    const w = world({ old: file(X3_CANCELLED, Y), new: file(Z) });

    await w.read();
    w.later();
    w.publish({ old: file({ uid: 'x4', date: '2026-12-21', sequence: 9 }, Y) });
    await w.read();
    w.later();
    w.publish({
      old: file({ uid: 'x4', date: '2026-12-21', sequence: 10, status: 'CANCELLED' }, Y),
    });

    const result = await w.read();

    expect(dated(result)).toEqual(['2026-12-29 yellow_bag', '2027-01-07 paper']);
    expect(result.periods.every((period) => period.state === 'fresh')).toBe(true);
  });
});

describe('the remaining lifecycle transitions', () => {
  it('active, cancelled, omitted: stays cancelled and its day stays answered', async () => {
    const w = world({ old: file(X1, Y), new: file(Z) });

    await w.read();
    w.later();
    w.publish({ old: file(X3_CANCELLED, Y) });
    await w.read();
    w.later();
    w.publish({ old: file(Y) });

    const result = await w.read();

    expect(dated(result)).toEqual(['2026-12-29 yellow_bag', '2027-01-07 paper']);
    expect(result.periods.every((period) => period.state === 'fresh')).toBe(true);
  });

  it('active, corrected, omitted: the corrected day is withheld, the old one is not restored', async () => {
    const w = world({ old: file(X1, Y), new: file(Z) });

    await w.read();
    w.later();
    w.publish({ old: file(X2_LOCAL, Y) });
    await w.read();
    w.later();
    w.publish({ old: file(Y) });

    const result = await w.read();

    expect(dated(result)).toEqual(['2026-12-29 yellow_bag', '2027-01-07 paper']);
    expect(stateOn(result, '2026-12-22')).toBe('invalid');
    expect(stateOn(result, '2026-12-21')).toBe('fresh');
    await expectRangeInvariant(w);
  });

  it('cancelled, then an older confirmation in the same calendar: refused, the retained state served stale', async () => {
    const w = world({ old: file(X3_CANCELLED, Y), new: file(Z) });

    await w.read();
    w.later();
    w.publish({ old: file(X1, Y) });

    const result = await w.read();

    expect(dated(result)).toEqual(['2026-12-29 yellow_bag', '2027-01-07 paper']);
    expect(stateOn(result, '2026-12-29')).toBe('stale');
  });

  it('cancelled in one calendar, older confirmation in the other: the cancellation wins', async () => {
    const w = world({ old: file(X1, Y), new: file(X3_CANCELLED, Z) });
    const result = await w.read();

    expect(dated(result)).toEqual(['2026-12-29 yellow_bag', '2027-01-07 paper']);
    expect(result.periods.every((period) => period.state === 'fresh')).toBe(true);
  });

  it('corrected, expired, then replayed: the replay is refused and nothing old comes back', async () => {
    const w = world({ old: file(X1, Y), new: file(Z) });

    await w.read();
    w.later();
    w.publish({ old: file(X2_LOCAL, Y) });
    await w.read();
    w.publish({ old: DOWN });
    w.at(7 + 7 + 200);
    w.publish({ old: file(X1, Y) });

    const result = await w.read();

    expect(dated(result).filter((event) => event.startsWith('2026-12'))).toEqual([]);
    expect(stateOn(result, '2026-12-21')).not.toMatch(/fresh|stale/);
    expect(stateOn(result, '2026-12-22')).not.toMatch(/fresh|stale/);
  });

  it('several incomplete refreshes and an outage keep the omission open, and a confirmation closes it', async () => {
    const w = world({ old: file(X1, Y), new: file(Z) });

    await w.read();

    for (const next of [file(Y), file(Y), DOWN, file(Y)]) {
      w.later();
      w.publish({ old: next });

      const result = await w.read();

      expect(dated(result)).toEqual(['2026-12-29 yellow_bag', '2027-01-07 paper']);
      expect(stateOn(result, '2026-12-21')).toBe('invalid');
    }

    w.later();
    w.publish({ old: file(X1, Y) });

    const recovered = await w.read();

    expect(dated(recovered)).toEqual([
      '2026-12-21 paper',
      '2026-12-29 yellow_bag',
      '2027-01-07 paper',
    ]);
    expect(recovered.periods.every((period) => period.state === 'fresh')).toBe(true);
  });
});

describe('a day is as fresh as the evidence that decides it', () => {
  it('a day decided by another calendar is stale when that calendar is', async () => {
    const X1_NOV: Entry = { uid: 'x', date: '2026-11-30', sequence: 1 };
    const w = world({ old: file(X1_NOV, Y), new: file(X2_MOVED, Z) });
    const range = { from: '2026-11-29', to: '2027-02-26' };

    expect(dated(await w.read(range))).not.toContain('2026-11-30 paper');

    w.later();
    w.publish({ new: DOWN });

    const single = await w.read({ from: '2026-11-30', to: '2026-11-30' });

    expect(dated(single)).toEqual([]);
    expect(stateOn(single, '2026-11-30')).toBe('stale');
    expect(single.freshness).toBe('stale');
    expect(single.evidence.map((evidence) => evidence.editionId)).toContain('new');
    expect(single.retrievedAt).toBe('2026-12-02T09:00:00.000Z');
  });

  it('a collection a stale calendar publishes beyond its year makes only that day stale', async () => {
    const X2_SPILL: Entry = { uid: 'x', date: '2027-01-02', sequence: 2 };
    const w = world({ old: file(X2_SPILL, Y), new: file(Z) });
    const january = { from: '2027-01-01', to: '2027-01-31' };

    await w.read();
    w.later();
    w.publish({ old: DOWN });

    const result = await w.read(january);

    expect(dated(result)).toEqual(['2027-01-02 paper', '2027-01-07 paper']);
    expect(stateOn(result, '2027-01-02')).toBe('stale');
    expect(stateOn(result, '2027-01-07')).toBe('fresh');
    expect(result.freshness).toBe('stale');
  });
});
