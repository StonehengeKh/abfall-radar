import { describe, expect, it } from 'vitest';
import {
  DateRangeSchema,
  editionInvariantViolations,
  HouseholdCollectionRulesSchema,
  type HouseholdRuleEdition,
} from './household';
import { isoWeekYearRange } from './household-legacy';

/**
 * The invariants this file covers exist because of one failure mode: ambiguity that validates.
 *
 * A second edition claiming a week-year another already claims, or a replacement row outside the
 * range its own table answers for, produces a well-formed structure whose meaning depends on which
 * element a reader reaches first. There is no error to notice downstream — only a different bin on
 * screen. These are therefore refused at the boundary, and a boundary is only a boundary if it is
 * tested as one.
 */
const edition = (over: Partial<HouseholdRuleEdition> = {}): HouseholdRuleEdition => ({
  editionId: 'fixture-2026',
  weekYear: 2026,
  coverage: { from: '2026-01-01', to: '2027-01-03' },
  replacementAuthority: { from: '2025-12-27', to: '2026-12-26' },
  parity: { even: 'bio', odd: 'residual' },
  replacements: [],
  source: {
    name: 'Fixture operator',
    attribution: 'Fixture operator, Teststadt',
    landingPageUrl: 'https://example.test/',
    replacementsSourceUrl: 'https://example.test/table.jpg',
    parityRuleSourceUrl: 'https://example.test/',
    timeZone: 'Europe/Berlin',
  },
  revision: '2026.1',
  announcementsReviewedThrough: '2026-09-23',
  checks: { table: 'verified', parityRule: 'verified', tableLink: 'verified' },
  verification: 'verified',
  ...over,
});

const arriving = edition({
  editionId: 'fixture-2027',
  weekYear: 2027,
  coverage: { from: '2027-01-04', to: '2027-12-26' },
  replacementAuthority: { from: '2026-12-26', to: '2027-12-26' },
  parity: { even: 'residual', odd: 'bio' },
  revision: '2027.1',
});

const rulesOf = (...editions: readonly HouseholdRuleEdition[]) => ({
  providerId: 'fixture-provider',
  cityId: 'teststadt',
  editions,
  checkedAt: '2026-12-18T08:00:00.000Z',
});

const parse = (...editions: readonly HouseholdRuleEdition[]) =>
  HouseholdCollectionRulesSchema.safeParse(rulesOf(...editions));

const messages = (result: ReturnType<typeof parse>) =>
  result.success ? [] : result.error.issues.map((issue) => issue.message);

describe('a date range', () => {
  it('accepts a single day', () => {
    expect(DateRangeSchema.safeParse({ from: '2026-12-26', to: '2026-12-26' }).success).toBe(true);
  });

  it('refuses a range that runs backwards', () => {
    const result = DateRangeSchema.safeParse({ from: '2027-01-04', to: '2027-01-02' });

    expect(result.success).toBe(false);
  });
});

describe('the editions a provider publishes', () => {
  it('accepts two consecutive years whose tables legitimately overlap on one day', () => {
    expect(parse(edition(), arriving).success).toBe(true);
  });

  it('accepts them whichever order they arrive in', () => {
    expect(parse(arriving, edition()).success).toBe(true);
  });

  it('refuses two editions claiming one ISO week-year', () => {
    const rival = edition({
      editionId: 'fixture-2026-b',
      parity: { even: 'residual', odd: 'bio' },
    });

    expect(messages(parse(edition(), rival))).toEqual(['two editions claim ISO week-year 2026']);
  });

  /**
   * Order-independence matters here specifically: a validator that refused only the *later* duplicate
   * would still accept a reordered payload, and the reordering is exactly what a database read does.
   */
  it('refuses them reordered as well', () => {
    const rival = edition({
      editionId: 'fixture-2026-b',
      parity: { even: 'residual', odd: 'bio' },
    });

    expect(parse(rival, edition()).success).toBe(false);
  });

  it('refuses the same edition sent twice', () => {
    expect(messages(parse(edition(), edition()))).toEqual([
      'duplicate edition fixture-2026',
      'two editions claim ISO week-year 2026',
    ]);
  });

  it('accepts a gap between editions, which is a real answer rather than a malformation', () => {
    const distant = edition({
      editionId: 'fixture-2028',
      weekYear: 2028,
      coverage: { from: '2028-01-03', to: '2028-12-31' },
      replacementAuthority: { from: '2027-12-27', to: '2028-12-31' },
      revision: '2028.1',
    });

    expect(parse(edition(), distant).success).toBe(true);
  });

  it('refuses a replacement outside the range its own table answers for', () => {
    const overreaching = edition({
      replacements: [{ nominalDate: '2027-01-01', actualDate: '2027-01-02', reason: 'Neujahr' }],
    });

    expect(messages(parse(overreaching))).toEqual([
      '2027-01-01 lies outside the range this table is authoritative for',
    ]);
  });

  it('accepts the row on the first day its table answers for', () => {
    const boundary = edition({
      replacements: [{ nominalDate: '2025-12-27', actualDate: '2025-12-29', reason: 'Neujahr' }],
    });

    expect(parse(boundary).success).toBe(true);
  });

  // Closure review of Phase 3 revision 2, finding 1: a parity rule may name only a bin a household puts out.
  it.each([
    'hazardous',
    'small_electronics',
    'paper',
    'yellow_bag',
    'green_waste',
    'christmas_tree',
  ] as const)('refuses a parity rule naming %s, which is not a household bin', (wasteType) => {
    expect(
      HouseholdCollectionRulesSchema.safeParse({
        ...rulesOf(edition()),
        // Untrusted input: built as a plain value, because the type no longer admits it.
        editions: [edition(), { ...arriving, parity: { even: wasteType, odd: 'bio' } }],
      }).success,
    ).toBe(false);
  });

  it('refuses an edition list with nothing in it', () => {
    expect(parse().success).toBe(false);
  });

  it('refuses an edition whose coverage runs backwards', () => {
    expect(parse(edition({ coverage: { from: '2027-01-03', to: '2026-01-01' } })).success).toBe(
      false,
    );
  });

  it('refuses an unexpected member rather than treating it as a newer contract', () => {
    expect(
      HouseholdCollectionRulesSchema.safeParse({ ...rulesOf(edition()), parity: { even: 'bio' } })
        .success,
    ).toBe(false);
  });
});

describe('the shared edition invariant', () => {
  /**
   * One implementation, two callers: this package's schema and the HTTP route that serializes a
   * provider's result. Tested directly as well as through the schema, because the route reaches it
   * without a schema in between — which is exactly how an ambiguous set used to become a `200`.
   */
  it('finds nothing wrong with two consecutive editions, in either order', () => {
    expect(editionInvariantViolations([edition(), arriving])).toEqual([]);
    expect(editionInvariantViolations([arriving, edition()])).toEqual([]);
  });

  it('reports a duplicate identity and a contested week-year with a path into the array', () => {
    expect(editionInvariantViolations([edition(), edition()])).toEqual([
      { path: ['editions', 1, 'editionId'], message: 'duplicate edition fixture-2026' },
      { path: ['editions', 1, 'weekYear'], message: 'two editions claim ISO week-year 2026' },
    ]);
  });

  it('reports the same violations whichever order a contradiction arrives in', () => {
    const rival = edition({
      editionId: 'fixture-2026-b',
      parity: { even: 'residual', odd: 'bio' },
    });
    const messagesOf = (editions: readonly HouseholdRuleEdition[]) =>
      editionInvariantViolations(editions).map((violation) => violation.message);

    expect(messagesOf([edition(), rival])).toEqual(messagesOf([rival, edition()]));
  });

  it('reports a replacement outside its own table’s authority, by row', () => {
    const overreaching = edition({
      replacements: [{ nominalDate: '2027-01-01', actualDate: '2027-01-02', reason: 'Neujahr' }],
    });

    expect(editionInvariantViolations([overreaching])).toEqual([
      {
        path: ['editions', 0, 'replacements', 0, 'nominalDate'],
        message: '2027-01-01 lies outside the range this table is authoritative for',
      },
    ]);
  });

  /**
   * A table that contradicts itself, which is not the same as two tables that disagree.
   *
   * Two editions disagreeing about a day is a contradiction between documents, and the calculation
   * answers it by withholding that day — the disagreement is disclosed and the rest of the record
   * stands. One table disagreeing with *itself* leaves nothing to withhold against and no basis for
   * choosing: this calculation reads the first matching row and the installed AR-009 client reads the
   * last, so a single response put two different dates on two screens and reversing the array swapped
   * them.
   */
  it('reports a table that gives one nominal date two different landings', () => {
    const contradicting = edition({
      replacements: [
        { nominalDate: '2026-12-21', actualDate: '2026-12-19', reason: 'Weihnachten' },
        { nominalDate: '2026-12-21', actualDate: '2026-12-18', reason: 'Weihnachten' },
      ],
    });

    expect(editionInvariantViolations([contradicting])).toEqual([
      {
        path: ['editions', 0, 'replacements', 1, 'nominalDate'],
        message: 'this table gives 2026-12-21 two different replacements',
      },
    ]);
  });

  it('reports one that gives a date two different reasons for the same landing', () => {
    const contradicting = edition({
      replacements: [
        { nominalDate: '2026-12-21', actualDate: '2026-12-19', reason: 'Weihnachten' },
        { nominalDate: '2026-12-21', actualDate: '2026-12-19', reason: 'Neujahr' },
      ],
    });

    expect(editionInvariantViolations([contradicting])).toHaveLength(1);
  });

  it('reports it whichever order the two rows arrive in', () => {
    const rows = [
      { nominalDate: '2026-12-21', actualDate: '2026-12-19', reason: 'A' },
      { nominalDate: '2026-12-21', actualDate: '2026-12-18', reason: 'B' },
    ];

    expect(editionInvariantViolations([edition({ replacements: rows })]).length).toBe(
      editionInvariantViolations([edition({ replacements: [...rows].reverse() })]).length,
    );
  });

  it('accepts a row restated identically, which is a restatement and not a conflict', () => {
    const restated = edition({
      replacements: [
        { nominalDate: '2026-12-21', actualDate: '2026-12-19', reason: 'Weihnachten' },
        { nominalDate: '2026-12-21', actualDate: '2026-12-19', reason: 'Weihnachten' },
      ],
    });

    expect(editionInvariantViolations([restated])).toEqual([]);
  });

  it('accepts two editions describing one day, which the calculation withholds instead', () => {
    const mine = edition({
      replacements: [{ nominalDate: '2026-12-26', actualDate: '2026-12-24', reason: 'A' }],
    });
    const theirs = {
      ...arriving,
      replacements: [{ nominalDate: '2026-12-26', actualDate: '2026-12-27', reason: 'B' }],
    };

    // A contradiction between documents is a real state of the record, disclosed per date.
    expect(editionInvariantViolations([mine, theirs])).toEqual([]);
  });

  it('finds nothing wrong with an empty list, which is a different complaint', () => {
    expect(editionInvariantViolations([])).toEqual([]);
  });
});

describe('the days an ISO week-year contains', () => {
  it('runs from the Monday of week 1 to the Sunday of the last week', () => {
    // 2026 is a 53-week year: it ends on the Sunday that is already 2027 by the calendar.
    expect(isoWeekYearRange(2026)).toEqual({ from: '2025-12-29', to: '2027-01-03' });
    expect(isoWeekYearRange(2027)).toEqual({ from: '2027-01-04', to: '2028-01-02' });
  });

  it('leaves no day between one week-year and the next', () => {
    for (let year = 2024; year <= 2032; year += 1) {
      const ends = isoWeekYearRange(year).to;
      const begins = isoWeekYearRange(year + 1).from;

      expect(new Date(`${begins}T00:00:00Z`).getTime()).toBe(
        new Date(`${ends}T00:00:00Z`).getTime() + 24 * 60 * 60 * 1000,
      );
    }
  });
});
