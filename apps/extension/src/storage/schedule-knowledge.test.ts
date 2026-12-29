import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { curbsideEvent, schedule } from '@/src/test/fixtures';
import { answerOf as answerOfSchedule } from '@/src/test/schedule-store';
import {
  compareEvidence,
  expire,
  join,
  type Knowledge,
  KnowledgeSchema,
  MAX_KNOWLEDGE_BYTES,
  MAX_WITNESSES,
  observe,
  project,
  remains,
  type ScheduleAnswer,
  type ScheduleEvidence,
  verdictOf,
} from './schedule-knowledge';

/**
 * The reconciliation model of revision 6 (ADR 0008), checked against an **independent reference model** written from
 * the definitions alone, over seeded random histories, and against the closure reviews' counterexamples.
 *
 * The reference does not use the module under test. It reads each distinct retrieval vector as one witness, and an
 * answer without a per-day basis as depending on every calendar it read (the fallback for a server from before
 * `meta.basis`). Then, per day: a witness's claims are what its answers stated about the day; a claim is dropped when
 * another witness read every calendar its witness read no earlier and one later — or one its witness never read; no live
 * claim is **unknown**; differing live claims are **disputed**; a witness without a live claim that read a calendar of
 * a live claim later than that claim's witness, with no speaking witness having read everything it read no earlier,
 * makes the day **unverified**; otherwise the day is **presentable** as stated. Every property below is a comparison
 * with it, or an algebraic law of `join` itself.
 *
 * Changed from revision 5: the revision 5 reference made a day unverified whenever *any* undominated witness was silent
 * about it. Revision 6 asks whether the silent witness could know the day changed — whether it read a calendar the day
 * depends on later — which is what closure review finding 4 required. Every other rule is unchanged in fallback mode.
 */
const NOW = new Date('2026-03-01T09:00:00.000Z');
const DAYS = ['2026-03-01', '2026-03-02', '2026-03-03', '2026-03-04', '2026-03-05'] as const;
const CALENDARS = ['calendar-2026', 'calendar-2027'] as const;

/** A small deterministic generator (mulberry32), so every failure names a seed that reproduces it. */
const random = (seed: number) => {
  let state = seed >>> 0;

  return (): number => {
    state = (state + 0x6d2b79f5) >>> 0;

    let t = state;

    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);

    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const at = (hour: number): string => `2026-03-01T${String(hour).padStart(2, '0')}:00:00.000Z`;

type Stated = 'paper' | 'yellow' | 'none' | 'invalid' | 'unavailable';

interface Spec {
  /** Calendar → hour of retrieval; a calendar left out was not read. */
  readonly evidence: Readonly<Partial<Record<(typeof CALENDARS)[number], number>>>;
  readonly from: number;
  readonly to: number;
  /** One per day of the range. */
  readonly stated: readonly Stated[];
}

const evidenceOf = (spec: Spec): ScheduleEvidence =>
  CALENDARS.flatMap((id) => {
    const hour = spec.evidence[id];

    return hour === undefined ? [] : [{ id, retrievedAt: at(hour) }];
  });

const answerOf = (spec: Spec): ScheduleAnswer => {
  const evidence = evidenceOf(spec);
  const base = schedule({ retrievedAt: evidence[0]?.retrievedAt ?? at(0), evidence });
  const periods = spec.stated.map((stated, index) => {
    const date = DAYS[spec.from + index] ?? '';

    return {
      from: date,
      to: date,
      state:
        stated === 'invalid'
          ? ('invalid' as const)
          : stated === 'unavailable'
            ? ('unavailable' as const)
            : ('fresh' as const),
    };
  });
  const events = spec.stated.flatMap((stated, index) => {
    const date = DAYS[spec.from + index] ?? '';

    return stated === 'paper'
      ? [curbsideEvent(date, 'paper')]
      : stated === 'yellow'
        ? [curbsideEvent(date, 'yellow_bag')]
        : [];
  });

  return { provenance: base.provenance, evidence, periods, events };
};

const generate = (next: () => number, count: number): Spec[] =>
  Array.from({ length: count }, () => {
    const evidence: Partial<Record<(typeof CALENDARS)[number], number>> = {};

    for (const id of CALENDARS) {
      if (next() < 0.8) {
        evidence[id] = Math.floor(next() * 4);
      }
    }

    if (Object.keys(evidence).length === 0) {
      evidence['calendar-2026'] = Math.floor(next() * 4);
    }

    const from = Math.floor(next() * DAYS.length);
    const to = from + Math.floor(next() * (DAYS.length - from));
    const choices: Stated[] = [
      'paper',
      'paper',
      'yellow',
      'none',
      'none',
      'invalid',
      'unavailable',
    ];

    return {
      evidence,
      from,
      to,
      stated: Array.from(
        { length: to - from + 1 },
        () => choices[Math.floor(next() * choices.length)] ?? 'none',
      ),
    };
  });

/** The reference verdict of every day, from the definitions alone. */
const reference = (specs: readonly Spec[]): Record<string, string> => {
  /** A retrieval per calendar, -1 for a calendar not read. */
  const vectorOf = (spec: Spec): number[] => CALENDARS.map((id) => spec.evidence[id] ?? -1);
  const witnesses = [...new Set(specs.map((spec) => JSON.stringify(vectorOf(spec))))].map((text) =>
    z.array(z.number()).parse(JSON.parse(text)),
  );
  const keyOf = (vector: readonly number[]) => JSON.stringify(vector);
  /** `v` read every calendar `w` read, no earlier. */
  const covers = (v: readonly number[], w: readonly number[]) =>
    w.every((was, index) => was === -1 || (v[index] ?? -1) >= was);
  /** …and one of them later, or one `w` never read. */
  const supersedes = (v: readonly number[], w: readonly number[]) =>
    covers(v, w) &&
    v.some((is, index) => is !== -1 && ((w[index] ?? -1) === -1 || is > (w[index] ?? -1)));
  const newerOn = (v: readonly number[], w: readonly number[], index: number) =>
    (v[index] ?? -1) !== -1 && (w[index] ?? -1) !== -1 && (v[index] ?? -1) > (w[index] ?? -1);

  const verdicts: Record<string, string> = {};

  for (const [index, date] of DAYS.entries()) {
    const claims = new Map<string, Set<string>>();

    for (const spec of specs) {
      const stated =
        index >= spec.from && index <= spec.to ? spec.stated[index - spec.from] : undefined;

      if (stated !== undefined && stated !== 'unavailable') {
        const key = keyOf(vectorOf(spec));

        claims.set(key, (claims.get(key) ?? new Set()).add(stated));
      }
    }

    const live = witnesses.filter(
      (witness) =>
        claims.has(keyOf(witness)) &&
        !witnesses.some((other) => other !== witness && supersedes(other, witness)),
    );
    const contents = new Set(live.flatMap((witness) => [...(claims.get(keyOf(witness)) ?? [])]));
    const blocked = live.some((witness) =>
      witnesses.some(
        (silent) =>
          !live.includes(silent) &&
          CALENDARS.some((_id, calendar) => newerOn(silent, witness, calendar)) &&
          !live.some((speaker) => covers(speaker, silent)),
      ),
    );

    verdicts[date] =
      live.length === 0
        ? 'unknown'
        : contents.size > 1
          ? 'disputed'
          : blocked
            ? 'unverified'
            : `presentable:${[...contents][0]}`;
  }

  return verdicts;
};

/** The verdict of every day as the module states it, in the reference's vocabulary. */
const verdicts = (knowledge: Knowledge | undefined): Record<string, string> =>
  Object.fromEntries(
    DAYS.map((date) => {
      const verdict = verdictOf(knowledge, date);

      if (verdict.kind !== 'presentable') {
        return [date, verdict.kind];
      }

      const { statement } = verdict;
      const stated =
        statement.state === 'invalid'
          ? 'invalid'
          : statement.events.length === 0
            ? 'none'
            : statement.events[0]?.wasteType === 'paper'
              ? 'paper'
              : 'yellow';

      return [date, `presentable:${stated}`];
    }),
  );

const fold = (answers: readonly ScheduleAnswer[], now: Date = NOW): Knowledge | undefined =>
  answers.reduce<Knowledge | undefined>(
    (known, answer) => join(known, observe(answer, now)),
    undefined,
  );

const shuffled = <Item>(items: readonly Item[], next: () => number): Item[] => {
  const pool = [...items];
  const order: Item[] = [];

  while (pool.length > 0) {
    order.push(...pool.splice(Math.floor(next() * pool.length), 1));
  }

  return order;
};

describe('the reconciliation model against the reference model', () => {
  it('agrees with the reference on every day of 400 seeded histories, whatever the arrival order', () => {
    for (let seed = 1; seed <= 400; seed += 1) {
      const next = random(seed);
      const specs = generate(next, 1 + Math.floor(next() * 5));
      const expected = reference(specs);
      const answers = specs.map(answerOf);

      for (let round = 0; round < 3; round += 1) {
        expect(verdicts(fold(shuffled(answers, next))), `seed ${seed}`).toEqual(expected);
      }
    }
  });

  it('stores the same bytes for every arrival order and repetition (commutative, idempotent)', () => {
    for (let seed = 1; seed <= 200; seed += 1) {
      const next = random(seed);
      const answers = generate(next, 2 + Math.floor(next() * 3)).map(answerOf);
      const once = JSON.stringify(fold(answers));

      expect(JSON.stringify(fold(shuffled(answers, next))), `seed ${seed}`).toBe(once);
      expect(JSON.stringify(fold([...answers, ...shuffled(answers, next)])), `seed ${seed}`).toBe(
        once,
      );
    }
  });

  it('combines partial knowledge in any grouping (associative)', () => {
    for (let seed = 1; seed <= 200; seed += 1) {
      const next = random(seed);
      const [x, y, z] = generate(next, 3).map((spec) => observe(answerOf(spec), NOW));

      expect(JSON.stringify(join(join(x, y), z)), `seed ${seed}`).toBe(
        JSON.stringify(join(x, join(y, z))),
      );
    }
  });

  it('never presents what no remaining answer stated: every presented day is the statement of an undominated answer', () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const next = random(seed);
      const specs = generate(next, 1 + Math.floor(next() * 5));
      const knowledge = fold(specs.map(answerOf));

      for (const date of DAYS) {
        const verdict = verdictOf(knowledge, date);

        if (verdict.kind === 'presentable') {
          // Every witness the statement names is one of the answers' own vectors: nothing joined, nothing invented.
          for (const index of verdict.statement.witnesses) {
            const witness = knowledge?.witnesses[index];

            expect(
              specs.some(
                (spec) =>
                  witness !== undefined &&
                  compareEvidence(evidenceOf(spec), witness.evidence) === 'equal',
              ),
              `seed ${seed}`,
            ).toBe(true);
          }
        }
      }
    }
  });

  it('is decided for every day an answer newer than all others covers, whatever came before', () => {
    for (let seed = 1; seed <= 200; seed += 1) {
      const next = random(seed);
      const specs = generate(next, 1 + Math.floor(next() * 4));
      const decisive: Spec = {
        evidence: { 'calendar-2026': 9, 'calendar-2027': 9 },
        from: 0,
        to: DAYS.length - 1,
        stated: DAYS.map((_date, index) => (index % 2 === 0 ? 'paper' : 'none')),
      };

      expect(verdicts(fold([...specs, decisive].map(answerOf))), `seed ${seed}`).toEqual(
        reference([decisive]),
      );
    }
  });

  it('never presents a day by forgetting: retention removes presentable days, never adds them', () => {
    for (let seed = 1; seed <= 200; seed += 1) {
      const next = random(seed);
      const answers = generate(next, 2 + Math.floor(next() * 4)).map(answerOf);
      // Observed a day apart, so retention forgets them one at a time.
      const knowledge = answers.reduce<Knowledge | undefined>(
        (known, answer, index) =>
          join(known, observe(answer, new Date(NOW.getTime() + index * 24 * 60 * 60 * 1000))),
        undefined,
      );
      const before = verdicts(knowledge);

      for (let day = 7; day <= 7 + answers.length; day += 1) {
        const after = verdicts(
          expire(knowledge, new Date(NOW.getTime() + day * 24 * 60 * 60 * 1000 + 1)),
        );

        for (const date of DAYS) {
          if (after[date]?.startsWith('presentable') === true) {
            expect(after[date], `seed ${seed}, day ${day}`).toBe(before[date]);
          }
        }
      }
    }
  });
});

describe('the closure review counterexamples, as knowledge', () => {
  const both = (a: number, b: number) => ({ 'calendar-2026': a, 'calendar-2027': b });

  it('finding 3: P(3,1), Q(1,3) and N(2,2) dispute the day they disagree on in all six orders', () => {
    const P: Spec = { evidence: both(3, 1), from: 0, to: 2, stated: ['paper', 'yellow', 'paper'] };
    const Q: Spec = { evidence: both(1, 3), from: 0, to: 2, stated: ['paper', 'yellow', 'paper'] };
    const N: Spec = { evidence: both(2, 2), from: 0, to: 2, stated: ['none', 'yellow', 'paper'] };
    const named = [P, Q, N].map(answerOf);
    const expected = {
      '2026-03-01': 'disputed',
      '2026-03-02': 'presentable:yellow',
      '2026-03-03': 'presentable:paper',
      '2026-03-04': 'unknown',
      '2026-03-05': 'unknown',
    };

    for (const order of [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ]) {
      expect(verdicts(fold(order.flatMap((index) => named.slice(index, index + 1))))).toEqual(
        expected,
      );
    }

    expect(reference([P, Q, N])).toEqual(expected);
  });

  it('finding 4: a collection moved twice, each answer narrow, leaves only the latest date presentable', () => {
    const A: Spec = {
      evidence: both(1, 1),
      from: 0,
      to: 4,
      stated: ['paper', 'none', 'none', 'none', 'yellow'],
    };
    const B: Spec = { evidence: both(2, 2), from: 1, to: 1, stated: ['paper'] };
    const C: Spec = { evidence: both(3, 3), from: 2, to: 2, stated: ['paper'] };
    const expected = {
      // What only the superseded answers said is gone; nothing remains that speaks for these days.
      '2026-03-01': 'unknown',
      '2026-03-02': 'unknown',
      '2026-03-03': 'presentable:paper',
      '2026-03-04': 'unknown',
      '2026-03-05': 'unknown',
    };

    for (const order of [
      [A, B, C],
      [A, C, B],
      [B, A, C],
      [B, C, A],
      [C, A, B],
      [C, B, A],
    ]) {
      expect(verdicts(fold(order.map(answerOf)))).toEqual(expected);
    }

    expect(reference([A, B, C])).toEqual(expected);

    // Revalidation: a covering answer as new as C decides every day again.
    const covering: Spec = {
      evidence: both(3, 3),
      from: 0,
      to: 4,
      stated: ['none', 'none', 'paper', 'none', 'yellow'],
    };

    expect(verdicts(fold([A, B, C, covering].map(answerOf)))).toEqual(reference([covering]));
  });

  it('two different histories reach the extension as the same bytes, so neither may be presented', () => {
    // H1: the paper on the 1st moved to the 2nd. H2: the paper on the 1st stays and a second one is added on the 2nd.
    // The API names occurrences, not series, and a narrow answer about the 2nd is the same in both.
    const wide: Spec = {
      evidence: both(1, 1),
      from: 0,
      to: 4,
      stated: ['paper', 'none', 'none', 'none', 'none'],
    };
    const narrowH1: Spec = { evidence: both(2, 2), from: 1, to: 1, stated: ['paper'] };
    const narrowH2: Spec = { evidence: both(2, 2), from: 1, to: 1, stated: ['paper'] };

    expect(JSON.stringify(answerOf(narrowH1))).toBe(JSON.stringify(answerOf(narrowH2)));
    expect(verdictOf(fold([wide, narrowH1].map(answerOf)), '2026-03-01').kind).toBe('unknown');
  });
});

describe('projection', () => {
  it('presents the oldest retrieval behind it and the per-calendar minimum of the remaining witnesses as evidence', () => {
    const P: Spec = {
      evidence: { 'calendar-2026': 3, 'calendar-2027': 1 },
      from: 0,
      to: 4,
      stated: ['paper', 'none', 'none', 'none', 'none'],
    };
    const Q: Spec = {
      evidence: { 'calendar-2026': 1, 'calendar-2027': 3 },
      from: 0,
      to: 4,
      stated: ['paper', 'none', 'none', 'none', 'none'],
    };
    const knowledge = fold([P, Q].map(answerOf));
    const projection = project(knowledge, { from: DAYS[0], to: DAYS[4] });

    expect(projection.kind).toBe('presentable');

    if (projection.kind === 'presentable') {
      expect(projection.schedule.evidence).toEqual([
        { id: 'calendar-2026', retrievedAt: at(1) },
        { id: 'calendar-2027', retrievedAt: at(1) },
      ]);

      // Never newer, for any calendar, than any witness behind it: a presentation fed back would not outrank either.
      for (const witness of knowledge?.witnesses ?? []) {
        expect(['older', 'equal', 'incomparable']).toContain(
          compareEvidence(projection.schedule.evidence, witness.evidence),
        );
        expect(compareEvidence(projection.schedule.evidence, witness.evidence)).not.toBe('newer');
      }
    }
  });

  it('withholds a range whose first day is not presentable, naming every period', () => {
    const A: Spec = {
      evidence: { 'calendar-2026': 1 },
      from: 0,
      to: 4,
      stated: ['paper', 'none', 'none', 'none', 'none'],
    };
    const B: Spec = { evidence: { 'calendar-2026': 2 }, from: 1, to: 2, stated: ['none', 'none'] };
    const projection = project(fold([A, B].map(answerOf)), { from: DAYS[0], to: DAYS[0] });

    expect(projection).toEqual({
      kind: 'withheld',
      periods: [{ from: DAYS[0], to: DAYS[0], state: 'unavailable' }],
    });
  });

  it('says whether an answer remains: superseded answers do not', () => {
    const older = answerOf({ evidence: { 'calendar-2026': 1 }, from: 0, to: 0, stated: ['paper'] });
    const newer = answerOf({ evidence: { 'calendar-2026': 2 }, from: 0, to: 0, stated: ['none'] });
    const knowledge = fold([older, newer]);

    expect(remains(knowledge, newer)).toBe(true);
    expect(remains(knowledge, older)).toBe(false);
  });
});

/**
 * Opaque witnesses: what compaction leaves (`bounds`). Changed from revision 5, whose "protection vectors" were written
 * for refused writes; revision 6 guards a refused write with the decision as stated (`schedule-tombstone`), so an opaque
 * witness now comes only from compaction, and these cases check its rules directly.
 */
describe('opaque witnesses', () => {
  const opaque = (hour: number, dates: readonly string[]): Knowledge => ({
    witnesses: [
      {
        evidence: [{ id: 'calendar-2026', retrievedAt: at(hour) }],
        observedAt: NOW.toISOString(),
        opaque: true,
      },
    ],
    days: dates.map((date) => ({
      date,
      claims: [{ witness: 0, basis: ['calendar-2026'], state: 'withheld', events: [] }],
    })),
  });
  const real = (hour: number, stated: readonly Stated[]) =>
    observe(
      answerOf({ evidence: { 'calendar-2026': hour }, from: 0, to: stated.length - 1, stated }),
      NOW,
    );

  it('supersede nothing and state nothing, so the days they spoke about are unverified', () => {
    const disk = real(1, ['paper', 'none', 'none', 'none', 'none']);
    const known = join(disk, opaque(2, ['2026-03-01', '2026-03-02']));

    expect(verdicts(known)['2026-03-01']).toBe('unverified');
    expect(verdicts(known)['2026-03-02']).toBe('unverified');
    expect(verdicts(known)['2026-03-03']).toBe('unverified');
    expect(known?.witnesses).toHaveLength(2);
  });

  it('are lifted only by a real answer strictly newer on their basis, never by an equal one', () => {
    const veiled = opaque(2, ['2026-03-01', '2026-03-02']);

    expect(verdicts(join(veiled, real(2, ['paper', 'none'])))['2026-03-01']).toBe('unverified');

    const lifted = join(veiled, real(3, ['paper', 'none']));

    expect(lifted?.witnesses).toHaveLength(1);
    expect(verdicts(lifted)['2026-03-01']).toBe('presentable:paper');
  });
});

describe('bounds', () => {
  const batchSize = 15;
  const firstSeeds = Array.from({ length: 120 / batchSize }, (_, i) => 1 + i * batchSize);

  const checkBatch = (firstSeed: number) => {
    let compacted = 0;

    for (let seed = firstSeed; seed < firstSeed + batchSize; seed += 1) {
      const next = random(10_000 + seed);
      // Mostly an antichain — (i, 12 − i) — so more than MAX_WITNESSES stay concurrent and compaction must run, each
      // answering the whole range and mostly agreeing with one truth, so a dissenter that is forgotten would show.
      const truth = DAYS.map((): Stated => (next() < 0.5 ? 'paper' : 'none'));
      const specs = generate(next, 9 + Math.floor(next() * 12)).map((spec): Spec => {
        const hour = Math.floor(next() * 13);

        return next() < 0.8
          ? {
              evidence: { 'calendar-2026': hour, 'calendar-2027': 12 - hour },
              from: 0,
              to: DAYS.length - 1,
              stated: truth.map(
                (stated): Stated => (next() < 0.9 ? stated : stated === 'paper' ? 'none' : 'paper'),
              ),
            }
          : spec;
      });
      const expected = reference(specs);
      const answers = specs.map(answerOf);

      for (let round = 0; round < 2; round += 1) {
        const order = shuffled(answers, next);
        const half = Math.floor(order.length / 2);
        // Persisted and read back between the halves, as a worker restart would.
        const stored = KnowledgeSchema.parse(
          JSON.parse(JSON.stringify(fold(order.slice(0, half)))),
        );
        const known = order
          .slice(half)
          .reduce<Knowledge | undefined>((sum, answer) => join(sum, observe(answer, NOW)), stored);

        compacted += known?.witnesses.some((witness) => witness.opaque === true) === true ? 1 : 0;
        expect(known?.witnesses.length ?? 0, `seed ${seed}`).toBeLessThanOrEqual(MAX_WITNESSES);

        for (const [date, verdict] of Object.entries(verdicts(known))) {
          if (verdict.startsWith('presentable')) {
            expect(expected[date], `seed ${seed}, ${date}`).toBe(verdict);
          }
        }
      }
    }

    // Each batch must exceed its share of 50, guaranteeing >50 overall without a shared counter.
    expect(compacted).toBeGreaterThan(50 / firstSeeds.length);
  };

  it.each(firstSeeds)(
    'never presents beyond the bound what the uncompacted reference would not, over long histories, orders and a persisted round trip (from seed %i)',
    checkBatch,
  );

  it('keeps at most MAX_WITNESSES concurrent witnesses, forgetting without presenting', () => {
    // Ten pairwise concurrent vectors: (k, 10 - k).
    const answers = Array.from({ length: 10 }, (_unused, k) =>
      answerOf({
        evidence: { 'calendar-2026': 0, 'calendar-2027': 0 },
        from: 0,
        to: 0,
        stated: [k % 2 === 0 ? 'paper' : 'none'],
      }),
    ).map((answer, k) => ({
      ...answer,
      evidence: [
        { id: 'calendar-2026', retrievedAt: `2026-03-01T${String(k).padStart(2, '0')}:00:00.000Z` },
        {
          id: 'calendar-2027',
          retrievedAt: `2026-03-01T${String(10 - k).padStart(2, '0')}:00:00.000Z`,
        },
      ],
    }));
    const knowledge = answers.reduce<Knowledge | undefined>(
      (known, answer, index) =>
        join(known, observe(answer, new Date(NOW.getTime() + index * 1000))),
      undefined,
    );

    expect(knowledge?.witnesses.length).toBe(MAX_WITNESSES);
    expect(verdictOf(knowledge, '2026-03-01').kind).not.toBe('presentable');
  });
});

/**
 * The cases revision 4 stated for `compareEvidence` and `mergeAnswer` in `schedule-cache.test.ts`, kept as behaviour of
 * the model that replaced it. Each names its revision 4 test; two outcomes changed, annotated where they did.
 */
describe('cases carried over from the revision 4 store', () => {
  const hour = (h: number) => `2026-03-01T${String(h).padStart(2, '0')}:00:00.000Z`;
  const vector = (evidence: Readonly<Record<string, number>>): ScheduleEvidence =>
    Object.entries(evidence).map(([id, h]) => ({ id, retrievedAt: hour(h) }));
  const evidenced = (
    evidence: Readonly<Record<string, number>>,
    options: Parameters<typeof schedule>[0] = {},
  ): ScheduleAnswer =>
    answerOfSchedule(
      schedule({
        ...options,
        retrievedAt: hour(Math.min(...Object.values(evidence))),
        evidence: vector(evidence),
      }),
    );
  const MARCH_10 = { events: [curbsideEvent('2026-03-10')] };
  const NOTHING = { events: [] };
  const verdict = (answers: readonly ScheduleAnswer[], date: string) =>
    verdictOf(fold(answers), date).kind;
  const presentedEvents = (answers: readonly ScheduleAnswer[], from: string, to: string) => {
    const projection = project(fold(answers), { from, to });

    return projection.kind === 'presentable' ? projection.schedule.events : undefined;
  };

  describe('compareEvidence', () => {
    it.each([
      ['newer for every shared calendar', { a: 9, b: 9 }, { a: 8, b: 8 }, 'newer'],
      ['newer for one, equal for the other', { a: 9, b: 8 }, { a: 8, b: 8 }, 'newer'],
      ['older for one, equal for the other', { a: 7, b: 8 }, { a: 8, b: 8 }, 'older'],
      ['older for every shared calendar', { a: 7, b: 7 }, { a: 8, b: 8 }, 'older'],
      ['equal, naming fewer calendars and adding none', { a: 8 }, { a: 8, b: 8 }, 'older'],
      ['equal, naming one more calendar', { a: 8, b: 8 }, { a: 8 }, 'newer'],
      ['equal everywhere', { a: 8, b: 8 }, { a: 8, b: 8 }, 'equal'],
      ['newer for one and older for the other', { a: 9, b: 7 }, { a: 8, b: 8 }, 'incomparable'],
      ['newer while naming fewer calendars', { a: 9 }, { a: 8, b: 8 }, 'incomparable'],
      ['no calendar in common', { b: 7 }, { a: 8 }, 'incomparable'],
    ] as const)('%s', (_case, incoming, stored, expected) => {
      expect(compareEvidence(vector(incoming), vector(stored))).toBe(expected);
    });

    it('compares below a millisecond', () => {
      expect(
        compareEvidence(
          [{ id: 'a', retrievedAt: '2026-03-01T08:00:00.0002Z' }],
          [{ id: 'a', retrievedAt: '2026-03-01T08:00:00.0001Z' }],
        ),
      ).toBe('newer');
    });
  });

  it('replaces on newer evidence and keeps on older, whatever either says', () => {
    expect(
      presentedEvents(
        [evidenced({ a: 8 }, MARCH_10), evidenced({ a: 9 }, NOTHING)],
        '2026-03-01',
        '2026-05-30',
      ),
    ).toEqual([]);
    expect(
      presentedEvents(
        [evidenced({ a: 8 }, MARCH_10), evidenced({ a: 7 }, NOTHING)],
        '2026-03-01',
        '2026-05-30',
      ),
    ).toEqual(MARCH_10.events);
  });

  it('prefers the answer that also read the next calendar, in either order (the November case)', () => {
    const solo = evidenced(
      { a: 8 },
      { servedRange: { from: '2026-03-10', to: '2026-03-10' }, ...MARCH_10 },
    );
    const wide = evidenced({ a: 8, b: 8 }, NOTHING);

    for (const order of [
      [solo, wide],
      [wide, solo],
    ]) {
      expect(verdict(order, '2026-03-10')).toBe('presentable');
      expect(presentedEvents(order, '2026-03-10', '2026-03-10')).toEqual([]);
    }
  });

  it('pays for the November rule in availability only: a narrower answer at an equal retrieval loses the days only it covered', () => {
    // The narrower answer may simply not have needed calendar a; the client cannot tell that from "a did not exist
    // yet", so its claims go. Documented in ADR 0008 (revision 6); never a presentation.
    const wide = evidenced(
      { a: 8, b: 8 },
      { servedRange: { from: '2026-03-01', to: '2026-03-31' }, ...MARCH_10 },
    );
    const narrower = evidenced(
      { b: 8 },
      { servedRange: { from: '2026-04-01', to: '2026-04-30' }, events: [] },
    );

    expect(verdict([narrower], '2026-04-10')).toBe('presentable');
    expect(verdict([wide, narrower], '2026-04-10')).toBe('unknown');
    expect(verdict([narrower, wide], '2026-04-10')).toBe('unknown');
    expect(verdict([wide, narrower], '2026-03-10')).toBe('presentable');
  });

  it('disputes a day incomparable answers disagree on, and presents the days before it and the days they agree on', () => {
    const answers = [
      evidenced({ a: 8, b: 8 }, { events: [curbsideEvent('2026-03-20', 'yellow_bag')] }),
      evidenced(
        { a: 9, b: 7 },
        { events: [curbsideEvent('2026-03-10'), curbsideEvent('2026-03-20', 'yellow_bag')] },
      ),
    ];
    const projection = project(fold(answers), { from: '2026-03-01', to: '2026-05-30' });

    expect(verdict(answers, '2026-03-10')).toBe('disputed');
    expect(verdict(answers, '2026-03-20')).toBe('presentable');
    expect(projection.kind === 'presentable' && projection.schedule.servedRange).toEqual({
      from: '2026-03-01',
      to: '2026-03-09',
    });
    // Revision 4 recorded the join (a 9, b 8) as the days' evidence; no vector is formed that no answer stated now.
    expect(projection.kind === 'presentable' && projection.schedule.evidence).toEqual(
      vector({ a: 8, b: 7 }),
    );
  });

  it('keeps a dispute through a replay of either side and a narrower answer', () => {
    const positive = evidenced({ a: 8 }, MARCH_10);
    const negative = evidenced({ a: 8 }, NOTHING);
    const narrow = evidenced(
      { a: 8 },
      { servedRange: { from: '2026-03-10', to: '2026-03-10' }, ...MARCH_10 },
    );

    for (const replay of [positive, negative, narrow]) {
      expect(verdict([positive, negative, replay], '2026-03-10')).toBe('disputed');
    }
  });

  // Changed expectation in revision 5 (revision 4: the day stays `disputed`). A newer retrieval asked about other days
  // supersedes both sides of the dispute, so nothing is known about the day any more: `unknown`, still not presented.
  it('lifts a dispute only with newer evidence that speaks for its day; a newer answer elsewhere leaves it unknown', () => {
    const disputed = [evidenced({ a: 8 }, MARCH_10), evidenced({ a: 8 }, NOTHING)];
    const elsewhere = evidenced(
      { a: 9 },
      { servedRange: { from: '2026-03-11', to: '2026-05-30' }, events: [] },
    );

    expect(verdict([...disputed, elsewhere], '2026-03-10')).toBe('unknown');
    expect(verdict([...disputed, evidenced({ a: 9 }, MARCH_10)], '2026-03-10')).toBe('presentable');
    expect(
      presentedEvents([...disputed, evidenced({ a: 9 }, MARCH_10)], '2026-03-01', '2026-05-30'),
    ).toEqual(MARCH_10.events);
  });

  it('reads a reused identity with another category as disagreement, not as the same collection', () => {
    const paper = curbsideEvent('2026-03-10');
    const relabelled = { ...curbsideEvent('2026-03-10', 'yellow_bag'), id: paper.id };

    expect(
      verdict(
        [evidenced({ a: 8 }, { events: [paper] }), evidenced({ a: 8 }, { events: [relabelled] })],
        '2026-03-10',
      ),
    ).toBe('disputed');
  });

  // Changed expectation in revision 5, second half (revision 4: both answers written and presented). An answer that
  // read only calendar b says nothing about what calendar a says of April, and the other read only a: each day is
  // stated by one remaining witness and not by the other, so it is unverified until an answer that read both covers it.
  it('accepts incomparable answers that agree, and leaves unverified what only one of two incomparable answers stated', () => {
    const agreeing = [evidenced({ a: 8, b: 8 }, MARCH_10), evidenced({ a: 9, b: 7 }, MARCH_10)];

    expect(verdict(agreeing, '2026-03-10')).toBe('presentable');
    expect(presentedEvents(agreeing, '2026-03-01', '2026-05-30')).toEqual(MARCH_10.events);

    const disjoint = [
      evidenced({ a: 8 }, { servedRange: { from: '2026-03-01', to: '2026-03-31' }, ...MARCH_10 }),
      evidenced({ b: 7 }, { servedRange: { from: '2026-04-01', to: '2026-05-30' }, events: [] }),
    ];

    // Changed expectation (revision 6, finding 4): neither read a calendar the other's days depend on, so neither can
    // know the other's days changed; each decides its own days. Revision 5 withheld both.
    expect(verdict(disjoint, '2026-03-10')).toBe('presentable');
    expect(verdict(disjoint, '2026-04-10')).toBe('presentable');
    // A witness that read the March answer's calendar later supersedes its claims, asked about the day or not.
    expect(
      verdict(
        [
          ...disjoint,
          evidenced(
            { a: 9 },
            { servedRange: { from: '2026-04-01', to: '2026-04-30' }, events: [] },
          ),
        ],
        '2026-03-10',
      ),
    ).toBe('unknown');
    expect(verdict([...disjoint, evidenced({ a: 9, b: 9 }, MARCH_10)], '2026-04-10')).toBe(
      'presentable',
    );
  });

  it('takes nothing from an answer older than everything recorded, even for a day nothing recorded speaks about', () => {
    const answers = [
      evidenced({ a: 8 }, { servedRange: { from: '2026-03-01', to: '2026-03-31' }, ...MARCH_10 }),
      evidenced({ a: 7 }, { servedRange: { from: '2026-06-01', to: '2026-06-30' }, events: [] }),
    ];

    expect(verdict(answers, '2026-06-10')).toBe('unknown');
    expect(presentedEvents(answers, '2026-03-01', '2026-03-31')).toEqual(MARCH_10.events);
  });

  it('decides each day after a gap on its own, so a gap does not hide what lies beyond it (finding E)', () => {
    const withGap: ScheduleAnswer = {
      ...evidenced({ a: 8 }, MARCH_10),
      periods: [
        { from: '2026-03-01', to: '2026-03-04', state: 'fresh' },
        { from: '2026-03-05', to: '2026-03-05', state: 'invalid' },
        { from: '2026-03-06', to: '2026-05-30', state: 'fresh' },
      ],
    };

    expect(presentedEvents([withGap], '2026-03-06', '2026-03-31')).toEqual(MARCH_10.events);
    expect(project(fold([withGap]), { from: '2026-03-05', to: '2026-03-05' })).toEqual({
      kind: 'withheld',
      periods: [{ from: '2026-03-05', to: '2026-03-05', state: 'invalid' }],
    });
  });

  it('presents nothing when every day is disputed', () => {
    const only = { servedRange: { from: '2026-03-10', to: '2026-03-10' } };

    expect(
      project(
        fold([
          evidenced({ a: 8 }, { ...only, ...MARCH_10 }),
          evidenced({ a: 8 }, { ...only, ...NOTHING }),
        ]),
        {
          from: '2026-03-10',
          to: '2026-03-10',
        },
      ).kind,
    ).toBe('withheld');
  });

  it('treats two schedules describing their source differently as disagreeing on every day it speaks about', () => {
    const incoming = evidenced({ a: 9, b: 7 });
    const answers = [
      evidenced({ a: 8, b: 8 }),
      { ...incoming, provenance: { ...incoming.provenance, timeZone: 'Europe/Vienna' } },
    ];

    expect(verdict(answers, '2026-03-10')).toBe('disputed');
    expect(project(fold(answers), { from: '2026-03-01', to: '2026-05-30' }).kind).toBe('withheld');
  });
});

it('bounds equal-clock payload growth without making any day eligible by eviction', () => {
  const spec = { evidence: { 'calendar-2026': 1 }, from: 0, to: 0, stated: ['paper'] } as const;
  const base = answerOf(spec);
  const x = observe(base, NOW);
  const overflow = join(
    x,
    observe(
      {
        ...base,
        events: base.events.map((e) => ({ ...e, title: 'x'.repeat(MAX_KNOWLEDGE_BYTES) })),
      },
      NOW,
    ),
  );
  expect(overflow).toBeDefined();
  expect(JSON.stringify(overflow).length).toBeLessThan(1024);
  const durable = KnowledgeSchema.parse(overflow);
  expect(verdictOf(join(durable, x), DAYS[0]).kind).not.toBe('presentable');
  const corrected = observe(answerOf({ ...spec, evidence: { 'calendar-2026': 2 } }), NOW);
  expect(verdictOf(join(corrected, durable), DAYS[0]).kind).toBe('presentable');
});

it('clears overflow for a current basis without letting an old coordinate clear its own floor', () => {
  const spec = {
    from: 0,
    to: 0,
    stated: ['paper'],
    evidence: { 'calendar-2026': 1, 'calendar-2027': 2 },
  } as const;
  const newer = answerOf(spec);
  const barrier = observe(
    {
      ...newer,
      events: newer.events.map((e) => ({ ...e, title: 'x'.repeat(MAX_KNOWLEDGE_BYTES) })),
    },
    NOW,
  );
  const date = DAYS[0];
  const current = observe(
    {
      ...newer,
      areaSnapshot: true,
      basis: [{ from: date, to: date, editions: ['calendar-2027'] }],
      evidence: evidenceOf({ ...spec, evidence: { 'calendar-2026': 1, 'calendar-2027': 3 } }),
    },
    NOW,
  );
  const recovered = join(barrier, current);
  expect(verdictOf(recovered, date).kind).toBe('presentable');
  const old = observe(answerOf({ ...spec, from: 1, to: 1, evidence: { 'calendar-2026': 2 } }), NOW);
  expect(verdictOf(join(recovered, old), DAYS[1]).kind).not.toBe('presentable');
});

describe('durable publication lifetime', () => {
  it('never renews old coverage on a fresh read of a stale response or expires the independent year', () => {
    const base = answerOf({
      from: 0,
      to: 1,
      evidence: { 'calendar-2026': 1, 'calendar-2027': 8 },
      stated: ['paper', 'yellow'],
    });
    const answer: ScheduleAnswer = {
      ...base,
      provenance: {
        ...base.provenance,
        publication: {
          version: 2,
          checks: [
            { id: CALENDARS[0], verifiedAt: '2026-02-22T09:00:00.000Z' },
            { id: CALENDARS[1], verifiedAt: at(8) },
          ],
        },
      },
      basis: CALENDARS.map((id, i) => ({ from: DAYS[i] ?? '', to: DAYS[i] ?? '', editions: [id] })),
    };
    const knowledge = KnowledgeSchema.parse(JSON.parse(JSON.stringify(observe(answer, NOW))));
    expect(verdictOf(expire(knowledge, NOW), DAYS[0]).kind).toBe('presentable');
    const later = expire(knowledge, new Date(NOW.getTime() + 1));
    expect(verdictOf(later, DAYS[0]).kind).not.toBe('presentable');
    expect(verdictOf(later, DAYS[1]).kind).toBe('presentable');
  });
});
