import { describe, expect, it } from 'vitest';
import {
  DECEMBER,
  DOWN,
  dated,
  file,
  type Read,
  type Reply,
  stateOn,
  WIDE,
  world,
  X1,
  X2_MOVED,
  X3_CANCELLED,
  Y,
  Z,
} from '../test/edition-world';

/**
 * Every three-step publication history over a small alphabet, checked against an independent reference model.
 *
 * Each step publishes one of three 2026 files and one of three 2027 answers, moves the clock and reads:
 *
 * | 2026 file      | meaning                              | 2027 answer     | meaning                              |
 * | -------------- | ------------------------------------ | --------------- | ------------------------------------ |
 * | `A` X1, Y      | `x` on 21 December, `SEQUENCE:1`     | `P` Z           | `x` absent                           |
 * | `B` Y          | `x` absent                           | `Q` X2, Z       | `x` moved to 2 January, `SEQUENCE:2` |
 * | `C` X3, Y      | `x` cancelled, `SEQUENCE:3`          | `D` 503         | not readable                         |
 *
 * 9³ = 729 histories, each run twice: with 7 hours between steps (every retained retrieval within the 168-hour
 * stale limit) and with 169 hours (none). The model below is written from the rules, not from the reader: it keeps
 * only the highest `SEQUENCE` of `x` that was accepted, each edition's last accepted file and when it was accepted,
 * and the one refusal the rules require — a file stating `x` below a `SEQUENCE` the same calendar already
 * published. From that it says exactly which collections must be served and how fresh their days must be.
 *
 * The properties, at every step of every history:
 *
 * 1. **Safety.** The 21 December collection is served only while `SEQUENCE:1` is the newest accepted statement and
 *    the 2026 file in use states it; 2 January only while `SEQUENCE:2` is newest and the 2027 file in use states it.
 * 2. **Availability.** Y and Z are served whenever their calendar is usable, and their days are exactly as fresh as
 *    that calendar's last accepted retrieval.
 * 3. **No silent deletion.** When the newest accepted statement of `x` confirms a day and that day is not served,
 *    the day is never `fresh`.
 * 4. **Range invariance.** Every sentinel day read alone, and December read alone, agree with the wide answer.
 */

type OldFile = 'A' | 'B' | 'C';
type NewAnswer = 'P' | 'Q' | 'D';
type Step = readonly [OldFile, NewAnswer];

const OLD_FILES: Record<OldFile, Reply> = { A: file(X1, Y), B: file(Y), C: file(X3_CANCELLED, Y) };
const NEW_ANSWERS: Record<NewAnswer, Reply> = { P: file(Z), Q: file(X2_MOVED, Z), D: DOWN };
/** The `SEQUENCE` of `x` each file states, if it states `x`. */
const X_SEQUENCE: Record<OldFile | NewAnswer, number | undefined> = {
  A: 1,
  B: undefined,
  C: 3,
  P: undefined,
  Q: 2,
  D: undefined,
};

const STALE_LIMIT_HOURS = 168;

const STEPS: Step[] = (['A', 'B', 'C'] as const).flatMap((old) =>
  (['P', 'Q', 'D'] as const).map((next) => [old, next] as const),
);
const HISTORIES: Step[][] = STEPS.flatMap((first) =>
  STEPS.flatMap((second) => STEPS.map((third) => [first, second, third])),
);

const SENTINELS = [
  '2026-12-21',
  '2026-12-22',
  '2026-12-29',
  '2026-12-31',
  '2027-01-01',
  '2027-01-02',
  '2027-01-07',
];

type DayState = 'fresh' | 'stale' | 'unavailable' | 'invalid';

const isUsable = (state: DayState) => state === 'fresh' || state === 'stale';

interface Edition<Name> {
  /** The last file this calendar had accepted, and when. */
  accepted?: { readonly name: Name; readonly atHours: number };
  /** The highest `SEQUENCE` of `x` this calendar ever had accepted. */
  highWater: number;
}

/** The reference model: what the rules say, kept separately from the code under test. */
const model = () => {
  const old: Edition<OldFile> = { highWater: 0 };
  const next: Edition<Exclude<NewAnswer, 'D'>> = { highWater: 0 };
  let newest = 0;
  let nowHours = 0;

  /**
   * A calendar read and accepted now is fresh. Otherwise its last accepted file serves, stale, within the limit.
   * Past it — or with nothing accepted — the day says why: a calendar that was read and refused is `invalid`, one
   * that could not be read is `unavailable`.
   */
  const stateOf = (edition: Edition<string>, read: 'accepted' | 'refused' | 'failed'): DayState => {
    if (read === 'accepted') {
      return 'fresh';
    }

    if (
      edition.accepted !== undefined &&
      nowHours - edition.accepted.atHours <= STALE_LIMIT_HOURS
    ) {
      return 'stale';
    }

    return read === 'refused' ? 'invalid' : 'unavailable';
  };

  return {
    step([oldFile, newAnswer]: Step, atHours: number) {
      nowHours = atHours;

      const oldSequence = X_SEQUENCE[oldFile];
      const oldAccepted = oldSequence === undefined || oldSequence >= old.highWater;

      if (oldAccepted) {
        old.accepted = { name: oldFile, atHours };
        old.highWater = Math.max(old.highWater, oldSequence ?? 0);
        newest = Math.max(newest, oldSequence ?? 0);
      }

      const newAccepted = newAnswer !== 'D';

      if (newAccepted) {
        const newSequence = X_SEQUENCE[newAnswer];

        next.accepted = { name: newAnswer, atHours };
        next.highWater = Math.max(next.highWater, newSequence ?? 0);
        newest = Math.max(newest, newSequence ?? 0);
      }

      const oldState = stateOf(old, oldAccepted ? 'accepted' : 'refused');
      const newState = stateOf(next, newAccepted ? 'accepted' : 'failed');
      const oldInUse = isUsable(oldState) ? old.accepted?.name : undefined;
      const newInUse = isUsable(newState) ? next.accepted?.name : undefined;

      return {
        oldState,
        newState,
        servesDecember21: newest === 1 && oldInUse === 'A',
        servesJanuary2: newest === 2 && newInUse === 'Q',
        /** The day the newest accepted statement of `x` confirms, if it confirms one. */
        confirmedDay: newest === 1 ? '2026-12-21' : newest === 2 ? '2027-01-02' : undefined,
      };
    },
  };
};

const expectAgreesWithWide = (wide: Read, part: Read, days: readonly string[]) => {
  for (const day of days) {
    expect({
      day,
      events: dated(part).filter((event) => event.startsWith(day)),
      state: stateOn(part, day),
    }).toEqual({
      day,
      events: dated(wide).filter((event) => event.startsWith(day)),
      state: stateOn(wide, day),
    });
  }
};

const DECEMBER_SENTINELS = SENTINELS.filter((day) => day <= DECEMBER.to);

describe.each([
  ['7 hours', 7],
  ['169 hours', 169],
])('every three-step history, %s apart', (_gap, gapHours) => {
  it.each(
    HISTORIES.map(
      (history) => [history.map((step) => step.join('')).join(' → '), history] as const,
    ),
  )('%s', async (_name, history) => {
    const reference = model();
    const w = world({ old: DOWN, new: DOWN });

    for (const [index, step] of history.entries()) {
      const atHours = index * gapHours;

      w.publish({ old: OLD_FILES[step[0]], new: NEW_ANSWERS[step[1]] });
      w.at(atHours);

      const expected = reference.step(step, atHours);
      const wide = await w.read(WIDE);
      const served = dated(wide);
      const where = { step: index, history: history.map((s) => s.join('')).join(' ') };

      // 1. Safety and positive recovery, as an exact statement about the two dates `x` can take.
      expect({ ...where, december21: served.includes('2026-12-21 paper') }).toEqual({
        ...where,
        december21: expected.servesDecember21,
      });
      expect({ ...where, january2: served.includes('2027-01-02 paper') }).toEqual({
        ...where,
        january2: expected.servesJanuary2,
      });

      // 2. Availability of the entries nothing disputes.
      expect({
        ...where,
        y: served.includes('2026-12-29 yellow_bag'),
        december29: stateOn(wide, '2026-12-29'),
        z: served.includes('2027-01-07 paper'),
        january7: stateOn(wide, '2027-01-07'),
      }).toEqual({
        ...where,
        y: isUsable(expected.oldState),
        december29: expected.oldState,
        z: isUsable(expected.newState),
        january7: expected.newState,
      });

      // 3. No silent deletion of the newest confirmed day.
      if (
        expected.confirmedDay !== undefined &&
        !served.some((event) => event.startsWith(expected.confirmedDay ?? ''))
      ) {
        expect({ ...where, state: stateOn(wide, expected.confirmedDay) }).not.toEqual({
          ...where,
          state: 'fresh',
        });
      }

      // A served `x` is never on a day the answer cannot vouch for.
      for (const day of ['2026-12-21', '2027-01-02']) {
        if (served.some((event) => event.startsWith(day))) {
          expect(['fresh', 'stale']).toContain(stateOn(wide, day));
        }
      }

      // 4. Range invariance: each sentinel day alone, then December alone.
      for (const day of SENTINELS) {
        expectAgreesWithWide(wide, await w.read({ from: day, to: day }), [day]);
      }

      expectAgreesWithWide(wide, await w.read(DECEMBER), DECEMBER_SENTINELS);
    }
  });
});

describe('the bounded model is a meaningful one', () => {
  it('reaches every outcome it describes', () => {
    const seen = new Set<string>();

    for (const gapHours of [7, 169]) {
      for (const history of HISTORIES) {
        const reference = model();

        for (const [index, step] of history.entries()) {
          const expected = reference.step(step, index * gapHours);

          seen.add(`old:${expected.oldState}`);
          seen.add(`new:${expected.newState}`);
          seen.add(`dec21:${expected.servesDecember21}`);
          seen.add(`jan2:${expected.servesJanuary2}`);
          seen.add(`confirmed:${expected.confirmedDay ?? 'none'}`);
        }
      }
    }

    expect([...seen].toSorted()).toEqual([
      'confirmed:2026-12-21',
      'confirmed:2027-01-02',
      'confirmed:none',
      'dec21:false',
      'dec21:true',
      'jan2:false',
      'jan2:true',
      'new:fresh',
      'new:stale',
      'new:unavailable',
      'old:fresh',
      'old:invalid',
      'old:stale',
    ]);
  });
});
