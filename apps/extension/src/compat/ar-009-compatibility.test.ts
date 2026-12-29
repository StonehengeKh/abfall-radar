import {
  type HouseholdCollectionRules,
  type HouseholdRuleEdition,
  legacyHouseholdProjection,
} from '@abfall-radar/domain';
import { householdCollectionsIn as current } from '@abfall-radar/schedule-format';
import { describe, expect, it } from 'vitest';
import { householdCollectionsIn as frozen } from './ar-009-household-calculator';

/**
 * What an installed AR-009 client actually computes from this backend's v1 response.
 *
 * The compatibility proof that matters. An AR-009 response validator accepting the body only says the
 * old client can parse it; whether the **dates** it then puts on somebody's screen, and the reminders
 * it sends the evening before, are dates this backend stands behind is a different question, and the
 * only way to answer it is to run the old algorithm.
 *
 * The governing rule, asserted below for every weekday and every source state: an old client's output
 * may be **narrower** than the updated calculation's, and may never contain a date or a bin the
 * updated calculation does not.
 */
const source = {
  name: 'Kommunaler Servicebetrieb',
  attribution: 'Kommunaler Servicebetrieb, Koblenz',
  landingPageUrl: 'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine/',
  replacementsSourceUrl: 'https://servicebetrieb.koblenz.de/downloads/f-2026.jpg',
  parityRuleSourceUrl: 'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine/',
  timeZone: 'Europe/Berlin',
} as const;

/**
 * The real transcribed shape of the two published editions.
 *
 * Both tables declare authority over 2026-12-26, which is the overlap the projection has to respect,
 * and the arriving table is the only document that describes the week straddling New Year.
 */
const outgoing: HouseholdRuleEdition = {
  editionId: 'koblenz-2026',
  weekYear: 2026,
  coverage: { from: '2026-01-01', to: '2027-01-03' },
  replacementAuthority: { from: '2025-12-27', to: '2026-12-26' },
  parity: { even: 'bio', odd: 'residual' },
  replacements: [
    { nominalDate: '2026-01-01', actualDate: '2026-01-02', reason: 'Neujahr' },
    { nominalDate: '2026-01-02', actualDate: '2026-01-03', reason: 'Neujahr' },
    { nominalDate: '2026-12-21', actualDate: '2026-12-19', reason: 'Weihnachten I' },
    { nominalDate: '2026-12-22', actualDate: '2026-12-21', reason: 'Weihnachten I' },
    { nominalDate: '2026-12-23', actualDate: '2026-12-22', reason: 'Weihnachten I' },
    { nominalDate: '2026-12-24', actualDate: '2026-12-23', reason: 'Weihnachten I' },
    { nominalDate: '2026-12-25', actualDate: '2026-12-24', reason: 'Weihnachten I' },
  ],
  source,
  revision: '2026.2',
  announcementsReviewedThrough: '2026-09-23',
  checks: { table: 'verified', parityRule: 'verified', tableLink: 'verified' },
  verification: 'verified',
};

const arriving: HouseholdRuleEdition = {
  ...outgoing,
  editionId: 'koblenz-2027',
  weekYear: 2027,
  coverage: { from: '2027-01-04', to: '2027-12-26' },
  replacementAuthority: { from: '2026-12-26', to: '2027-12-26' },
  parity: { even: 'residual', odd: 'bio' },
  replacements: [{ nominalDate: '2027-01-01', actualDate: '2027-01-02', reason: 'Neujahr' }],
  revision: '2027.1',
};

const rulesOf = (...editions: readonly HouseholdRuleEdition[]): HouseholdCollectionRules => ({
  providerId: 'koblenz-servicebetrieb',
  cityId: 'koblenz',
  editions: [...editions],
  checkedAt: '2026-12-18T08:00:00.000Z',
});

const household = (weekday: 1 | 2 | 3 | 4 | 5 | 6 | 7) =>
  ({
    providerId: 'koblenz-servicebetrieb',
    serviceAreaId: 'koblenz-stadtmitte',
    weekday,
  }) as const;

const AS_OF = new Date('2026-12-25T12:00:00.000Z');

/** The dates an AR-009 client puts on screen, through its own gate and its own algorithm. */
const legacyDates = (
  rules: HouseholdCollectionRules,
  weekday: 1 | 2 | 3 | 4 | 5 | 6 | 7,
  range: { from: string; to: string },
  asOf: Date = AS_OF,
): string[] => {
  const projected = legacyHouseholdProjection(rules, asOf);

  if (projected.coverage === undefined || projected.parity === undefined) {
    // The response is unusable to an AR-009 client, which reports the rules unavailable.
    return [];
  }

  // `use-household.ts` at 20a1b89: `state.rules.verification !== 'changed' ? schedule : null`.
  if (projected.verification === 'changed') {
    return [];
  }

  return frozen(
    {
      providerId: projected.providerId,
      cityId: projected.cityId,
      coverage: projected.coverage,
      parity: projected.parity,
      replacements: projected.replacements ?? [],
      source: projected.source ?? { timeZone: 'UTC' },
      verification: projected.verification ?? 'unverified',
    },
    household(weekday),
    range,
  ).collections.map((collection) => `${collection.date}:${collection.type}`);
};

/** The dates this backend stands behind, from the same evidence and the same settings. */
const currentDates = (
  rules: HouseholdCollectionRules,
  weekday: 1 | 2 | 3 | 4 | 5 | 6 | 7,
  range: { from: string; to: string },
): string[] =>
  current(rules, { ...household(weekday), profile: 'both' }, range).collections.map(
    (collection) => `${collection.date}:${collection.type}`,
  );

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;

/** Each source state, named, with the evidence it stands for. */
const STATES: readonly (readonly [string, HouseholdCollectionRules])[] = [
  ['both tables verified', rulesOf(outgoing, arriving)],
  ['the arriving table changed', rulesOf(outgoing, { ...arriving, verification: 'changed' })],
  [
    'the arriving table unavailable',
    rulesOf(outgoing, { ...arriving, verification: 'unverified' }),
  ],
  ['the outgoing table changed', rulesOf({ ...outgoing, verification: 'changed' }, arriving)],
  [
    'the outgoing table unavailable',
    rulesOf({ ...outgoing, verification: 'unverified' }, arriving),
  ],
  ['the arriving table missing entirely', rulesOf(outgoing)],
  ['the outgoing table missing entirely', rulesOf(arriving)],
  [
    'the two tables disagreeing about the overlapping day',
    rulesOf(outgoing, {
      ...arriving,
      replacements: [
        ...arriving.replacements,
        { nominalDate: '2026-12-26', actualDate: '2026-12-27', reason: 'Weihnachten' },
      ],
    }),
  ],
];

describe('what an installed AR-009 client computes from a v1 response', () => {
  describe.each(STATES)('with %s', (_label, rules) => {
    it.each(WEEKDAYS)(
      'gives a weekday-%i household nothing the current calculation does not',
      (weekday) => {
        const range = { from: '2025-12-01', to: '2027-12-31' };
        const legacy = legacyDates(rules, weekday, range);
        const authoritative = new Set(currentDates(rules, weekday, range));
        const unsupported = legacy.filter((entry) => !authoritative.has(entry));

        expect(unsupported).toEqual([]);
      },
    );

    it.each(WEEKDAYS)('never reminds a weekday-%i household of an unsupported day', (weekday) => {
      // A reminder asks one day at a time, which is the narrowest and least forgiving shape.
      const days = [
        '2026-12-19',
        '2026-12-24',
        '2026-12-26',
        '2026-12-28',
        '2027-01-01',
        '2027-01-02',
      ];

      for (const day of days) {
        const oneDay = { from: day, to: day };
        const authoritative = new Set(currentDates(rules, weekday, oneDay));

        expect(legacyDates(rules, weekday, oneDay).filter((e) => !authoritative.has(e))).toEqual(
          [],
        );
      }
    });
  });
});

describe('the overlapping day both published tables describe', () => {
  const SATURDAY = 6;
  const DEC_26 = { from: '2026-12-26', to: '2026-12-26' } as const;

  it('is served by both calculations while both tables are verified', () => {
    const rules = rulesOf(outgoing, arriving);

    expect(legacyDates(rules, SATURDAY, DEC_26)).toEqual(['2026-12-26:bio']);
    expect(currentDates(rules, SATURDAY, DEC_26)).toEqual(['2026-12-26:bio']);
  });

  it('is withdrawn from the legacy window when the arriving table changed', () => {
    const rules = rulesOf(outgoing, { ...arriving, verification: 'changed' });

    expect(legacyHouseholdProjection(rules, AS_OF).coverage).toEqual({
      from: '2026-01-01',
      to: '2026-12-25',
    });
    expect(legacyDates(rules, SATURDAY, DEC_26)).toEqual([]);
    expect(currentDates(rules, SATURDAY, DEC_26)).toEqual([]);
  });

  it('is served as unverified, not verified, when the arriving table was unavailable', () => {
    const rules = rulesOf(outgoing, { ...arriving, verification: 'unverified' });
    const projected = legacyHouseholdProjection(rules, AS_OF);

    expect(projected.verification).toBe('unverified');
    expect(projected.coverage).toEqual({ from: '2026-01-01', to: '2026-12-26' });
    expect(legacyDates(rules, SATURDAY, DEC_26)).toEqual(['2026-12-26:bio']);
    expect(current(rules, { ...household(SATURDAY), profile: 'both' }, DEC_26).verification).toBe(
      'unverified',
    );
  });

  it('is withdrawn when the two tables disagree about it', () => {
    const rules = rulesOf(outgoing, {
      ...arriving,
      replacements: [
        ...arriving.replacements,
        { nominalDate: '2026-12-26', actualDate: '2026-12-27', reason: 'Weihnachten' },
      ],
    });

    expect(legacyHouseholdProjection(rules, AS_OF).coverage).toEqual({
      from: '2026-01-01',
      to: '2026-12-25',
    });
    expect(legacyDates(rules, SATURDAY, DEC_26)).toEqual([]);
  });

  it('keeps every earlier verified day when the overlapping one is withdrawn', () => {
    const rules = rulesOf(outgoing, { ...arriving, verification: 'changed' });

    // Monday the 14th as published, and the Vorverlegung onto Saturday the 19th from Monday the
    // 21st — both resting on the 2026 table alone, both unaffected by the arriving year.
    const week = { from: '2026-12-14', to: '2026-12-20' } as const;

    expect(legacyDates(rules, 1, week)).toEqual(['2026-12-14:residual', '2026-12-19:bio']);
    expect(currentDates(rules, 1, week)).toEqual(['2026-12-14:residual', '2026-12-19:bio']);
  });
});

describe('the week an AR-009 client is never given', () => {
  it('ends the legacy window where the outgoing table does, not where its parity rule does', () => {
    const projected = legacyHouseholdProjection(rulesOf(outgoing, arriving), AS_OF);

    expect(projected.coverage).toEqual({ from: '2026-01-01', to: '2026-12-26' });
    // The parity rule reaches 2027-01-03; the table does not, and the table is what decides dates.
    expect(projected.editions[0]?.coverage.to).toBe('2027-01-03');
  });

  it.each(WEEKDAYS)('produces no New Year collection for a weekday-%i household', (weekday) => {
    const rules = rulesOf(outgoing, arriving);
    const newYear = { from: '2026-12-27', to: '2027-01-03' } as const;

    expect(legacyDates(rules, weekday, newYear)).toEqual([]);
  });

  /**
   * Rows are chosen by nominal date, and only by nominal date.
   *
   * To the old calculator a table is a list of exceptions, so the *absence* of a row is a positive
   * statement: no row for a nominal date means the operator collects normally that day. Filtering rows
   * by their landing therefore did not withhold anything — it asserted the opposite of what the
   * operator published, and the old alarm sent a notification for it. Keeping the row is safe because
   * the old calculator clips its own output by actual date to the coverage it was given.
   */
  it('carries every row whose nominal date the window claims, wherever it lands', () => {
    const crossing: HouseholdRuleEdition = {
      ...outgoing,
      replacements: [
        ...outgoing.replacements,
        { nominalDate: '2026-12-26', actualDate: '2026-12-27', reason: 'Weihnachten II' },
      ],
    };
    const projected = legacyHouseholdProjection(rulesOf(crossing), AS_OF);
    const window = projected.coverage as { from: string; to: string };

    expect(window.to).toBe('2026-12-26');

    for (const replacement of projected.replacements ?? []) {
      expect(replacement.nominalDate >= window.from && replacement.nominalDate <= window.to).toBe(
        true,
      );
    }

    // The row whose landing is one day past the window is the one that must survive.
    expect(projected.replacements).toContainEqual({
      nominalDate: '2026-12-26',
      actualDate: '2026-12-27',
      reason: 'Weihnachten II',
    });
  });

  it('leaves out a row whose nominal date the window does not claim', () => {
    const projected = legacyHouseholdProjection(rulesOf(outgoing, arriving), AS_OF);
    const window = projected.coverage as { from: string; to: string };

    // The arriving table's New Year row belongs to a nominal date past this window.
    for (const replacement of projected.replacements ?? []) {
      expect(replacement.nominalDate <= window.to).toBe(true);
    }
  });
});

/**
 * Replacements at every distance from the boundary, in both directions.
 *
 * The defect was a boundary condition, so the fix is checked as one: a row is placed at the last
 * nominal date the window claims and moved from ten days before it to ten days after, and the legacy
 * answer is compared with the authoritative one day by day. Nothing here depends on a particular
 * holiday, year or city — the offset is the variable.
 */
describe('a replacement at every offset across the boundary', () => {
  const dayAfter = (date: string, days: number): string =>
    new Date(Date.parse(`${date}T00:00:00Z`) + days * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);

  /** Saturday 2026-12-26 is the last day the outgoing table is authoritative for. */
  const NOMINAL = '2026-12-26';
  const OFFSETS = [-10, -8, -5, -3, -2, -1, 1, 2, 3, 5, 8, 10, 11] as const;

  it.each(OFFSETS)('gives nothing unsupported when the collection moves %i days', (offset) => {
    const moved: HouseholdRuleEdition = {
      ...outgoing,
      replacements: [
        { nominalDate: NOMINAL, actualDate: dayAfter(NOMINAL, offset), reason: 'Weihnachten' },
      ],
    };
    const rules = rulesOf(moved);
    const range = { from: '2026-11-01', to: '2027-02-28' } as const;

    for (const weekday of WEEKDAYS) {
      const authoritative = new Set(currentDates(rules, weekday, range));
      const unsupported = legacyDates(rules, weekday, range).filter(
        (entry) => !authoritative.has(entry),
      );

      expect(unsupported, `weekday ${weekday}, offset ${offset}`).toEqual([]);
    }
  });

  it.each(OFFSETS)('never restores the nominal date it was moved off, at %i days', (offset) => {
    const moved: HouseholdRuleEdition = {
      ...outgoing,
      replacements: [
        { nominalDate: NOMINAL, actualDate: dayAfter(NOMINAL, offset), reason: 'Weihnachten' },
      ],
    };
    const onTheNominalDay = { from: NOMINAL, to: NOMINAL } as const;

    // Saturday is the household whose nominal date this is.
    expect(legacyDates(rulesOf(moved), 6, onTheNominalDay)).toEqual([]);
    expect(currentDates(rulesOf(moved), 6, onTheNominalDay)).toEqual([]);
  });

  it.each(OFFSETS)(
    'serves the landing itself when it is inside the window, at %i days',
    (offset) => {
      const landing = dayAfter(NOMINAL, offset);
      const moved: HouseholdRuleEdition = {
        ...outgoing,
        replacements: [{ nominalDate: NOMINAL, actualDate: landing, reason: 'Weihnachten' }],
      };
      const rules = rulesOf(moved);
      const oneDay = { from: landing, to: landing } as const;
      const authoritative = currentDates(rules, 6, oneDay);
      const legacy = legacyDates(rules, 6, oneDay);

      // Inside the window the old client agrees exactly; past it, it says nothing at all.
      expect(legacy).toEqual(landing <= '2026-12-26' ? authoritative : []);
    },
  );

  /** The same, with the boundary at the *opening* of a future table instead of the close of this one. */
  it.each([-10, -5, -2, -1, 1, 2, 5, 10] as const)(
    'gives nothing unsupported at the opening boundary when the collection moves %i days',
    (offset) => {
      const nominal = '2028-01-03';
      const future: HouseholdRuleEdition = {
        ...outgoing,
        editionId: 'koblenz-2028',
        weekYear: 2028,
        coverage: { from: nominal, to: '2028-12-31' },
        replacementAuthority: { from: nominal, to: '2028-12-31' },
        parity: { even: 'residual', odd: 'bio' },
        replacements: [
          { nominalDate: nominal, actualDate: dayAfter(nominal, offset), reason: 'Neujahr' },
        ],
        revision: '2028.1',
      };
      const rules = rulesOf(outgoing, future);
      const range = { from: '2027-12-01', to: '2028-03-31' } as const;

      for (const weekday of WEEKDAYS) {
        const authoritative = new Set(currentDates(rules, weekday, range));
        const unsupported = legacyDates(rules, weekday, range).filter(
          (entry) => !authoritative.has(entry),
        );

        expect(unsupported, `weekday ${weekday}, offset ${offset}`).toEqual([]);
      }
    },
  );

  it('still gives nothing unsupported when two moved weeks follow each other', () => {
    const consecutive: HouseholdRuleEdition = {
      ...outgoing,
      replacements: [
        { nominalDate: '2026-12-21', actualDate: '2026-12-19', reason: 'Weihnachten I' },
        { nominalDate: '2026-12-26', actualDate: '2026-12-28', reason: 'Weihnachten II' },
      ],
    };
    const rules = rulesOf(consecutive);
    const range = { from: '2026-12-01', to: '2027-01-31' } as const;

    for (const weekday of WEEKDAYS) {
      const authoritative = new Set(currentDates(rules, weekday, range));

      expect(
        legacyDates(rules, weekday, range).filter((entry) => !authoritative.has(entry)),
        `weekday ${weekday}`,
      ).toEqual([]);
    }
  });
});

describe('which edition a single-edition client is handed', () => {
  it('is the arriving one once the outgoing window has passed', () => {
    const projected = legacyHouseholdProjection(
      rulesOf(outgoing, arriving),
      new Date('2027-02-01T12:00:00.000Z'),
    );

    expect(projected.revision).toBe('2027.1');
    expect(projected.parity).toEqual({ even: 'residual', odd: 'bio' });
  });

  it('does not depend on the order the editions arrive in', () => {
    expect(legacyHouseholdProjection(rulesOf(arriving, outgoing), AS_OF)).toEqual(
      legacyHouseholdProjection(rulesOf(outgoing, arriving), AS_OF),
    );
  });

  it('omits the projection entirely when no edition has a safe window', () => {
    // An edition whose own table reaches none of the days its parity rule governs.
    const unusable: HouseholdRuleEdition = {
      ...outgoing,
      coverage: { from: '2026-06-01', to: '2026-06-30' },
      replacementAuthority: { from: '2026-01-01', to: '2026-01-31' },
      replacements: [],
    };
    const projected = legacyHouseholdProjection(rulesOf(unusable), AS_OF);

    expect(projected.coverage).toBeUndefined();
    expect(projected.verification).toBeUndefined();
    // The editions are still there for a client that understands them.
    expect(projected.editions).toHaveLength(1);
  });
});
