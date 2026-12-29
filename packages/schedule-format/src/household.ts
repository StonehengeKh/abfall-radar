import {
  type CollectionEvent,
  eligibleHousehold,
  type HouseholdBin,
  type HouseholdBinSetup,
  type HouseholdCollectionRules,
  type HouseholdConfiguration,
  type HouseholdRuleEdition,
  type IsoWeekday,
  type RuleVerification,
  wasteLabels,
} from '@abfall-radar/domain';
import { addCalendarDays, type IsoDate } from './source-day';

/**
 * Calculating the two household bins the municipality publishes no calendar for.
 *
 * Pure arithmetic over published rules: no request, no parsing, no storage, no clock. The rules arrive
 * from the server, the weekday from the person, and the range from the surface asking — so the same
 * three inputs produce the same dates in the popup, on the website and in a reminder.
 *
 * What makes this honest rather than plausible is where it **stops**, and a date needs **two** separate
 * published statements before it can stop anywhere:
 *
 * 1. a **parity rule** for its ISO week-year, which says which bin that week carries, and
 * 2. a **replacement table** that is authoritative for that nominal date, which says whether the
 *    operator moved it.
 *
 * The two are published separately and arrive separately, and the second is the one that is easy to
 * lose: an operator states the parity for a whole year, then publishes the holiday table for the
 * *arriving* year describing the week that straddles New Year. Holding the two apart is what stops a
 * public holiday being presented as an ordinary collection day — on 2027-01-01 the parity rule of the
 * outgoing edition is perfectly intact and says "Restabfall", and only the arriving edition's table
 * says the lorry comes on the Saturday instead.
 *
 * So a day is covered only where both statements exist. Where either is missing the day is reported as
 * uncovered rather than calculated, because a generated date is indistinguishable from a transcribed
 * one once it is on screen.
 */

/** The ISO week number and its year, which is not always the calendar year of the date. */
interface IsoWeek {
  readonly year: number;
  readonly week: number;
  readonly weekday: IsoWeekday;
}

/** An inclusive run of calendar dates. `from` is never after `to`. */
export interface DateRange {
  readonly from: IsoDate;
  readonly to: IsoDate;
}

const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Parses `YYYY-MM-DD` into UTC midnight.
 *
 * UTC deliberately: these are calendar dates, and the moment a date becomes a local `Date` the device's
 * zone can move it a day. Every calculation below is on calendar dates alone.
 */
const toUtcDate = (date: IsoDate): Date | null => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);

  if (match === null) {
    return null;
  }

  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const parsed = new Date(Date.UTC(year, month - 1, day));

  // Rejects a date that does not exist — `2026-02-30` would otherwise roll into March.
  return parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
    ? parsed
    : null;
};

const toIsoDate = (value: Date): IsoDate => value.toISOString().slice(0, 10);

/** Calendar dates compare lexicographically, so the later and earlier of two are plain comparisons. */
const maxOf = (left: IsoDate, right: IsoDate): IsoDate => (left > right ? left : right);

const minOf = (left: IsoDate, right: IsoDate): IsoDate => (left < right ? left : right);

const contains = (range: DateRange, date: IsoDate): boolean =>
  date >= range.from && date <= range.to;

/**
 * Overlapping and touching ranges merged into the fewest that describe the same days.
 *
 * Touching counts: an edition ending on a Sunday and the next beginning on the Monday leave no day
 * between them, and reporting two periods there would invent a gap nobody has.
 */
const mergeRanges = (ranges: readonly DateRange[]): DateRange[] => {
  const ordered = ranges
    .filter((range) => range.from <= range.to)
    .sort((left, right) => left.from.localeCompare(right.from));
  const merged: DateRange[] = [];

  for (const range of ordered) {
    const last = merged[merged.length - 1];

    if (last !== undefined && range.from <= addCalendarDays(last.to, 1)) {
      merged[merged.length - 1] = { from: last.from, to: maxOf(last.to, range.to) };

      continue;
    }

    merged.push(range);
  }

  return merged;
};

/** The days two sets of ranges have in common. Both sides are merged first, so the result is too. */
const intersectRanges = (left: readonly DateRange[], right: readonly DateRange[]): DateRange[] => {
  const result: DateRange[] = [];

  for (const first of mergeRanges(left)) {
    for (const second of mergeRanges(right)) {
      const from = maxOf(first.from, second.from);
      const to = minOf(first.to, second.to);

      if (from <= to) {
        result.push({ from, to });
      }
    }
  }

  return mergeRanges(result);
};

/** The part of `within` that `covered` does not describe, in order. */
const complementOf = (covered: readonly DateRange[], within: DateRange): DateRange[] => {
  const gaps: DateRange[] = [];
  let cursor = within.from;

  for (const range of mergeRanges(covered)) {
    if (range.to < cursor) {
      continue;
    }

    if (range.from > cursor) {
      gaps.push({ from: cursor, to: addCalendarDays(minOf(range.from, within.to), -1) });
    }

    cursor = addCalendarDays(range.to, 1);

    if (cursor > within.to) {
      return gaps;
    }
  }

  if (cursor <= within.to) {
    gaps.push({ from: cursor, to: within.to });
  }

  return gaps;
};

/**
 * The ISO-8601 week of a calendar date.
 *
 * The standard definition, computed rather than formatted: the week a date belongs to is the week of
 * the Thursday in that date's Monday-to-Sunday week, and week 1 is the week containing 4 January. That
 * is why the ISO year can differ from the calendar year — 2026-12-28 is in ISO week 53 of 2026, while
 * 2027-01-01 is in that same week.
 *
 * `Intl` is not used here: it formats, and a week number is arithmetic that must not depend on a
 * locale's idea of when a week starts.
 */
export const isoWeekOf = (date: IsoDate): IsoWeek | null => {
  const parsed = toUtcDate(date);

  if (parsed === null) {
    return null;
  }

  // `getUTCDay()` counts Sunday as 0; ISO counts Monday as 1 and Sunday as 7.
  const weekday = ((parsed.getUTCDay() + 6) % 7) + 1;
  const thursday = new Date(parsed.getTime() + (4 - weekday) * MILLISECONDS_PER_DAY);
  const year = thursday.getUTCFullYear();
  const firstThursday = new Date(Date.UTC(year, 0, 4));
  const firstWeekday = ((firstThursday.getUTCDay() + 6) % 7) + 1;
  const week1Monday = new Date(firstThursday.getTime() - (firstWeekday - 1) * MILLISECONDS_PER_DAY);
  const week =
    Math.round((thursday.getTime() - week1Monday.getTime()) / (7 * MILLISECONDS_PER_DAY)) + 1;

  return { year, week, weekday: weekday as IsoWeekday };
};

/**
 * Which edition's parity rule governs a nominal date.
 *
 * Selection is by **ISO week-year**, never by calendar year. The operator of the first integrated
 * municipality explains the difference in its own words: 2026 has 53 weeks, so ISO 2026-W53 and
 * ISO 2027-W01 are consecutive odd weeks, and the parity is inverted for 2027 to keep the bins
 * alternating. A date in that 53rd week is therefore still governed by the older edition even though
 * its calendar year has already turned.
 *
 * Three outcomes rather than two, because "no edition" and "two editions" are different problems with
 * different honest answers. Two editions claiming one week-year is a contradiction in the input, and
 * resolving it by taking whichever came first in an array would make the bin on screen depend on the
 * order a server happened to serialize its rows in. No edition is ever inferred from a neighbour: a
 * date whose week-year has no published edition produces nothing at all.
 */
export type ParityEditionResolution =
  | { readonly kind: 'none' }
  | {
      readonly kind: 'ambiguous';
      readonly weekYear: number;
      readonly editions: readonly HouseholdRuleEdition[];
    }
  | { readonly kind: 'edition'; readonly edition: HouseholdRuleEdition };

export const resolveParityEdition = (
  editions: readonly HouseholdRuleEdition[],
  date: IsoDate,
): ParityEditionResolution => {
  const isoWeek = isoWeekOf(date);

  if (isoWeek === null) {
    return { kind: 'none' };
  }

  const matching = editions.filter((edition) => edition.weekYear === isoWeek.year);

  if (matching.length > 1) {
    return { kind: 'ambiguous', weekYear: isoWeek.year, editions: matching };
  }

  const edition = matching[0];

  return edition === undefined || !contains(edition.coverage, date)
    ? { kind: 'none' }
    : { kind: 'edition', edition };
};

/**
 * The edition that governs a nominal date, or `null` when none unambiguously does.
 *
 * Kept as the narrow answer most callers want. An ambiguous week-year reports `null` here rather than
 * a guess, which is the same refusal the calculation makes.
 */
export const editionForDate = (
  editions: readonly HouseholdRuleEdition[],
  date: IsoDate,
): HouseholdRuleEdition | null => {
  const resolved = resolveParityEdition(editions, date);

  return resolved.kind === 'edition' ? resolved.edition : null;
};

/**
 * The editions whose replacement table is authoritative for a nominal date.
 *
 * Authority is a statement of **completeness**: inside this range the edition's table lists every
 * collection the operator moves, so a nominal date with no row is one the operator leaves alone. That
 * is the only reading under which an absent row means anything at all, and it is why authority is
 * published data rather than an inference from the rows that happen to be present.
 *
 * Usually one. Two is legitimate where published tables overlap — the operator describes the week
 * straddling New Year in both the outgoing and the arriving year's table — and they are then required
 * to agree.
 */
export const replacementAuthoritiesFor = (
  editions: readonly HouseholdRuleEdition[],
  date: IsoDate,
): HouseholdRuleEdition[] =>
  editions.filter((edition) => contains(edition.replacementAuthority, date));

/** The bin an edition's parity rule assigns to a date's week, or `null` when the date cannot be read. */
export const wasteTypeForDate = (
  edition: Pick<HouseholdRuleEdition, 'parity'>,
  date: IsoDate,
): HouseholdBin | null => {
  const isoWeek = isoWeekOf(date);

  return isoWeek === null
    ? null
    : isoWeek.week % 2 === 0
      ? edition.parity.even
      : edition.parity.odd;
};

/**
 * The calendar days an ISO week-year contains: the Monday of its week 1 to the Sunday of its last.
 *
 * Needed because an edition's declared coverage and the week-year it governs are not the same set of
 * days, and only their overlap is real. An edition for 2031 whose coverage runs to 2032-01-02 governs
 * nothing after 2031-12-28, because the days after that belong to ISO 2032-W01 and the edition for
 * that week-year may not exist or may state the opposite rule. Counting those days as covered would
 * report "no collection" for days nothing governs.
 */
export const isoWeekYearRange = (year: number): DateRange => {
  const startOf = (weekYear: number): Date => {
    const fourth = new Date(Date.UTC(weekYear, 0, 4));
    const weekday = ((fourth.getUTCDay() + 6) % 7) + 1;

    return new Date(fourth.getTime() - (weekday - 1) * MILLISECONDS_PER_DAY);
  };

  return {
    from: toIsoDate(startOf(year)),
    to: toIsoDate(new Date(startOf(year + 1).getTime() - MILLISECONDS_PER_DAY)),
  };
};

/** The days an edition actually governs: its coverage, bounded by its own ISO week-year. */
const governedRange = (edition: HouseholdRuleEdition): DateRange[] =>
  intersectRanges([edition.coverage], [isoWeekYearRange(edition.weekYear)]);

/**
 * Every day both a parity rule and an authoritative replacement table describe, in order.
 *
 * The intersection of two independently published things, which is the whole point: a parity rule
 * reaching into January says nothing about whether January's collections were moved, and a table
 * covering a week whose parity nobody has published cannot be turned into a bin. Only where the two
 * overlap is there a date to calculate.
 */
export const evidenceCoverage = (editions: readonly HouseholdRuleEdition[]): DateRange[] =>
  intersectRanges(
    editions.flatMap(governedRange),
    editions.map((edition) => edition.replacementAuthority),
  );

/**
 * The nominal collection dates for a weekday, from `from` through `to` inclusive.
 *
 * Nominal means "before the municipality moves it": the parity rule and the household's weekday decide
 * these, and only then does the published table replace individual dates.
 */
const nominalDates = (weekday: IsoWeekday, from: IsoDate, to: IsoDate): IsoDate[] => {
  const start = toUtcDate(from);
  const end = toUtcDate(to);

  if (start === null || end === null || start.getTime() > end.getTime()) {
    return [];
  }

  const startWeekday = ((start.getUTCDay() + 6) % 7) + 1;
  const offset = (weekday - startWeekday + 7) % 7;
  const dates: IsoDate[] = [];

  for (
    let current = new Date(start.getTime() + offset * MILLISECONDS_PER_DAY);
    current.getTime() <= end.getTime();
    current = new Date(current.getTime() + 7 * MILLISECONDS_PER_DAY)
  ) {
    dates.push(toIsoDate(current));
  }

  return dates;
};

/**
 * A calculated household collection, with the published statements it rests on named.
 *
 * `nominalDate` travels with it because it is what the waste type was decided from, and because a
 * surface explaining a moved collection has to be able to say what it was moved from. `movedFrom` is
 * the same value, present only when the date really was replaced, so a caller can say "moved" without
 * comparing two fields itself.
 *
 * The three edition references are separate because they are separate pieces of evidence and fail
 * separately. A collection in ISO 2026-W53 takes its bin from the 2026 edition and its date from the
 * 2027 edition's table — naming only one of them would let a surface attribute, verify or disclose the
 * wrong document.
 */
export interface HouseholdCollection {
  readonly id: string;
  readonly date: IsoDate;
  readonly type: HouseholdBin;
  readonly nominalDate: IsoDate;
  readonly movedFrom: IsoDate | null;
  /** The holiday the operator named for the replacement, when there was one. */
  readonly reason: string | null;
  /** The edition whose parity rule decided the waste type. */
  readonly parityEditionId: string;
  /**
   * Every edition whose table had to be authoritative for this nominal date, moved or not.
   *
   * Present even when nothing was moved: "the operator leaves this date alone" is a claim, and it is
   * this table that makes it.
   */
  readonly authorityEditionIds: readonly string[];
  /** The edition that published the applied replacement, or `null` when the date was not moved. */
  readonly replacementEditionId: string | null;
}

/**
 * A period inside the requested range whose dates are deliberately not produced, and why.
 *
 * Always inside the requested range and never inverted: this is shown to somebody as "these days are
 * missing", so a period running backwards or naming days nobody asked about is worse than no period at
 * all.
 */
export interface WithheldEditionPeriod {
  readonly editionId: string;
  readonly weekYear: number;
  readonly from: IsoDate;
  readonly to: IsoDate;
  /**
   * `source_changed`: the operator has published something the transcription no longer matches.
   * `ambiguous_replacement`: two authoritative tables describe the same nominal date differently.
   * `ambiguous_edition`: two editions claim the same ISO week-year, so neither parity rule is used.
   */
  readonly reason: 'source_changed' | 'ambiguous_replacement' | 'ambiguous_edition';
}

/**
 * Why a part of a requested range produces nothing, judged against **all** published evidence.
 *
 * Not against the part of the evidence the request happens to overlap. A request lying wholly inside a
 * hole between two editions covers nothing, and a classification derived from that clipped result can
 * only see an empty covered list — from which "this is everything after the end of publication" and
 * "this is a hole with more published on the far side" are indistinguishable. They are different
 * statements to a reader, and only one of them can be true.
 *
 * - `before_coverage`: earlier than anything published.
 * - `interior_gap`: between two published periods. Later dates exist and are on screen.
 * - `after_coverage`: later than everything published — the publication horizon, and the only one of
 *   the three a surface may describe as "nothing has been published beyond this yet".
 */
export type UncoveredReason = 'before_coverage' | 'interior_gap' | 'after_coverage';

export interface UncoveredPeriod extends DateRange {
  readonly reason: UncoveredReason;
  /**
   * Whether a published replacement lands inside this period after all.
   *
   * A period with no nominal rules can still receive a collection: the operator moves a date from a
   * week it does publish into one it does not, and that arrival is as published as any other. Saying
   * "no dates are calculated for this period" beside one of them on screen is false, so the period
   * carries the fact rather than each surface inferring it from the collection list and arriving at a
   * different answer.
   */
  readonly arrivals: boolean;
}

/**
 * Places each uncovered period relative to the whole published record.
 *
 * `evidence` is the complete coverage of every edition, unclipped, which is what makes the leading,
 * interior and trailing cases distinguishable at all.
 */
const classifyUncovered = (
  gaps: readonly DateRange[],
  evidence: readonly DateRange[],
  landings: readonly IsoDate[] = [],
): UncoveredPeriod[] => {
  const earliest = evidence[0]?.from ?? null;
  const latest = evidence[evidence.length - 1]?.to ?? null;

  return gaps.map((gap) => ({
    ...gap,
    arrivals: landings.some((date) => date >= gap.from && date <= gap.to),
    reason:
      earliest === null || latest === null
        ? // Nothing is published at all, so there is no horizon to be past and no hole to be inside.
          'after_coverage'
        : gap.to < earliest
          ? 'before_coverage'
          : gap.from > latest
            ? 'after_coverage'
            : 'interior_gap',
  }));
};

/**
 * What a range can produce.
 *
 * `collections` holds the ones whose **actual** date falls inside the requested range — the date the
 * operator collects, not the one the regular rule would have produced. That distinction is the whole
 * point: Easter moves a Monday collection onto the Saturday before, so a surface asking about that
 * Saturday must be given it, and a surface asking about the Monday must not.
 *
 * Coverage is stated as the actual intervals rather than as one span, because the published editions
 * are not required to be contiguous and a hole between them is a real answer. A single span across a
 * missing year would report "covered" for a period nothing describes, and "no collection" and "no
 * published rule" are different statements about the same empty space.
 */
export interface HouseholdScheduleResult {
  readonly collections: readonly HouseholdCollection[];
  /** The parts of the requested range both a parity rule and an authoritative table describe. */
  readonly coveredRanges: readonly DateRange[];
  /**
   * The parts of it they do not, each placed against the whole published record.
   *
   * Carrying the reason here rather than letting a surface infer it is the point: the inference needs
   * evidence the result would otherwise have thrown away.
   */
  readonly uncoveredRanges: readonly UncoveredPeriod[];
  /** True when any part of the requested range is uncovered. */
  readonly limitedCoverage: boolean;
  /**
   * The last date the published editions cover **without a gap**, or `null` when none do.
   *
   * The end of the contiguous run, not the maximum: editions that skip a period describe two separate
   * things, and claiming coverage across the hole between them would be the one claim this whole
   * module exists to avoid.
   */
  readonly coveredThrough: IsoDate | null;
  /**
   * The last date **any** published edition covers, or `null` when none do.
   *
   * `coveredThrough` answers a different question — where the contiguous run from the earliest
   * covered day ends — and the two are the same number only for a record with no holes. A surface
   * saying "nothing is published beyond this yet" is making a claim about the end of the record, so
   * it needs this one: with a 2026 edition and a 2028 edition, `coveredThrough` is still in 2026, and
   * telling somebody the operator has published nothing past December 2026 while the 2028 dates are
   * on screen is a statement the page itself disproves.
   */
  readonly publishedThrough: IsoDate | null;
  /**
   * The three-way state of the editions this answer actually rests on — and of no others.
   *
   * Scoped to the evidence each produced or withheld date depends on. A newly published next year says
   * nothing whatsoever about the year a household is living in, and letting it speak for that year is
   * precisely how an unchanged transcription starts reporting itself as out of date. Equally, a date
   * is never `verified` while any document it needed is not: the parity rule being intact is only half
   * of what put a collection on a particular day.
   */
  readonly verification: RuleVerification;
  /** Periods inside the range whose dates are deliberately not produced, and why. */
  readonly withheld: readonly WithheldEditionPeriod[];
  /**
   * What a surface has to disclose about the editions this range actually rests on.
   *
   * Carried on the result rather than looked up again by each application, so the website, the popup
   * and a reminder cannot drift into describing different editions than the ones their dates came
   * from.
   */
  readonly applicableEditions: readonly ApplicableEdition[];
}

/** One edition a surface must attribute, reduced to what it has to say out loud. */
export interface ApplicableEdition {
  readonly editionId: string;
  readonly weekYear: number;
  readonly revision: string;
  readonly verification: RuleVerification;
  readonly announcementsReviewedThrough: IsoDate;
  /** The published document this edition's replacements were transcribed from. */
  readonly replacementsSourceUrl: string;
}

/**
 * A stable identity for a calculated collection.
 *
 * Built from the household's own identifiers and the **nominal** date, so a collection keeps its
 * identity when the municipality moves it: the same collection on a new date is the same collection,
 * and a surface that re-renders after the rules refresh does not see one vanish and another appear.
 *
 * `calculated:` leads the identifier so it can never be mistaken for an official event's id — the two
 * live in one ordered list, and an id is what deduplication and reminders key on.
 */
const identityFor = (setup: HouseholdBinSetup, nominalDate: IsoDate, type: HouseholdBin): string =>
  `calculated:${setup.providerId}:${setup.serviceAreaId}:${nominalDate}:${type}`;

/** What one edition's table says about one nominal date, inside the range it is authoritative for. */
interface Assertion {
  readonly edition: HouseholdRuleEdition;
  readonly actualDate: IsoDate;
  readonly reason: string | null;
}

/**
 * The household's collections in a range, from published rules and a confirmed weekday.
 *
 * The order of operations is the municipality's own: assign the bin from the nominal week, **then**
 * apply at most one published replacement to the date. A replacement never changes the waste type, so a
 * Bioabfall collection moved from an even week into an odd one is still Bioabfall — which is exactly
 * what the operator's notices say happens at Easter.
 *
 * Every nominal date is resolved against both kinds of evidence independently, and a date survives
 * only when both are present and neither has been superseded:
 *
 * - **no parity edition** for its week-year, or none covering it — nothing is produced, and nothing is
 *   inferred from the neighbouring year, whose rule may well be the opposite one;
 * - **no authoritative table** — nothing is produced, because no document says whether the operator
 *   moved it, and the absence of a row in a table that does not reach this date is not evidence;
 * - **either document `changed`** — withheld for the period it affects, and for no other;
 * - **two authoritative tables disagreeing** — withheld, because guessing which publication won would
 *   be inventing a collection day.
 *
 * The search runs over a **widened** nominal window before the results are cut back to the requested
 * range by their actual dates. Without that, a collection the operator moved *into* the range would be
 * missed: asking about Saturday 2026-03-28 alone would find no Monday to move, and the Easter
 * Vorverlegung — the one case the operator publishes a notice about — would silently produce nothing.
 * The widening is the largest displacement the rules themselves contain, so it is bounded by the data
 * rather than by a guess.
 */
export const householdCollectionsIn = (
  rules: HouseholdCollectionRules,
  setup: HouseholdConfiguration,
  range: DateRange,
): HouseholdScheduleResult => {
  const requested: DateRange = range;
  const everything: readonly DateRange[] =
    requested.from <= requested.to ? [{ from: requested.from, to: requested.to }] : [];

  const nothing = (
    coveredThrough: IsoDate | null,
    evidence: readonly DateRange[] = [],
  ): HouseholdScheduleResult => ({
    collections: [],
    coveredRanges: [],
    uncoveredRanges: classifyUncovered(everything, evidence),
    limitedCoverage: true,
    coveredThrough,
    publishedThrough: evidence[evidence.length - 1]?.to ?? null,
    verification: 'unverified',
    withheld: [],
    applicableEditions: [],
  });

  if (!eligibleHousehold(setup, setup) || rules.providerId !== setup.providerId) {
    // A weekday is a fact about one address under one operator. Another operator's rules cannot be
    // applied to it, however similar they look.
    return nothing(null);
  }

  /*
   * Ordered by week-year and then by identity, so nothing downstream can depend on the order the
   * editions happened to arrive in. The identity tie-break only matters for input this calculation
   * refuses anyway, and refusing it deterministically is the point.
   */
  const editions = [...rules.editions].sort(
    (left, right) =>
      left.weekYear - right.weekYear || left.editionId.localeCompare(right.editionId),
  );

  if (editions.length === 0) {
    return nothing(null);
  }

  const evidence = evidenceCoverage(editions);
  const coveredThrough = evidence[0]?.to ?? null;
  const publishedThrough = evidence[evidence.length - 1]?.to ?? null;

  if (requested.from > requested.to) {
    return nothing(coveredThrough, evidence);
  }

  const coveredRanges = intersectRanges(evidence, everything);
  /*
   * The uncovered periods are classified at the end rather than here, because one of the things they
   * have to say about themselves — whether a published collection lands inside them after all — is not
   * known until the collections are.
   */
  const uncoveredGaps = complementOf(coveredRanges, requested);
  const limitedCoverage = uncoveredGaps.length > 0;

  /*
   * The requested range itself, and never the part of it the evidence happens to cover.
   *
   * Scoping the search to the covered part made the answer depend on the size of the question: a
   * collection the operator moved into the range from a nominal date the evidence does not otherwise
   * reach would appear in a wide query and vanish from a one-day one — and a one-day query is exactly
   * the shape a reminder asks. The requested range is the only honest scope; whether each individual
   * nominal date has the evidence it needs is decided per date, below.
   */
  const from = requested.from;
  const to = requested.to;

  /**
   * How far any published replacement moves a collection, in days, across **every** edition.
   *
   * Read from the data rather than assumed, and taken over all editions at once because a replacement
   * published in one year's table can move a collection governed by another year's parity — which is
   * exactly what the New Year row does.
   */
  const maxDisplacement = editions
    .flatMap((edition) => edition.replacements)
    .reduce((widest, replacement) => {
      const nominal = toUtcDate(replacement.nominalDate);
      const actual = toUtcDate(replacement.actualDate);

      if (nominal === null || actual === null) {
        return widest;
      }

      const days = Math.abs(actual.getTime() - nominal.getTime()) / MILLISECONDS_PER_DAY;

      return days > widest ? days : widest;
    }, 0);

  const searchFrom = addCalendarDays(from, -maxDisplacement);
  const searchTo = addCalendarDays(to, maxDisplacement);

  const withheld = new Map<string, WithheldEditionPeriod>();
  const required = new Map<string, HouseholdRuleEdition>();

  /**
   * What distinguishes one piece of evidence from another here.
   *
   * Not the edition id alone. Two editions sharing an id — which is malformed, and refused wherever
   * rules are admitted, but must not be *silently* resolved here — would collapse into one entry, and
   * the survivor's verification would speak for both. An unverified December dependency overwritten
   * by a verified next year is an answer reported as verified on evidence nobody checked. Keyed by
   * the whole identity instead, so a contested id yields two required editions and the combined
   * verdict is the honest one.
   *
   * `\u0000` cannot occur in any of the parts, so no two distinct identities can collide.
   */
  const identityOf = (edition: HouseholdRuleEdition): string =>
    [edition.editionId, edition.weekYear, edition.revision].join('\u0000');

  const requireEditions = (needed: readonly HouseholdRuleEdition[]): void => {
    for (const edition of needed) {
      required.set(identityOf(edition), edition);
    }
  };

  /**
   * Records a withheld period, bounded by the days the withheld collection could have occupied.
   *
   * The nominal date and the date the transcription would have placed it on, clipped to the requested
   * range. Both ends are needed because a withheld collection is withheld from wherever it would have
   * appeared, and clipping is what keeps the period inside the window somebody is looking at instead
   * of pointing at days they never asked about.
   */
  const recordWithheld = (
    edition: HouseholdRuleEdition,
    reason: WithheldEditionPeriod['reason'],
    span: DateRange,
  ): void => {
    const periodFrom = maxOf(from, span.from);
    const periodTo = minOf(to, span.to);

    if (periodFrom > periodTo) {
      return;
    }

    const key = `${edition.editionId}:${reason}`;
    const existing = withheld.get(key);

    withheld.set(key, {
      editionId: edition.editionId,
      weekYear: edition.weekYear,
      from: existing === undefined ? periodFrom : minOf(existing.from, periodFrom),
      to: existing === undefined ? periodTo : maxOf(existing.to, periodTo),
      reason,
    });
  };

  const collections = nominalDates(
    setup.weekday,
    searchFrom,
    searchTo,
  ).flatMap<HouseholdCollection>((nominalDate) => {
    const parity = resolveParityEdition(editions, nominalDate);

    if (parity.kind === 'none') {
      return [];
    }

    if (parity.kind === 'ambiguous') {
      /*
       * Two editions for one week-year state two parity rules for the same week. Nothing distinguishes
       * them, so nothing is produced — and the contradiction is disclosed rather than resolved by
       * array order, which would make the bin on screen depend on serialization.
       */
      if (nominalDate >= from && nominalDate <= to) {
        requireEditions(parity.editions);

        for (const edition of parity.editions) {
          recordWithheld(edition, 'ambiguous_edition', { from: nominalDate, to: nominalDate });
        }
      }

      return [];
    }

    const governing = parity.edition;
    const authorities = replacementAuthoritiesFor(editions, nominalDate);

    if (authorities.length === 0) {
      /*
       * No published table reaches this nominal date, so nothing says whether the operator moves it.
       * Reported through the uncovered periods rather than as a withheld one: this is an absence of
       * evidence, not a document that has moved on, and the two read very differently to somebody
       * deciding whether to put a bin out.
       */
      return [];
    }

    /*
     * What each authoritative table says about this date. A table with no row for a date it is
     * authoritative for is asserting that the date is not moved, which is as much a statement as a row
     * is — so "no row" and "a row" are compared as equals here rather than one being an absence.
     */
    const assertions: Assertion[] = authorities.map((edition) => {
      const row = edition.replacements.find(
        (replacement) => replacement.nominalDate === nominalDate,
      );

      return {
        edition,
        actualDate: row?.actualDate ?? nominalDate,
        reason: row?.reason ?? null,
      };
    });

    const stated = assertions[0] as Assertion;
    const agreed = assertions.every(
      (assertion) =>
        assertion.actualDate === stated.actualDate && assertion.reason === stated.reason,
    );

    /*
     * Everywhere this collection could have landed according to what has been transcribed, including
     * its nominal date. Used to decide whether the date is part of the answer at all, and to bound a
     * withheld period: a date is withheld from wherever it would otherwise have appeared, and where
     * two tables disagree that is every day either of them named.
     */
    const landings = [nominalDate, ...assertions.map((assertion) => assertion.actualDate)];
    const span: DateRange = {
      from: landings.reduce(minOf),
      to: landings.reduce(maxOf),
    };
    const inScope = landings.some((landing) => landing >= from && landing <= to);

    if (!inScope) {
      return [];
    }

    const dependencies = [governing, ...authorities];

    requireEditions(dependencies);

    /*
     * `changed` is the one state that means "these would be plausible and wrong": the operator has
     * published something this transcription no longer matches. Withheld for the affected period
     * alone — `unverified` is evidence of nothing and still serves, with the disclosure that says so.
     */
    const superseded = dependencies.filter((edition) => edition.verification === 'changed');

    if (superseded.length > 0) {
      for (const edition of superseded) {
        recordWithheld(edition, 'source_changed', span);
      }

      return [];
    }

    if (!agreed) {
      for (const assertion of assertions) {
        recordWithheld(assertion.edition, 'ambiguous_replacement', span);
      }

      return [];
    }

    const type = wasteTypeForDate(governing, nominalDate);

    if (type === null) {
      return [];
    }

    const moved = stated.actualDate !== nominalDate;

    return [
      {
        id: identityFor(setup, nominalDate, type),
        date: stated.actualDate,
        type,
        nominalDate,
        movedFrom: moved ? nominalDate : null,
        reason: stated.reason,
        parityEditionId: governing.editionId,
        authorityEditionIds: authorities.map((edition) => edition.editionId),
        replacementEditionId: moved ? stated.edition.editionId : null,
      },
    ];
  });

  /*
   * The parity rule behind every covered day, whether or not it produced a collection. An empty week
   * still rests on the rule that says the household's weekday carries no bin that week, and a window
   * with nothing due must still be able to say what it was calculated from and when it was checked.
   *
   * Authoritative tables are deliberately *not* added here. A Friday household asking about December
   * does not depend on the table governing the week between Christmas and New Year, and attributing it
   * would let an unrelated year's republication colour an answer it has nothing to do with.
   */
  for (const covered of coveredRanges) {
    for (const edition of editions) {
      if (
        governedRange(edition).some((part) => part.from <= covered.to && part.to >= covered.from)
      ) {
        required.set(identityOf(edition), edition);
      }
    }
  }

  const applicable = [...required.values()].sort(
    (left, right) =>
      left.weekYear - right.weekYear || left.editionId.localeCompare(right.editionId),
  );

  /**
   * The verification of the evidence this answer actually rests on, and of none besides.
   *
   * `changed` dominates and `verified` requires every required edition to be verified, exactly as one
   * edition's three checks combine — but the set it combines over is the evidence the dates needed,
   * not every edition that happens to be published.
   */
  const verification: RuleVerification = applicable.some(
    (edition) => edition.verification === 'changed',
  )
    ? 'changed'
    : applicable.length > 0 && applicable.every((edition) => edition.verification === 'verified')
      ? 'verified'
      : 'unverified';

  /*
   * Cut back to the requested range by the date the collection actually happens on, and sorted by it:
   * a Vorverlegung can move a collection before one that was nominally earlier. Ties keep the nominal
   * order, which is stable.
   */
  const landed = collections
    .filter((collection) => collection.date >= from && collection.date <= to)
    .sort((left, right) =>
      left.date === right.date
        ? left.nominalDate.localeCompare(right.nominalDate)
        : left.date.localeCompare(right.date),
    );

  return {
    collections: landed,
    coveredRanges,
    uncoveredRanges: classifyUncovered(
      uncoveredGaps,
      evidence,
      landed.map((collection) => collection.date),
    ),
    limitedCoverage,
    coveredThrough,
    publishedThrough,
    verification,
    withheld: [...withheld.values()].sort(
      (left, right) =>
        left.from.localeCompare(right.from) || left.editionId.localeCompare(right.editionId),
    ),
    applicableEditions: applicable.map((edition) => ({
      editionId: edition.editionId,
      weekYear: edition.weekYear,
      revision: edition.revision,
      verification: edition.verification,
      announcementsReviewedThrough: edition.announcementsReviewedThrough,
      replacementsSourceUrl: edition.source.replacementsSourceUrl,
    })),
  };
};

/**
 * A calculated collection as a domain event, so one ordered list can hold both kinds.
 *
 * All-day by construction: the municipality publishes a day for these bins and nothing finer. The
 * caller keeps the distinction between calculated and published — this only makes the two comparable.
 */
export const toCollectionEvent = (
  collection: HouseholdCollection,
  districtId: string,
): CollectionEvent => ({
  id: collection.id,
  districtId,
  type: collection.type,
  date: collection.date,
  title: wasteLabels[collection.type],
  /*
   * `user_rule`, which the domain already distinguishes from `municipal_ics`. That one field is what
   * carries the difference between a transcribed rule applied to a confirmed weekday and a date the
   * operator published, all the way through ordering, caching and reminders.
   */
  source: 'user_rule',
  collectionMode: 'curbside',
  timing: { kind: 'all_day' },
});

/**
 * The last date a contiguous run of evidence covers, starting from the earliest covered day.
 *
 * Contiguity is what is actually claimed: two covered periods separated by a hole describe two
 * periods, and reporting the far end of the second as "covered through" would assert knowledge of the
 * gap between them. A one-day join is still contiguous, because an edition that ends on a Saturday and
 * the next that begins on the Monday leave only a Sunday nobody collects on.
 */
export const contiguousCoverageEnd = (editions: readonly HouseholdRuleEdition[]): IsoDate | null =>
  evidenceCoverage(editions)[0]?.to ?? null;

/** The day after the covered period, for a surface that says where its knowledge stops. */
export const coverageEndsAfter = (rules: HouseholdCollectionRules): IsoDate | null => {
  const end = contiguousCoverageEnd(rules.editions);

  return end === null ? null : addCalendarDays(end, 1);
};

/** What a surface says about one uncovered period. */
export type UncoveredNoticeKind = 'horizon' | 'horizonWithArrivals' | 'gap' | 'gapWithArrivals';

/**
 * Which one thing a surface may say about one uncovered period.
 *
 * - `horizon`: "calculated through the 26th; the operator has published nothing after that". True only
 *   of a period past **everything** published, and only when there is a published end to name.
 * - `gap`: "nothing is published for these days". True of a hole between two editions and of a period
 *   earlier than the first one — both are periods the operator has said nothing about, and naming the
 *   days is what makes either actionable.
 * - the `WithArrivals` variants: the same two periods, when a collection the operator moved into one
 *   lands there after all.
 *
 * ## Why coverage and arrivals are answered together
 *
 * Because they were answered separately, and each surface got the order wrong in the same way. A
 * period can be past everything published **and** receive a published collection: the operator moves a
 * December date into January, so the arrival is past the last nominal day the record covers. Asked
 * "horizon or gap?" first, both clients took the horizon branch and printed "nothing is published
 * beyond this" directly beside the arriving date on screen — a sentence the page itself disproves.
 *
 * Neither fact can be dropped to resolve that. The nominal horizon is where complete calendar coverage
 * stops, and one moved date does not extend it; the arrival is a verified collection, and no wording
 * may deny it. So the period is placed once, here, from both facts, and a surface maps the answer to a
 * sentence rather than deriving it — which is what stops the two clients from disagreeing, and what
 * stops this branch from being rebuilt slightly differently the next time.
 *
 * Decided per period rather than for the result as a whole. A single verdict could not describe a
 * range that both crosses a hole and runs past the end, and the verdict it did give was derived from
 * the covered list — which is empty for a request lying wholly inside a hole, making "this is the
 * horizon" vacuously true and a surface confidently wrong about a year the operator had published.
 */
export const uncoveredNoticeKind = (
  period: Pick<UncoveredPeriod, 'reason' | 'arrivals'>,
  publishedThrough: IsoDate | null,
): UncoveredNoticeKind => {
  /*
   * A period past the record is only "the horizon" if the record has an end to name. With nothing
   * published at all there is no date to put in that sentence, so the period is described by its own
   * days instead — which is what the surfaces did with their own `publishedThrough !== null` guard,
   * now asked once here rather than once per client.
   */
  if (period.reason === 'after_coverage' && publishedThrough !== null) {
    return period.arrivals ? 'horizonWithArrivals' : 'horizon';
  }

  return period.arrivals ? 'gapWithArrivals' : 'gap';
};

/** One withheld or uncovered period, as the shared copy words it. */
export const withheldNoticeKind = (
  reason: WithheldEditionPeriod['reason'],
): 'changed' | 'ambiguous' => (reason === 'source_changed' ? 'changed' : 'ambiguous');

/**
 * The earliest date a person has read the operator's announcements through, across the editions a
 * range rests on.
 *
 * The earliest rather than the latest, because this is a statement about what might have been missed.
 * One edition reviewed only to September does not become current because a newer one was read later;
 * the oldest reading is the honest bound on the whole answer.
 */
export const announcementsReviewedThroughFor = (
  editions: readonly ApplicableEdition[],
): IsoDate | null =>
  editions.reduce<IsoDate | null>(
    (earliest, edition) =>
      earliest === null || edition.announcementsReviewedThrough < earliest
        ? edition.announcementsReviewedThrough
        : earliest,
    null,
  );
