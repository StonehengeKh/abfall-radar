import type {
  HouseholdCollectionRules,
  HouseholdConfiguration,
  HouseholdRuleEdition,
} from '@abfall-radar/domain';
import { describe, expect, it } from 'vitest';
import {
  announcementsReviewedThroughFor,
  contiguousCoverageEnd,
  coverageEndsAfter,
  editionForDate,
  type HouseholdCollection,
  householdCollectionsIn,
  isoWeekOf,
  toCollectionEvent,
  uncoveredNoticeKind,
  wasteTypeForDate,
} from './household';
import { addCalendarDays } from './source-day';

/**
 * The calculation, against rules stated here rather than the real transcription.
 *
 * The transcription is Koblenz's and belongs to the provider package; what is tested here is the
 * arithmetic every municipality's rules would go through. The fixture carries the same *shapes* the
 * real table has — a whole week moved later, a whole week moved earlier across a month boundary, and a
 * two-day cascade — because those are what the rules can do, not because they are Koblenz's.
 */

const SOURCE = {
  name: 'Kommunaler Servicebetrieb',
  attribution: 'Kommunaler Servicebetrieb, Koblenz',
  landingPageUrl: 'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine/',
  replacementsSourceUrl: 'https://servicebetrieb.koblenz.de/downloads/x.jpg',
  parityRuleSourceUrl: 'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine/',
  timeZone: 'Europe/Berlin',
} as const;

/**
 * A verified edition, with everything a caller does not care about filled in.
 *
 * `replacementAuthority` follows `coverage` unless a test states it, because the two coincide for an
 * edition published in the ordinary way. Where they genuinely diverge — the year boundary — the
 * fixtures below say so explicitly, which is the whole point of the field.
 */
const edition = (overrides: Partial<HouseholdRuleEdition>): HouseholdRuleEdition => {
  const coverage = overrides.coverage ?? { from: '2026-01-01', to: '2026-12-26' };

  return {
    editionId: 'fixture-2026',
    weekYear: 2026,
    coverage,
    replacementAuthority: coverage,
    parity: { even: 'bio', odd: 'residual' },
    replacements: [],
    source: SOURCE,
    revision: '2026.1',
    announcementsReviewedThrough: '2026-09-23',
    checks: { table: 'verified', parityRule: 'verified', tableLink: 'verified' },
    verification: 'verified',
    ...overrides,
  };
};

const rulesOf = (...editions: readonly HouseholdRuleEdition[]): HouseholdCollectionRules => ({
  providerId: 'koblenz-servicebetrieb',
  cityId: 'koblenz',
  editions: [...editions],
  checkedAt: '2026-09-23T08:00:00.000Z',
});

const EDITION_2026 = edition({
  replacements: [
    // A cascade: the Thursday route moves to Friday, the Friday route to Saturday.
    { nominalDate: '2026-05-14', actualDate: '2026-05-15', reason: 'Christi Himmelfahrt' },
    { nominalDate: '2026-05-15', actualDate: '2026-05-16', reason: 'Christi Himmelfahrt' },
    // A Vorverlegung that crosses both a week and a month boundary.
    { nominalDate: '2026-03-30', actualDate: '2026-03-28', reason: 'Karfreitag' },
    { nominalDate: '2026-03-31', actualDate: '2026-03-30', reason: 'Karfreitag' },
  ],
});

const RULES: HouseholdCollectionRules = rulesOf(EDITION_2026);

/** The confirmed household: Koblenz, Neuendorf, collected on Mondays. */
const MONDAY_HOUSEHOLD: HouseholdConfiguration = {
  providerId: 'koblenz-servicebetrieb',
  serviceAreaId: 'koblenz-neuendorf',
  profile: 'both',
  weekday: 1,
};

const datesAndTypes = (from: string, to: string, setup = MONDAY_HOUSEHOLD) =>
  householdCollectionsIn(RULES, setup, { from, to }).collections.map(
    (collection) => `${collection.date} ${collection.type}`,
  );

describe('ISO weeks', () => {
  it.each([
    ['2026-09-21', 39, 1],
    ['2026-09-28', 40, 1],
    ['2026-01-01', 1, 4],
    // The ISO year is not the calendar year at the turn: 2026-12-28 opens week 53 of 2026, and
    // 2027-01-01 is still inside it.
    ['2026-12-28', 53, 1],
    ['2027-01-01', 53, 5],
  ])('reads %s as week %i, weekday %i', (date, week, weekday) => {
    expect(isoWeekOf(date)).toMatchObject({ week, weekday });
  });

  it('refuses a date that does not exist rather than rolling it into the next month', () => {
    expect(isoWeekOf('2026-02-30')).toBeNull();
    expect(isoWeekOf('not-a-date')).toBeNull();
  });

  it('assigns the bin from the week’s parity', () => {
    // Week 39 is odd, week 40 even.
    expect(wasteTypeForDate(EDITION_2026, '2026-09-21')).toBe('residual');
    expect(wasteTypeForDate(EDITION_2026, '2026-09-28')).toBe('bio');
  });
});

/**
 * The four dates the household confirmed against their own bins.
 *
 * These are the ground truth this whole feature is checked against: if the parity rule or the weekday
 * were applied the wrong way round, every one of them would be the other bin.
 */
describe('the confirmed household', () => {
  it('produces the four confirmed collections', () => {
    expect(datesAndTypes('2026-09-21', '2026-10-12')).toEqual([
      '2026-09-21 residual',
      '2026-09-28 bio',
      '2026-10-05 residual',
      '2026-10-12 bio',
    ]);
  });

  it('alternates from one week to the next, never twice in a week', () => {
    const collections = householdCollectionsIn(RULES, MONDAY_HOUSEHOLD, {
      from: '2026-09-01',
      to: '2026-10-31',
    }).collections;

    // Mondays from 2026-09-07 (week 37, odd) through 2026-10-26 (week 44, even).
    expect(collections.map((collection) => `${collection.date} ${collection.type}`)).toEqual([
      '2026-09-07 residual',
      '2026-09-14 bio',
      '2026-09-21 residual',
      '2026-09-28 bio',
      '2026-10-05 residual',
      '2026-10-12 bio',
      '2026-10-19 residual',
      '2026-10-26 bio',
    ]);
  });

  it('gives a Thursday household its own weekday', () => {
    const thursday = { ...MONDAY_HOUSEHOLD, weekday: 4 as const };

    expect(datesAndTypes('2026-09-21', '2026-10-01', thursday)).toEqual([
      '2026-09-24 residual',
      '2026-10-01 bio',
    ]);
  });
});

describe('published replacements', () => {
  it('moves a collection earlier and keeps the nominal week’s bin', () => {
    const [moved] = householdCollectionsIn(RULES, MONDAY_HOUSEHOLD, {
      from: '2026-03-23',
      to: '2026-04-05',
    }).collections.filter((collection) => collection.movedFrom !== null);

    /*
     * The operator's own example: Monday 2026-03-30 is in week 14, which is even, so it is Bioabfall.
     * It is collected on Saturday 2026-03-28 — in week 13, which is odd — and it is still Bioabfall.
     * Deriving the bin from the date it lands on would call this Restabfall.
     */
    expect(moved).toMatchObject({
      date: '2026-03-28',
      nominalDate: '2026-03-30',
      type: 'bio',
      movedFrom: '2026-03-30',
      reason: 'Karfreitag',
    });
  });

  it('moves a collection later', () => {
    const thursday = { ...MONDAY_HOUSEHOLD, weekday: 4 as const };

    expect(datesAndTypes('2026-05-11', '2026-05-17', thursday)).toEqual(['2026-05-15 bio']);
  });

  it('applies a cascade to each nominal date, never chaining one into the next', () => {
    // The Thursday route lands on Friday and the Friday route on Saturday. If the replacement were
    // applied to its own result, the Thursday collection would walk on to Saturday too.
    const thursday = householdCollectionsIn(
      RULES,
      { ...MONDAY_HOUSEHOLD, weekday: 4 },
      { from: '2026-05-11', to: '2026-05-17' },
    ).collections;
    const friday = householdCollectionsIn(
      RULES,
      { ...MONDAY_HOUSEHOLD, weekday: 5 },
      { from: '2026-05-11', to: '2026-05-17' },
    ).collections;

    expect(thursday[0]?.date).toBe('2026-05-15');
    expect(friday[0]?.date).toBe('2026-05-16');
  });

  it('leaves an unmoved collection with no reason to explain', () => {
    const [ordinary] = householdCollectionsIn(RULES, MONDAY_HOUSEHOLD, {
      from: '2026-09-21',
      to: '2026-09-21',
    }).collections;

    expect(ordinary).toMatchObject({ movedFrom: null, reason: null });
  });

  it('orders by the date the collection actually happens', () => {
    // The Vorverlegung puts a nominally later collection before a nominally earlier one.
    const dates = householdCollectionsIn(
      RULES,
      { ...MONDAY_HOUSEHOLD, weekday: 2 },
      { from: '2026-03-23', to: '2026-04-05' },
    ).collections.map((collection) => collection.date);

    expect(dates).toEqual([...dates].sort());
  });

  it('leaves out a collection the operator moved before the requested range', () => {
    const dates = householdCollectionsIn(RULES, MONDAY_HOUSEHOLD, {
      from: '2026-03-30',
      to: '2026-04-05',
    }).collections.map((collection) => collection.date);

    // The Monday nominally in range is collected on the 28th, which is before it starts — so a surface
    // asking about this window is not told about a collection that already happened.
    expect(dates).toEqual([]);
  });

  /**
   * The mirror image, and the one the operator publishes a notice about: a collection moved *into* the
   * range from a nominal date outside it.
   */
  it('includes a collection the operator moved into the requested range', () => {
    const [moved] = householdCollectionsIn(RULES, MONDAY_HOUSEHOLD, {
      from: '2026-03-28',
      to: '2026-03-28',
    }).collections;

    // Asking about that Saturday alone finds the Monday collection the operator brought forward onto it.
    expect(moved).toMatchObject({
      date: '2026-03-28',
      nominalDate: '2026-03-30',
      type: 'bio',
      reason: 'Karfreitag',
    });
  });
});

describe('coverage', () => {
  it('generates nothing past the published table and says so', () => {
    const result = householdCollectionsIn(RULES, MONDAY_HOUSEHOLD, {
      from: '2026-12-14',
      to: '2027-01-31',
    });

    // The last Monday inside the coverage window is 2026-12-21; 2026-12-28 is past it. These fixture
    // rules carry no Christmas row, so neither date is moved — the coverage boundary alone decides.
    expect(result.collections.map((collection) => collection.date)).toEqual([
      '2026-12-14',
      '2026-12-21',
    ]);
    expect(result.limitedCoverage).toBe(true);
    expect(result.coveredRanges).toEqual([{ from: '2026-12-14', to: '2026-12-26' }]);
    expect(result.uncoveredRanges).toEqual([
      { from: '2026-12-27', to: '2027-01-31', arrivals: false, reason: 'after_coverage' },
    ]);
  });

  it('never extrapolates the parity rule into the next year', () => {
    const result = householdCollectionsIn(RULES, MONDAY_HOUSEHOLD, {
      from: '2027-01-01',
      to: '2027-03-31',
    });

    expect(result.collections).toEqual([]);
    expect(result.coveredRanges).toEqual([]);
    expect(result.uncoveredRanges).toEqual([
      { from: '2027-01-01', to: '2027-03-31', arrivals: false, reason: 'after_coverage' },
    ]);
    expect(result.limitedCoverage).toBe(true);
  });

  it('reports full coverage for a range inside the published table', () => {
    expect(
      householdCollectionsIn(RULES, MONDAY_HOUSEHOLD, { from: '2026-09-01', to: '2026-09-30' }),
    ).toMatchObject({ limitedCoverage: false });
  });

  it('names the day the published knowledge stops', () => {
    expect(coverageEndsAfter(RULES)).toBe('2026-12-27');
  });
});

describe('the setup a calculation may be made for', () => {
  it('refuses rules belonging to another operator', () => {
    const elsewhere = { ...MONDAY_HOUSEHOLD, providerId: 'somewhere-else' };

    expect(
      householdCollectionsIn(RULES, elsewhere, { from: '2026-09-01', to: '2026-09-30' }),
    ).toMatchObject({ collections: [], coveredRanges: [], limitedCoverage: true });
  });

  it('keeps an identity that survives a collection being moved', () => {
    const [moved] = householdCollectionsIn(RULES, MONDAY_HOUSEHOLD, {
      // The date it is actually collected on, which is where a surface would find it.
      from: '2026-03-28',
      to: '2026-03-28',
    }).collections;

    // Keyed by the nominal date, so the same collection keeps one identity on both sides of a shift.
    expect(moved?.id).toBe('calculated:koblenz-servicebetrieb:koblenz-neuendorf:2026-03-30:bio');
  });

  it('marks the domain event as calculated rather than published', () => {
    const [collection] = householdCollectionsIn(RULES, MONDAY_HOUSEHOLD, {
      from: '2026-09-21',
      to: '2026-09-21',
    }).collections;

    expect(toCollectionEvent(collection as HouseholdCollection, 'koblenz-neuendorf')).toMatchObject(
      {
        source: 'user_rule',
        date: '2026-09-21',
        type: 'residual',
        collectionMode: 'curbside',
        timing: { kind: 'all_day' },
      },
    );
  });
});

/**
 * The year rollover, as the first integrated municipality actually published it.
 *
 * The shapes here are the ones the real transition has — an outgoing edition that reaches past
 * New Year because its ISO week-year does, an incoming edition with the **opposite** parity, and a
 * replacement published in the incoming edition that moves a date the outgoing one governs. The
 * values are a fixture; the structure is what the calculation has to survive.
 */
const TRANSITION_2026 = edition({
  editionId: 'fixture-2026',
  weekYear: 2026,
  // Reaches to the Sunday that closes ISO 2026-W53, which is in the next calendar year.
  coverage: { from: '2026-01-01', to: '2027-01-03' },
  /*
   * The table stops a week before the parity rule does, exactly as the published ones do: the outgoing
   * year's table ends with its Christmas row and says nothing about the week straddling New Year.
   * That week is described in the incoming year's table, so this edition governs the bins there while
   * another document decides the dates.
   */
  replacementAuthority: { from: '2026-01-01', to: '2026-12-26' },
  parity: { even: 'bio', odd: 'residual' },
  replacements: [
    { nominalDate: '2026-12-21', actualDate: '2026-12-19', reason: 'Weihnachten I' },
    { nominalDate: '2026-12-22', actualDate: '2026-12-21', reason: 'Weihnachten I' },
    { nominalDate: '2026-12-23', actualDate: '2026-12-22', reason: 'Weihnachten I' },
    { nominalDate: '2026-12-24', actualDate: '2026-12-23', reason: 'Weihnachten I' },
    { nominalDate: '2026-12-25', actualDate: '2026-12-24', reason: 'Weihnachten I' },
  ],
});

const TRANSITION_2027 = edition({
  editionId: 'fixture-2027',
  weekYear: 2027,
  coverage: { from: '2027-01-04', to: '2027-12-26' },
  // Reaches back into the outgoing December, because its first row describes that straddling week.
  replacementAuthority: { from: '2026-12-26', to: '2027-12-26' },
  // Inverted, exactly as the operator inverted it for a 53-week predecessor.
  parity: { even: 'residual', odd: 'bio' },
  revision: '2027.1',
  replacements: [
    // Published in the 2027 table, but it moves a date governed by the 2026 edition.
    { nominalDate: '2027-01-01', actualDate: '2027-01-02', reason: 'Neujahr' },
  ],
});

const TRANSITION = rulesOf(TRANSITION_2026, TRANSITION_2027);

const listed = (
  rules: HouseholdCollectionRules,
  setup: HouseholdConfiguration,
  from: string,
  to: string,
) =>
  householdCollectionsIn(rules, setup, { from, to }).collections.map(
    (collection) => `${collection.date} ${collection.type}`,
  );

describe('selecting an edition', () => {
  it('selects by ISO week-year, not by calendar year', () => {
    // 2027-01-01 is a Friday inside ISO 2026-W53, so the outgoing edition still governs it.
    expect(editionForDate([TRANSITION_2026, TRANSITION_2027], '2027-01-01')?.weekYear).toBe(2026);
    expect(editionForDate([TRANSITION_2026, TRANSITION_2027], '2027-01-04')?.weekYear).toBe(2027);
  });

  it('produces nothing for a week-year no edition covers, rather than borrowing a neighbour', () => {
    expect(editionForDate([TRANSITION_2026, TRANSITION_2027], '2028-06-01')).toBeNull();
  });

  it('is unaffected by the order editions arrive in', () => {
    const reversed = rulesOf(TRANSITION_2027, TRANSITION_2026);

    expect(listed(reversed, MONDAY_HOUSEHOLD, '2026-12-14', '2027-01-31')).toEqual(
      listed(TRANSITION, MONDAY_HOUSEHOLD, '2026-12-14', '2027-01-31'),
    );
  });

  it('ignores an unrelated future edition that governs none of the range', () => {
    const withFuture = rulesOf(
      TRANSITION_2026,
      TRANSITION_2027,
      edition({
        editionId: 'fixture-2029',
        weekYear: 2029,
        coverage: { from: '2029-01-01', to: '2029-12-30' },
        parity: { even: 'bio', odd: 'residual' },
      }),
    );

    expect(listed(withFuture, MONDAY_HOUSEHOLD, '2026-12-14', '2027-01-31')).toEqual(
      listed(TRANSITION, MONDAY_HOUSEHOLD, '2026-12-14', '2027-01-31'),
    );
    expect(
      householdCollectionsIn(withFuture, MONDAY_HOUSEHOLD, {
        from: '2026-12-14',
        to: '2027-01-31',
      }).applicableEditions.map((applicable) => applicable.weekYear),
    ).toEqual([2026, 2027]);
  });
});

describe('the 2026 to 2027 transition', () => {
  /**
   * The alternation is the proof. Each bin is emptied fortnightly, so any week where the parity was
   * read from the wrong edition shows up as the same bin twice running.
   */
  it('keeps the two bins alternating across ISO week 53 and week 1', () => {
    expect(listed(TRANSITION, MONDAY_HOUSEHOLD, '2026-12-14', '2027-01-31')).toEqual([
      // Week 51, odd.
      '2026-12-14 residual',
      // Nominal Monday 2026-12-21 is week 52, even — Bioabfall — brought forward onto the Saturday.
      '2026-12-19 bio',
      // Week 53 of 2026, odd, still under the outgoing edition.
      '2026-12-28 residual',
      // Week 1 of 2027, odd, under the inverted incoming edition.
      '2027-01-04 bio',
      '2027-01-11 residual',
      '2027-01-18 bio',
      '2027-01-25 residual',
    ]);
  });

  it('applies a replacement published by the incoming edition to a date the outgoing one governs', () => {
    const friday: HouseholdConfiguration = { ...MONDAY_HOUSEHOLD, weekday: 5 };
    const [moved] = householdCollectionsIn(TRANSITION, friday, {
      from: '2027-01-02',
      to: '2027-01-02',
    }).collections;

    /*
     * Nominal Friday 2027-01-01 is in ISO 2026-W53 — odd, so Restabfall under the **outgoing** parity
     * — and the row that moves it to the Saturday is printed in the **incoming** year's table. Looking
     * for replacements only inside the governing edition would collect on New Year's Day.
     */
    expect(moved).toMatchObject({
      date: '2027-01-02',
      nominalDate: '2027-01-01',
      type: 'residual',
      movedFrom: '2027-01-01',
      reason: 'Neujahr',
    });
  });

  it('does not lose verified December dates when the next edition is present', () => {
    const december = listed(TRANSITION, MONDAY_HOUSEHOLD, '2026-12-01', '2026-12-31');

    expect(december).toEqual([
      '2026-12-07 bio',
      '2026-12-14 residual',
      '2026-12-19 bio',
      '2026-12-28 residual',
    ]);
  });

  it('produces no duplicate collection when two editions meet', () => {
    const all = householdCollectionsIn(TRANSITION, MONDAY_HOUSEHOLD, {
      from: '2026-12-01',
      to: '2027-12-26',
    }).collections;
    const ids = all.map((collection) => collection.id);
    const nominalDates = all.map((collection) => collection.nominalDate);

    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(nominalDates).size).toBe(nominalDates.length);
  });

  it('reports the contiguous covered horizon across both editions', () => {
    // 2027-01-03 to 2027-01-04 is a one-day join across a Sunday nobody collects on.
    expect(contiguousCoverageEnd(TRANSITION.editions)).toBe('2027-12-26');
    expect(coverageEndsAfter(TRANSITION)).toBe('2027-12-27');
  });

  it('stops at a real gap instead of claiming coverage across it', () => {
    const withGap = rulesOf(
      TRANSITION_2026,
      edition({
        editionId: 'fixture-2028',
        weekYear: 2028,
        coverage: { from: '2028-01-03', to: '2028-12-31' },
      }),
    );

    /*
     * The whole of ISO 2027 is missing, so the horizon stops at the end of the first run — and that
     * run ends where the 2026 **table** ends, not where its parity rule does. Without the incoming
     * year's table nothing describes the week straddling New Year, which is precisely the boundary
     * AR-007 served before that table was published.
     */
    expect(contiguousCoverageEnd(withGap.editions)).toBe('2026-12-26');
  });

  /**
   * A hole between two published editions, reported as a hole.
   *
   * Both neighbours are healthy and their dates are on screen, so describing the span between them as
   * covered would be the one claim this module exists to avoid — and the surfaces only warn when
   * something says the coverage is limited.
   */
  it('reports an interior gap rather than claiming coverage across it', () => {
    const withGap = rulesOf(
      TRANSITION_2026,
      edition({
        editionId: 'fixture-2028',
        weekYear: 2028,
        coverage: { from: '2028-01-03', to: '2028-12-31' },
      }),
    );
    const result = householdCollectionsIn(withGap, MONDAY_HOUSEHOLD, {
      from: '2026-12-21',
      to: '2028-01-10',
    });

    expect(result.limitedCoverage).toBe(true);
    expect(result.coveredRanges).toEqual([
      { from: '2026-12-21', to: '2026-12-26' },
      { from: '2028-01-03', to: '2028-01-10' },
    ]);
    expect(result.uncoveredRanges).toEqual([
      { from: '2026-12-27', to: '2028-01-02', arrivals: false, reason: 'interior_gap' },
    ]);
    // No nominal date inside the hole becomes a collection.
    expect(
      result.collections.every(
        (collection) =>
          collection.nominalDate <= '2026-12-26' || collection.nominalDate >= '2028-01-03',
      ),
    ).toBe(true);
  });
});

describe('isolating one edition’s failure from another', () => {
  it('withholds only the changed edition and keeps the other year’s dates', () => {
    const changed2027 = rulesOf(TRANSITION_2026, {
      ...TRANSITION_2027,
      checks: { table: 'verified', parityRule: 'changed', tableLink: 'verified' },
      verification: 'changed',
    });
    const result = householdCollectionsIn(changed2027, MONDAY_HOUSEHOLD, {
      from: '2026-12-14',
      to: '2027-01-31',
    });

    /*
     * 2026-12-28 goes too, and that is the point. Its bin comes from the intact 2026 edition, but the
     * only document saying the operator leaves that week alone is the 2027 table — the one that has
     * moved on. Earlier December, which the 2026 table does account for, survives untouched.
     */
    expect(result.collections.map((collection) => `${collection.date} ${collection.type}`)).toEqual(
      ['2026-12-14 residual', '2026-12-19 bio'],
    );
    expect(result.verification).toBe('changed');
    expect(result.withheld).toEqual([
      {
        editionId: 'fixture-2027',
        weekYear: 2027,
        from: '2026-12-28',
        to: '2027-01-25',
        reason: 'source_changed',
      },
    ]);
  });

  it('withholds only the changed edition when it is the older one', () => {
    const changed2026 = rulesOf({ ...TRANSITION_2026, verification: 'changed' }, TRANSITION_2027);

    expect(listed(changed2026, MONDAY_HOUSEHOLD, '2026-12-14', '2027-01-31')).toEqual([
      '2027-01-04 bio',
      '2027-01-11 residual',
      '2027-01-18 bio',
      '2027-01-25 residual',
    ]);
  });

  it('withholds a date whose replacement comes from a changed edition', () => {
    const changed2027 = rulesOf(TRANSITION_2026, {
      ...TRANSITION_2027,
      verification: 'changed',
    });
    const friday: HouseholdConfiguration = { ...MONDAY_HOUSEHOLD, weekday: 5 };

    /*
     * The governing edition is intact, but the row that moves this date is published by one that is
     * not. Showing the nominal date would put a bin out on a day the operator may have moved.
     */
    expect(
      householdCollectionsIn(changed2027, friday, { from: '2026-12-28', to: '2027-01-03' })
        .collections,
    ).toEqual([]);
  });

  it('serves an unverified edition, because being unreachable is evidence of nothing', () => {
    const unverified = rulesOf({
      ...TRANSITION_2026,
      checks: { table: 'unverified', parityRule: 'unverified', tableLink: 'unverified' },
      verification: 'unverified',
    });
    const result = householdCollectionsIn(unverified, MONDAY_HOUSEHOLD, {
      from: '2026-09-21',
      to: '2026-09-28',
    });

    expect(result.collections).toHaveLength(2);
    expect(result.verification).toBe('unverified');
    expect(result.withheld).toEqual([]);
  });

  it('scopes the verdict to the editions the range touches', () => {
    const changed2027 = rulesOf(TRANSITION_2026, {
      ...TRANSITION_2027,
      verification: 'changed',
    });

    // A September range never reaches the broken edition, so nothing about it is reported.
    expect(
      householdCollectionsIn(changed2027, MONDAY_HOUSEHOLD, {
        from: '2026-09-01',
        to: '2026-09-30',
      }),
    ).toMatchObject({ verification: 'verified', withheld: [] });
  });

  /**
   * The one day both published tables genuinely describe.
   *
   * 2026-12-26 is the last date the outgoing table shows and the first the incoming one shows, so both
   * are authoritative for it. Agreement there is ordinary; disagreement is a contradiction between two
   * publications, and picking one of them would be inventing a collection day.
   */
  const SATURDAY_HOUSEHOLD: HouseholdConfiguration = { ...MONDAY_HOUSEHOLD, weekday: 6 };

  it('withholds a nominal date two authoritative tables describe differently', () => {
    const conflicting = rulesOf(
      {
        ...TRANSITION_2026,
        replacements: [
          ...TRANSITION_2026.replacements,
          { nominalDate: '2026-12-26', actualDate: '2026-12-24', reason: 'Weihnachten I' },
        ],
      },
      {
        ...TRANSITION_2027,
        replacements: [
          ...TRANSITION_2027.replacements,
          { nominalDate: '2026-12-26', actualDate: '2026-12-28', reason: 'Neujahr' },
        ],
      },
    );
    const result = householdCollectionsIn(conflicting, SATURDAY_HOUSEHOLD, {
      from: '2026-12-22',
      to: '2027-01-03',
    });

    /*
     * Only the contested Saturday goes. 2027-01-02 is a Saturday in the same request whose own nominal
     * date neither table disputes, and it stays — a contradiction about one day is not a verdict on
     * the week around it.
     */
    expect(result.collections.map((collection) => collection.date)).toEqual(['2027-01-02']);
    expect(result.withheld.map((period) => period.reason)).toEqual([
      'ambiguous_replacement',
      'ambiguous_replacement',
    ]);
    expect(result.withheld.map((period) => `${period.from}:${period.to}`)).toEqual([
      '2026-12-24:2026-12-28',
      '2026-12-24:2026-12-28',
    ]);
    // Both publications are named: neither is the one at fault, and a surface attributes both.
    expect(result.withheld.map((period) => period.editionId).sort()).toEqual([
      'fixture-2026',
      'fixture-2027',
    ]);
  });

  it('treats two authoritative tables restating one row identically as agreement, not conflict', () => {
    const restated = rulesOf(
      {
        ...TRANSITION_2026,
        replacements: [
          ...TRANSITION_2026.replacements,
          { nominalDate: '2026-12-26', actualDate: '2026-12-24', reason: 'Weihnachten I' },
        ],
      },
      {
        ...TRANSITION_2027,
        replacements: [
          ...TRANSITION_2027.replacements,
          { nominalDate: '2026-12-26', actualDate: '2026-12-24', reason: 'Weihnachten I' },
        ],
      },
    );

    // Nominal 2026-12-26 is ISO 2026-W52, even — Bioabfall — moved to the 24th by both tables.
    // Nominal 2027-01-02 is ISO 2026-W53, odd — Restabfall — and neither table moves it.
    expect(listed(restated, SATURDAY_HOUSEHOLD, '2026-12-22', '2027-01-03')).toEqual([
      '2026-12-24 bio',
      '2027-01-02 residual',
    ]);
  });

  it('agrees when one table has a row and the other, also authoritative, has none', () => {
    // Both describe 2026-12-26 and neither moves it, which is two sources saying the same thing.
    expect(listed(TRANSITION, SATURDAY_HOUSEHOLD, '2026-12-26', '2026-12-26')).toEqual([
      '2026-12-26 bio',
    ]);
  });
});

describe('what a surface has to disclose', () => {
  it('names every edition the range rests on, with its own source and revision', () => {
    expect(
      householdCollectionsIn(TRANSITION, MONDAY_HOUSEHOLD, {
        from: '2026-12-14',
        to: '2027-01-31',
      }).applicableEditions,
    ).toEqual([
      expect.objectContaining({ editionId: 'fixture-2026', weekYear: 2026, revision: '2026.1' }),
      expect.objectContaining({ editionId: 'fixture-2027', weekYear: 2027, revision: '2027.1' }),
    ]);
  });

  it('reports the earliest human review date across those editions', () => {
    const laterReview = rulesOf(TRANSITION_2026, {
      ...TRANSITION_2027,
      announcementsReviewedThrough: '2026-12-01',
    });
    const { applicableEditions } = householdCollectionsIn(laterReview, MONDAY_HOUSEHOLD, {
      from: '2026-12-14',
      to: '2027-01-31',
    });

    // The newer reading does not speak for the older edition.
    expect(announcementsReviewedThroughFor(applicableEditions)).toBe('2026-09-23');
  });
});

/**
 * The same arithmetic under a provider that shares nothing with the first one.
 *
 * Different identifiers, different week-years, a different parity assignment and a different holiday
 * name. If any municipality-specific constant had reached the engine, this fixture would need it.
 */
describe('a second, unrelated provider', () => {
  const OTHER_SETUP: HouseholdConfiguration = {
    providerId: 'fixture-authority',
    serviceAreaId: 'fixture-area',
    profile: 'both',
    weekday: 3,
  };

  const OTHER_RULES: HouseholdCollectionRules = {
    providerId: 'fixture-authority',
    cityId: 'fixture-city',
    checkedAt: '2031-02-01T00:00:00.000Z',
    editions: [
      edition({
        editionId: 'other-2031',
        weekYear: 2031,
        coverage: { from: '2030-12-30', to: '2032-01-02' },
        // The opposite assignment to the first provider's. A rule may name only the two household bins (revision 3:
        // a calculated day is a curbside instruction), so generality is shown by the assignment and the zone.
        parity: { even: 'residual', odd: 'bio' },
        replacements: [
          { nominalDate: '2031-07-02', actualDate: '2031-07-04', reason: 'Midsummer closure' },
        ],
        source: { ...SOURCE, timeZone: 'Europe/Helsinki' },
      }),
    ],
  };

  it('calculates with no knowledge of the first municipality', () => {
    // ISO 2031-W26 is even, W27 odd, W28 even. The Wednesday of W27 is moved to the Friday.
    expect(listed(OTHER_RULES, OTHER_SETUP, '2031-06-25', '2031-07-09')).toEqual([
      '2031-06-25 residual',
      '2031-07-04 bio',
      '2031-07-09 residual',
    ]);
  });

  /**
   * Coverage is not authority.
   *
   * This edition's `coverage` runs to 2032-01-02, but 2031-12-31 falls in ISO **2032**-W01 and no
   * edition for that week-year exists. The date is produced by neither the range nor the coverage
   * window: the engine asks which edition governs the week, finds none, and stops. Stretching the
   * edition it has would be exactly the extrapolation that inverted parity makes dangerous.
   */
  it('produces nothing for a week-year it has no edition for, even inside the coverage window', () => {
    expect(listed(OTHER_RULES, OTHER_SETUP, '2031-12-24', '2032-01-02')).toEqual([
      '2031-12-24 residual',
    ]);
  });
});

/**
 * The evidence a date needs, as two separate requirements.
 *
 * A parity rule says which bin a week carries. A replacement table says whether the operator moved
 * the day. They are published separately, they arrive separately, and the second is the one that goes
 * missing — the table describing the week that straddles New Year is printed in the *arriving* year's
 * document. Treating the first as sufficient produces a confident, verified collection on a public
 * holiday, which is the worst output this module can produce: it is indistinguishable on screen from
 * a date the operator published.
 */
describe('a nominal date with no authoritative table', () => {
  const FRIDAY_HOUSEHOLD: HouseholdConfiguration = { ...MONDAY_HOUSEHOLD, weekday: 5 };

  it('produces no collection on New Year’s Day when the arriving table is absent', () => {
    const outgoingOnly = rulesOf(TRANSITION_2026);
    const result = householdCollectionsIn(outgoingOnly, FRIDAY_HOUSEHOLD, {
      from: '2026-12-28',
      to: '2027-01-03',
    });

    /*
     * The 2026 edition's parity rule governs 2027-01-01 and is perfectly intact — it is ISO 2026-W53,
     * odd, Restabfall. Only the 2027 table says the lorry comes on the Saturday instead. Without it,
     * nothing is known about that day and nothing is produced.
     */
    expect(result.collections).toEqual([]);
    expect(result.limitedCoverage).toBe(true);
    expect(result.coveredRanges).toEqual([]);
    expect(result.uncoveredRanges).toEqual([
      { from: '2026-12-28', to: '2027-01-03', arrivals: false, reason: 'after_coverage' },
    ]);
  });

  it('stops the outgoing edition at its own table, not at its parity rule', () => {
    const outgoingOnly = rulesOf(TRANSITION_2026);

    expect(contiguousCoverageEnd(outgoingOnly.editions)).toBe('2026-12-26');
    expect(coverageEndsAfter(outgoingOnly)).toBe('2026-12-27');
  });

  it('keeps the dates the outgoing table does account for', () => {
    const outgoingOnly = rulesOf(TRANSITION_2026);

    // December up to the last row of the 2026 table is untouched by the missing one.
    expect(listed(outgoingOnly, MONDAY_HOUSEHOLD, '2026-12-01', '2027-01-31')).toEqual([
      '2026-12-07 bio',
      '2026-12-14 residual',
      '2026-12-19 bio',
    ]);
  });

  it('produces the moved collection once the arriving table is there', () => {
    const [moved] = householdCollectionsIn(TRANSITION, FRIDAY_HOUSEHOLD, {
      from: '2026-12-28',
      to: '2027-01-03',
    }).collections;

    expect(moved).toMatchObject({
      date: '2027-01-02',
      nominalDate: '2027-01-01',
      type: 'residual',
      parityEditionId: 'fixture-2026',
      replacementEditionId: 'fixture-2027',
      authorityEditionIds: ['fixture-2027'],
    });
  });

  it('names the table behind an unmoved date in the straddling week', () => {
    const [unmoved] = householdCollectionsIn(TRANSITION, MONDAY_HOUSEHOLD, {
      from: '2026-12-28',
      to: '2026-12-28',
    }).collections;

    /*
     * Nothing moved, and the claim that nothing moved is still a claim — made by the 2027 table, which
     * is the only document enumerating that Monday.
     */
    expect(unmoved).toMatchObject({
      date: '2026-12-28',
      movedFrom: null,
      parityEditionId: 'fixture-2026',
      replacementEditionId: null,
      authorityEditionIds: ['fixture-2027'],
    });
  });
});

/**
 * Attribution and verification follow the evidence, not the calendar.
 *
 * A date whose replacement was published by another edition rests on that edition too. Calling the
 * result verified while the document that decided the day was not, or omitting its link from the
 * disclosure, describes a schedule standing on something it is not standing on.
 */
describe('cross-edition provenance', () => {
  const FRIDAY_HOUSEHOLD: HouseholdConfiguration = { ...MONDAY_HOUSEHOLD, weekday: 5 };
  const JANUARY_SECOND = { from: '2027-01-02', to: '2027-01-02' } as const;

  it('names both the governing edition and the publisher of the replacement', () => {
    expect(
      householdCollectionsIn(TRANSITION, FRIDAY_HOUSEHOLD, JANUARY_SECOND).applicableEditions.map(
        (applicable) => applicable.editionId,
      ),
    ).toEqual(['fixture-2026', 'fixture-2027']);
  });

  it('is not verified while the table that decided the day is unverified', () => {
    const unverifiedPublisher = rulesOf(TRANSITION_2026, {
      ...TRANSITION_2027,
      checks: { table: 'unverified', parityRule: 'unverified', tableLink: 'unverified' },
      verification: 'unverified',
    });
    const result = householdCollectionsIn(unverifiedPublisher, FRIDAY_HOUSEHOLD, JANUARY_SECOND);

    // The date is still served — unreachable is evidence of nothing — but not as verified.
    expect(result.collections.map((collection) => collection.date)).toEqual(['2027-01-02']);
    expect(result.verification).toBe('unverified');
  });

  it('reports the earliest human review date across both, not just the governing one', () => {
    const earlierPublisher = rulesOf(TRANSITION_2026, {
      ...TRANSITION_2027,
      announcementsReviewedThrough: '2026-06-01',
    });
    const { applicableEditions } = householdCollectionsIn(
      earlierPublisher,
      FRIDAY_HOUSEHOLD,
      JANUARY_SECOND,
    );

    expect(announcementsReviewedThroughFor(applicableEditions)).toBe('2026-06-01');
  });

  it('withholds inside the requested range rather than reporting a period that runs backwards', () => {
    const changedPublisher = rulesOf(TRANSITION_2026, {
      ...TRANSITION_2027,
      verification: 'changed',
    });
    const result = householdCollectionsIn(changedPublisher, FRIDAY_HOUSEHOLD, JANUARY_SECOND);

    expect(result.collections).toEqual([]);
    expect(result.verification).toBe('changed');
    expect(result.withheld).toEqual([
      {
        editionId: 'fixture-2027',
        weekYear: 2027,
        from: '2027-01-02',
        to: '2027-01-02',
        reason: 'source_changed',
      },
    ]);
  });

  it('never reports a withheld period outside the range that was asked about', () => {
    const changedPublisher = rulesOf(TRANSITION_2026, {
      ...TRANSITION_2027,
      verification: 'changed',
    });

    for (const weekday of [1, 2, 3, 4, 5, 6, 7] as const) {
      const result = householdCollectionsIn(
        changedPublisher,
        { ...MONDAY_HOUSEHOLD, weekday },
        { from: '2026-12-19', to: '2027-01-31' },
      );

      for (const period of result.withheld) {
        expect(period.from <= period.to).toBe(true);
        expect(period.from >= '2026-12-19').toBe(true);
        expect(period.to <= '2027-01-31').toBe(true);
      }
    }
  });

  it('leaves a December-only Friday window alone when the arriving table has changed', () => {
    const changedPublisher = rulesOf(TRANSITION_2026, {
      ...TRANSITION_2027,
      verification: 'changed',
    });
    const result = householdCollectionsIn(changedPublisher, FRIDAY_HOUSEHOLD, {
      from: '2026-12-19',
      to: '2026-12-31',
    });

    /*
     * The only Friday collection in this window comes from the 2026 table, and the collection the 2027
     * table would have moved lands in January — outside the window entirely. Nothing here depends on
     * the changed edition, so nothing here is coloured by it.
     */
    expect(result.collections.map((collection) => collection.date)).toEqual(['2026-12-24']);
    expect(result.verification).toBe('verified');
    expect(result.withheld).toEqual([]);
    expect(result.applicableEditions.map((applicable) => applicable.editionId)).toEqual([
      'fixture-2026',
    ]);
  });
});

/**
 * Two editions claiming one ISO week-year.
 *
 * The failure nothing notices: both are well formed, both verify, and the bin on screen is whichever
 * one the calculation reached first. A persisted revision history makes this reachable — two rows for
 * one year is exactly what an append-only series produces — so the calculation refuses rather than
 * resolving it by array order.
 */
describe('ambiguous editions', () => {
  const DUPLICATE = edition({
    editionId: 'fixture-2026-revised',
    weekYear: 2026,
    coverage: { from: '2026-01-01', to: '2027-01-03' },
    replacementAuthority: { from: '2026-01-01', to: '2026-12-26' },
    // The opposite assignment, which is what makes the ambiguity visible rather than harmless.
    parity: { even: 'residual', odd: 'bio' },
    revision: '2026.9',
  });

  it('produces no date for the contested week-year and says why', () => {
    const contested = rulesOf(TRANSITION_2026, DUPLICATE, TRANSITION_2027);
    const result = householdCollectionsIn(contested, MONDAY_HOUSEHOLD, {
      from: '2026-12-14',
      to: '2026-12-21',
    });

    expect(result.collections).toEqual([]);
    expect(result.withheld.map((period) => period.reason)).toEqual([
      'ambiguous_edition',
      'ambiguous_edition',
    ]);
  });

  it('gives the same answer whichever order the editions arrive in', () => {
    const forwards = householdCollectionsIn(
      rulesOf(TRANSITION_2026, DUPLICATE, TRANSITION_2027),
      MONDAY_HOUSEHOLD,
      { from: '2026-12-14', to: '2027-01-31' },
    );
    const backwards = householdCollectionsIn(
      rulesOf(TRANSITION_2027, DUPLICATE, TRANSITION_2026),
      MONDAY_HOUSEHOLD,
      { from: '2026-12-14', to: '2027-01-31' },
    );

    expect(forwards).toEqual(backwards);
  });

  it('keeps the uncontested year’s dates', () => {
    const contested = rulesOf(TRANSITION_2026, DUPLICATE, TRANSITION_2027);

    expect(listed(contested, MONDAY_HOUSEHOLD, '2027-01-04', '2027-01-31')).toEqual([
      '2027-01-04 bio',
      '2027-01-11 residual',
      '2027-01-18 bio',
      '2027-01-25 residual',
    ]);
  });

  it('refuses to select a parity edition for a contested week-year', () => {
    expect(editionForDate([TRANSITION_2026, DUPLICATE], '2026-09-21')).toBeNull();
  });
});

/**
 * A non-contiguous record: the real 2026 shape, nothing for 2027, and a 2028 edition whose first
 * Monday is pulled back onto the Saturday before — the same direction the operator's Christmas rows
 * move, landing on a day its own coverage does not begin until.
 */
const DISTANT_2028 = edition({
  editionId: 'fixture-2028',
  weekYear: 2028,
  coverage: { from: '2028-01-03', to: '2028-12-31' },
  replacementAuthority: { from: '2028-01-03', to: '2028-12-31' },
  parity: { even: 'residual', odd: 'bio' },
  revision: '2028.1',
  replacements: [{ nominalDate: '2028-01-03', actualDate: '2028-01-01', reason: 'Neujahr' }],
});

const NON_CONTIGUOUS = rulesOf(TRANSITION_2026, DISTANT_2028);

describe('the answer does not depend on the size of the question', () => {
  /**
   * The invariant, stated once.
   *
   * A narrow range must produce exactly what a containing range produces, filtered by the date the
   * collection actually happens on. Anything else means the view decides the facts — and the narrowest
   * view of all, a single day, is the one a reminder asks for, so a collection that only a wide query
   * can see is a collection nobody is ever reminded about.
   */
  const sameAsFiltered = (
    rules: HouseholdCollectionRules,
    setup: HouseholdConfiguration,
    narrow: { from: string; to: string },
    wide: { from: string; to: string },
  ) => {
    const direct = householdCollectionsIn(rules, setup, narrow).collections;
    const filtered = householdCollectionsIn(rules, setup, wide).collections.filter(
      (collection) => collection.date >= narrow.from && collection.date <= narrow.to,
    );

    return { direct, filtered };
  };

  it('serves a collection displaced onto a day its own coverage has not started on', () => {
    const narrow = householdCollectionsIn(NON_CONTIGUOUS, MONDAY_HOUSEHOLD, {
      from: '2028-01-01',
      to: '2028-01-01',
    });

    expect(narrow.collections).toEqual([
      expect.objectContaining({
        nominalDate: '2028-01-03',
        date: '2028-01-01',
        type: 'bio',
        movedFrom: '2028-01-03',
        parityEditionId: 'fixture-2028',
        replacementEditionId: 'fixture-2028',
      }),
    ]);
    expect(narrow.verification).toBe('verified');
  });

  it('serves it identically from a wide range, a range starting in the gap, and one day', () => {
    const asked = [
      { from: '2028-01-01', to: '2028-01-01' },
      { from: '2027-06-01', to: '2028-01-02' },
      { from: '2026-12-26', to: '2028-01-09' },
      { from: '2027-12-31', to: '2028-01-01' },
    ];

    const landings = asked.map((range) =>
      householdCollectionsIn(NON_CONTIGUOUS, MONDAY_HOUSEHOLD, range)
        .collections.filter((collection) => collection.date === '2028-01-01')
        .map((collection) => `${collection.id}@${collection.date}`),
    );

    expect(landings).toEqual([
      ['calculated:koblenz-servicebetrieb:koblenz-neuendorf:2028-01-03:bio@2028-01-01'],
      ['calculated:koblenz-servicebetrieb:koblenz-neuendorf:2028-01-03:bio@2028-01-01'],
      ['calculated:koblenz-servicebetrieb:koblenz-neuendorf:2028-01-03:bio@2028-01-01'],
      ['calculated:koblenz-servicebetrieb:koblenz-neuendorf:2028-01-03:bio@2028-01-01'],
    ]);
  });

  /**
   * The whole published corpus, every weekday, every day asked for on its own.
   *
   * Deterministic rather than sampled: for each weekday the wide answer is computed once, then every
   * single day in the window is asked for separately and compared. A fixed offset, a clipped search
   * window or a coverage-dependent scope shows up here as a date that one shape finds and the other
   * does not.
   */
  it.each([1, 2, 3, 4, 5, 6, 7] as const)(
    'gives a weekday-%i household the same dates one day at a time as in one request',
    (weekday) => {
      const setup: HouseholdConfiguration = { ...MONDAY_HOUSEHOLD, weekday };
      const wide = { from: '2025-12-20', to: '2028-02-15' };
      const combined = householdCollectionsIn(NON_CONTIGUOUS, setup, wide).collections;

      const oneAtATime: HouseholdCollection[] = [];

      for (let day = wide.from; day <= wide.to; day = addCalendarDays(day, 1)) {
        oneAtATime.push(
          ...householdCollectionsIn(NON_CONTIGUOUS, setup, { from: day, to: day }).collections,
        );
      }

      expect(oneAtATime).toEqual(combined);
      // And nothing was produced twice along the way.
      expect(new Set(combined.map((c) => `${c.id}@${c.date}`)).size).toBe(combined.length);
    },
  );

  it.each([1, 2, 3, 4, 5, 6, 7] as const)(
    'gives a weekday-%i household the same dates across the real year boundary, split or whole',
    (weekday) => {
      const setup: HouseholdConfiguration = { ...MONDAY_HOUSEHOLD, weekday };
      const whole = { from: '2026-12-01', to: '2027-02-28' };
      const combined = householdCollectionsIn(TRANSITION, setup, whole).collections;

      // Adjacent halves joined must be the whole, with no date appearing in both or in neither.
      const joined = [
        ...householdCollectionsIn(TRANSITION, setup, { from: '2026-12-01', to: '2026-12-31' })
          .collections,
        ...householdCollectionsIn(TRANSITION, setup, { from: '2027-01-01', to: '2027-02-28' })
          .collections,
      ];

      expect(joined).toEqual(combined);
    },
  );

  it('does not invent an ordinary collection inside the gap it reports', () => {
    const inGap = householdCollectionsIn(NON_CONTIGUOUS, MONDAY_HOUSEHOLD, {
      from: '2027-01-04',
      to: '2027-12-31',
    });

    expect(inGap.collections).toEqual([]);
    expect(inGap.uncoveredRanges).toEqual([
      { from: '2027-01-04', to: '2027-12-31', arrivals: false, reason: 'interior_gap' },
    ]);
  });

  it('keeps a collection moved out of the asked range out of it', () => {
    // Monday 2026-12-21 is published as moving back to Saturday the 19th.
    const { direct, filtered } = sameAsFiltered(
      TRANSITION,
      MONDAY_HOUSEHOLD,
      { from: '2026-12-21', to: '2026-12-21' },
      { from: '2026-12-01', to: '2026-12-31' },
    );

    expect(direct).toEqual([]);
    expect(filtered).toEqual([]);
  });
});

describe('where an uncovered period sits in the published record', () => {
  it('calls a request wholly inside a hole an interior gap, not the horizon', () => {
    const inGap = householdCollectionsIn(NON_CONTIGUOUS, MONDAY_HOUSEHOLD, {
      from: '2027-05-01',
      to: '2027-05-10',
    });

    expect(inGap.coveredRanges).toEqual([]);
    expect(inGap.uncoveredRanges).toEqual([
      { from: '2027-05-01', to: '2027-05-10', arrivals: false, reason: 'interior_gap' },
    ]);
    expect(inGap.coveredThrough).toBe('2026-12-26');
    expect(
      inGap.uncoveredRanges.map((gap) => uncoveredNoticeKind(gap, inGap.publishedThrough)),
    ).toEqual(['gap']);
  });

  it('calls a request past everything published the horizon', () => {
    const past = householdCollectionsIn(NON_CONTIGUOUS, MONDAY_HOUSEHOLD, {
      from: '2029-01-01',
      to: '2029-01-31',
    });

    expect(past.uncoveredRanges).toEqual([
      { from: '2029-01-01', to: '2029-01-31', arrivals: false, reason: 'after_coverage' },
    ]);
    expect(
      past.uncoveredRanges.map((gap) => uncoveredNoticeKind(gap, past.publishedThrough)),
    ).toEqual(['horizon']);
  });

  it('calls a request before everything published exactly that', () => {
    const before = householdCollectionsIn(NON_CONTIGUOUS, MONDAY_HOUSEHOLD, {
      from: '2024-01-01',
      to: '2024-01-31',
    });

    expect(before.uncoveredRanges).toEqual([
      { from: '2024-01-01', to: '2024-01-31', arrivals: false, reason: 'before_coverage' },
    ]);
    expect(
      before.uncoveredRanges.map((gap) => uncoveredNoticeKind(gap, before.publishedThrough)),
    ).toEqual(['gap']);
  });

  /**
   * The end of the published record, which is not the end of its first contiguous run.
   *
   * A surface saying "nothing is published beyond this yet" is making a claim about where the record
   * stops. `coveredThrough` answers a different question and stops at the first hole, so with a 2026
   * edition and a 2028 one it still names December 2026 — told to somebody with the 2028 dates in
   * front of them, which the page itself disproves.
   */
  it('reports the end of the whole record and the end of its first run separately', () => {
    const across = householdCollectionsIn(NON_CONTIGUOUS, MONDAY_HOUSEHOLD, {
      from: '2026-12-25',
      to: '2029-06-30',
    });

    expect(across.coveredThrough).toBe('2026-12-26');
    expect(across.publishedThrough).toBe('2028-12-31');
  });

  it('names the end of the record for a request lying entirely past it', () => {
    const beyond = householdCollectionsIn(NON_CONTIGUOUS, MONDAY_HOUSEHOLD, {
      from: '2029-01-01',
      to: '2029-01-31',
    });

    expect(
      beyond.uncoveredRanges.map((gap) => uncoveredNoticeKind(gap, beyond.publishedThrough)),
    ).toEqual(['horizon']);
    // The sentence takes this, so the horizon named is the operator's, not the first gap's.
    expect(beyond.publishedThrough).toBe('2028-12-31');
    expect(beyond.coveredThrough).toBe('2026-12-26');
  });

  it('agrees with coveredThrough when the record has no hole in it', () => {
    const contiguous = householdCollectionsIn(TRANSITION, MONDAY_HOUSEHOLD, {
      from: '2026-12-01',
      to: '2028-01-31',
    });

    expect(contiguous.publishedThrough).toBe(contiguous.coveredThrough);
  });

  it('has no end to report when nothing is published', () => {
    const none = householdCollectionsIn({ ...NON_CONTIGUOUS, editions: [] }, MONDAY_HOUSEHOLD, {
      from: '2027-01-01',
      to: '2027-01-31',
    });

    expect(none.publishedThrough).toBeNull();
    expect(none.coveredThrough).toBeNull();
  });

  /**
   * A period with no nominal rules that receives a published collection anyway.
   *
   * The operator moves a date out of a week it publishes into one it does not, and the arrival is as
   * published as any other. "No dates are calculated for that period" would be disproved by the date
   * sitting on screen beside it, so the period says which of the two sentences it needs.
   */
  it('marks an uncovered period a published collection lands in', () => {
    const landing = householdCollectionsIn(NON_CONTIGUOUS, MONDAY_HOUSEHOLD, {
      from: '2028-01-01',
      to: '2028-01-01',
    });

    expect(landing.collections.map((one) => `${one.date}:${one.type}`)).toEqual(['2028-01-01:bio']);
    expect(landing.uncoveredRanges).toEqual([
      { from: '2028-01-01', to: '2028-01-01', arrivals: true, reason: 'interior_gap' },
    ]);
  });

  it('leaves a period nothing lands in unmarked', () => {
    const quiet = householdCollectionsIn(NON_CONTIGUOUS, MONDAY_HOUSEHOLD, {
      from: '2027-05-01',
      to: '2027-05-10',
    });

    expect(quiet.collections).toEqual([]);
    expect(quiet.uncoveredRanges).toEqual([
      { from: '2027-05-01', to: '2027-05-10', arrivals: false, reason: 'interior_gap' },
    ]);
  });

  it('marks the day the collection lands on and not the day it left', () => {
    const nominal = householdCollectionsIn(NON_CONTIGUOUS, MONDAY_HOUSEHOLD, {
      from: '2027-12-27',
      to: '2028-01-02',
    });

    // 2028-01-01 is inside this request and is where the collection arrives.
    expect(nominal.uncoveredRanges.every((gap) => gap.arrivals)).toBe(true);

    const before = householdCollectionsIn(NON_CONTIGUOUS, MONDAY_HOUSEHOLD, {
      from: '2027-12-20',
      to: '2027-12-31',
    });

    expect(before.collections).toEqual([]);
    expect(before.uncoveredRanges.every((gap) => gap.arrivals)).toBe(false);
  });

  it('places each period of a range that spans a hole and runs past the end', () => {
    const across = householdCollectionsIn(NON_CONTIGUOUS, MONDAY_HOUSEHOLD, {
      from: '2025-11-01',
      to: '2029-06-30',
    });

    expect(across.uncoveredRanges).toEqual([
      { from: '2025-11-01', to: '2025-12-31', arrivals: false, reason: 'before_coverage' },
      /*
       * The hole opens where the 2026 table's authority ends, not where its parity rule does — and it
       * is not silent: the 2028 table moves its New Year Monday back onto 2028-01-01, inside this
       * period. A period with no nominal rules still receiving a published collection is exactly the
       * case the two gap sentences exist to tell apart.
       */
      { from: '2026-12-27', to: '2028-01-02', arrivals: true, reason: 'interior_gap' },
      { from: '2029-01-01', to: '2029-06-30', arrivals: false, reason: 'after_coverage' },
    ]);
    // Each period speaks for itself, in one answer: a silence, a silence that still receives a moved
    // collection, and the horizon.
    expect(
      across.uncoveredRanges.map((gap) => uncoveredNoticeKind(gap, across.publishedThrough)),
    ).toEqual(['gap', 'gapWithArrivals', 'horizon']);
    // And the collection the middle period receives really is in the answer, on its landing date.
    expect(across.collections.filter((one) => one.date === '2028-01-01')).toHaveLength(1);
  });

  it('reports a fully covered range as having no uncovered period at all', () => {
    const covered = householdCollectionsIn(TRANSITION, MONDAY_HOUSEHOLD, {
      from: '2026-03-01',
      to: '2026-03-31',
    });

    expect(covered.uncoveredRanges).toEqual([]);
    expect(covered.limitedCoverage).toBe(false);
  });
});

describe('two editions sharing one identity', () => {
  /**
   * Malformed, refused wherever rules are admitted — and the calculation must still not resolve it
   * silently, because "refused upstream" is a claim about a boundary rather than about this function.
   *
   * The reviewer's case: one id on two different week-years, the December one unverified and the
   * arriving one verified. Collapsing them by id left the verified survivor speaking for both, so a
   * December date calculated from an unchecked transcription came back `verified` with a single
   * applicable edition that did not even name the evidence used.
   */
  const CONTESTED = rulesOf(
    { ...TRANSITION_2026, editionId: 'shared', verification: 'unverified' },
    { ...TRANSITION_2027, editionId: 'shared' },
  );

  it('reports both as required rather than letting the later one stand for the earlier', () => {
    const result = householdCollectionsIn(CONTESTED, MONDAY_HOUSEHOLD, {
      from: '2026-12-28',
      to: '2027-01-04',
    });

    expect(result.applicableEditions.map((edition) => edition.revision).sort()).toEqual([
      '2026.1',
      '2027.1',
    ]);
    expect(result.verification).toBe('unverified');
  });

  it('does not depend on the order the two arrive in', () => {
    const reversed = rulesOf(
      { ...TRANSITION_2027, editionId: 'shared' },
      { ...TRANSITION_2026, editionId: 'shared', verification: 'unverified' },
    );
    const range = { from: '2026-12-28', to: '2027-01-04' };

    expect(householdCollectionsIn(reversed, MONDAY_HOUSEHOLD, range)).toEqual(
      householdCollectionsIn(CONTESTED, MONDAY_HOUSEHOLD, range),
    );
  });

  it('still reports the unverified December dependency when only December is asked for', () => {
    const result = householdCollectionsIn(CONTESTED, MONDAY_HOUSEHOLD, {
      from: '2026-12-01',
      to: '2026-12-20',
    });

    expect(result.verification).toBe('unverified');
  });
});

/**
 * A collection that lands past the end of the published record.
 *
 * The operator moves a December Monday into January, so the arrival is later than the last nominal day
 * any table covers. Both facts are true at once — complete coverage stops on December 31st, and a
 * verified collection happens on January 5th — and a surface that keeps only the first prints "nothing
 * is published beyond this" directly beside the arriving date.
 */
describe('a published collection beyond the end of the record', () => {
  const MOVED_PAST_THE_END = rulesOf(
    edition({
      editionId: 'fixture-2028',
      weekYear: 2028,
      coverage: { from: '2028-01-03', to: '2028-12-31' },
      replacementAuthority: { from: '2028-01-03', to: '2028-12-31' },
      parity: { even: 'residual', odd: 'bio' },
      revision: '2028.1',
      // ISO week 52 of 2028 is even, so this Monday is the residual bin under the inverted parity.
      replacements: [
        { nominalDate: '2028-12-25', actualDate: '2029-01-05', reason: 'Weihnachten' },
      ],
    }),
  );

  const dayOf = (date: string) =>
    householdCollectionsIn(MOVED_PAST_THE_END, MONDAY_HOUSEHOLD, { from: date, to: date });

  it('serves the moved collection on the day it lands, past the nominal horizon', () => {
    const landing = dayOf('2029-01-05');

    expect(landing.collections).toEqual([
      expect.objectContaining({
        nominalDate: '2028-12-25',
        date: '2029-01-05',
        type: 'residual',
        movedFrom: '2028-12-25',
      }),
    ]);
    expect(landing.verification).toBe('verified');
  });

  /** One moved date is not a published year. The record still ends where its last table ends. */
  it('does not let the arrival extend the published record', () => {
    expect(dayOf('2029-01-05').publishedThrough).toBe('2028-12-31');
    expect(dayOf('2029-01-05').coveredThrough).toBe('2028-12-31');
    expect(dayOf('2029-01-05').uncoveredRanges).toEqual([
      { from: '2029-01-05', to: '2029-01-05', arrivals: true, reason: 'after_coverage' },
    ]);
  });

  /**
   * The finding: the period is past the horizon *and* receives a collection, and the notice has to
   * say so. Keyed on the reason alone, this period got the plain horizon sentence — "the operator has
   * not published holiday changes beyond that yet" — on the same screen as the date it had moved.
   */
  it('names the horizon and the arrival together', () => {
    const landing = dayOf('2029-01-05');

    expect(
      landing.uncoveredRanges.map((gap) => uncoveredNoticeKind(gap, landing.publishedThrough)),
    ).toEqual(['horizonWithArrivals']);
  });

  it('keeps the plain horizon sentence for a tail that receives nothing', () => {
    const empty = householdCollectionsIn(MOVED_PAST_THE_END, MONDAY_HOUSEHOLD, {
      from: '2029-02-01',
      to: '2029-02-28',
    });

    expect(empty.collections).toEqual([]);
    expect(
      empty.uncoveredRanges.map((gap) => uncoveredNoticeKind(gap, empty.publishedThrough)),
    ).toEqual(['horizon']);
  });

  it('separates a covered part from an arriving tail in one mixed range', () => {
    const mixed = householdCollectionsIn(MOVED_PAST_THE_END, MONDAY_HOUSEHOLD, {
      from: '2028-12-18',
      to: '2029-01-31',
    });

    expect(mixed.coveredRanges).toEqual([{ from: '2028-12-18', to: '2028-12-31' }]);
    expect(
      mixed.uncoveredRanges.map((gap) => ({
        gap: `${gap.from}..${gap.to}`,
        notice: uncoveredNoticeKind(gap, mixed.publishedThrough),
      })),
    ).toEqual([{ gap: '2029-01-01..2029-01-31', notice: 'horizonWithArrivals' }]);
    // The arrival really is in the answer the sentence sits beside.
    expect(mixed.collections.filter((one) => one.date === '2029-01-05')).toHaveLength(1);
  });

  /** A collection moved back before the record opens is the same question at the other end. */
  it('calls an arrival before the first coverage boundary a gap with arrivals', () => {
    const early = rulesOf(
      edition({
        editionId: 'fixture-2028',
        weekYear: 2028,
        coverage: { from: '2028-01-03', to: '2028-12-31' },
        replacementAuthority: { from: '2028-01-03', to: '2028-12-31' },
        parity: { even: 'residual', odd: 'bio' },
        revision: '2028.1',
        replacements: [{ nominalDate: '2028-01-03', actualDate: '2028-01-01', reason: 'Neujahr' }],
      }),
    );

    const landing = householdCollectionsIn(early, MONDAY_HOUSEHOLD, {
      from: '2028-01-01',
      to: '2028-01-01',
    });

    expect(landing.collections).toHaveLength(1);
    expect(
      landing.uncoveredRanges.map((gap) => uncoveredNoticeKind(gap, landing.publishedThrough)),
    ).toEqual(['gapWithArrivals']);
  });

  /**
   * With nothing published there is no date to name, so the period describes its own days.
   *
   * This is the guard both surfaces used to carry themselves; it lives in the shared answer now, and a
   * surface that asked for the horizon sentence here would have had nothing to put in it.
   */
  it('describes its own days when the record has no end to name', () => {
    const nothing = householdCollectionsIn(rulesOf(), MONDAY_HOUSEHOLD, {
      from: '2029-01-01',
      to: '2029-01-31',
    });

    expect(nothing.publishedThrough).toBeNull();
    expect(
      nothing.uncoveredRanges.map((gap) => uncoveredNoticeKind(gap, nothing.publishedThrough)),
    ).toEqual(['gap']);
  });
});

it.each(['grey', 'unsure', null] as const)(
  'the calculator itself withholds the full range for profile %s',
  (profile) => {
    const result = householdCollectionsIn(
      RULES,
      { ...MONDAY_HOUSEHOLD, profile },
      { from: '2026-12-01', to: '2026-12-26' },
    );
    expect(result.collections).toEqual([]);
    expect(result.coveredRanges).toEqual([]);
    expect(result.verification).toBe('unverified');
  },
);
