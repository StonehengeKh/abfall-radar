import type { HouseholdCollectionRules, HouseholdRuleEdition } from './household';

/**
 * The rules as a single-edition consumer reads them: every edition, plus the projection of one.
 *
 * Structural rather than imported from the HTTP layer, because this is a rule about editions and not
 * about a wire format. The API's own response schema declares the same members optionally.
 */
export type ProjectedHouseholdRules = HouseholdCollectionRules & {
  readonly coverage?: HouseholdRuleEdition['coverage'];
  readonly parity?: HouseholdRuleEdition['parity'];
  readonly replacements?: HouseholdRuleEdition['replacements'];
  readonly source?: HouseholdRuleEdition['source'];
  readonly revision?: HouseholdRuleEdition['revision'];
  readonly announcementsReviewedThrough?: HouseholdRuleEdition['announcementsReviewedThrough'];
  readonly checks?: HouseholdRuleEdition['checks'];
  readonly verification?: HouseholdRuleEdition['verification'];
};

/**
 * The v1 response's compatibility projection for clients built before rule editions existed.
 *
 * AR-009 shipped an extension that reads this endpoint and requires one parity rule, one coverage
 * window, one table of replacements and one verification verdict at the top level. Those copies are
 * installed on people's machines and are not upgraded by deploying this API. Serving them `editions`
 * alone would make the response unparseable to every one of them: their household dates and reminders
 * would vanish while the weekday they confirmed sat in storage looking perfectly healthy.
 *
 * So the top-level fields stay, projected from exactly **one** edition. Not merged from several —
 * there is no such thing as a merged parity rule. The operator inverted the rule between 2026 and
 * 2027, so a blend would be a rule nobody published, and a combined `verification` would let one
 * year's republication speak for another year's untouched transcription.
 *
 * ## Which edition, and over what period
 *
 * The one governing the day the response is built, with its window narrowed to what that edition can
 * justify **by itself**: the period its parity rule governs intersected with the period its own table
 * accounts for. For the 2026 edition that is 2026-01-01 to 2026-12-26 — precisely the window AR-009
 * itself served, because the week straddling New Year is described in the 2027 table and a client
 * holding only the 2026 edition has no evidence about it. A legacy client therefore produces exactly
 * the dates it produced before, and reports limited coverage past them, which is the behaviour it was
 * written for.
 *
 * It never reaches to the end of the parity rule's coverage. Doing so would hand a single-edition
 * client the week of 28.12.2026 with no table behind it, and it would calculate an ordinary
 * collection on New Year's Day — the exact defect this phase exists to remove.
 */

const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;

const laterOf = (left: string, right: string): string => (left > right ? left : right);

const earlierOf = (left: string, right: string): string => (left < right ? left : right);

const dayBefore = (date: string): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) - MILLISECONDS_PER_DAY).toISOString().slice(0, 10);

/**
 * The calendar days an ISO week-year contains: the Monday of its week 1 to the Sunday of its last.
 *
 * An edition's declared coverage and the week-year it governs are not the same set of days, and only
 * their overlap is real. A 2031 edition whose coverage runs to 2032-01-02 governs nothing after
 * 2031-12-28: those days belong to ISO 2032-W01, whose edition may not exist or may state the
 * opposite rule.
 */
export const isoWeekYearRange = (year: number): { readonly from: string; readonly to: string } => {
  const startOf = (weekYear: number): Date => {
    const fourth = new Date(Date.UTC(weekYear, 0, 4));
    const weekday = ((fourth.getUTCDay() + 6) % 7) + 1;

    return new Date(fourth.getTime() - (weekday - 1) * MILLISECONDS_PER_DAY);
  };

  return {
    from: startOf(year).toISOString().slice(0, 10),
    to: new Date(startOf(year + 1).getTime() - MILLISECONDS_PER_DAY).toISOString().slice(0, 10),
  };
};

/** What one edition's table says about one nominal date: a moved date and a reason, or neither. */
const assertionAt = (
  edition: HouseholdRuleEdition,
  nominalDate: string,
): { readonly actualDate: string; readonly reason: string | null } => {
  const row = edition.replacements.find((replacement) => replacement.nominalDate === nominalDate);

  return { actualDate: row?.actualDate ?? nominalDate, reason: row?.reason ?? null };
};

/** The period an edition can justify alone: its parity rule, its own table and its own week-year. */
const aloneWindowOf = (
  edition: HouseholdRuleEdition,
): { readonly from: string; readonly to: string } | null => {
  const week = isoWeekYearRange(edition.weekYear);
  const from = laterOf(
    laterOf(edition.coverage.from, edition.replacementAuthority.from),
    week.from,
  );
  const to = earlierOf(earlierOf(edition.coverage.to, edition.replacementAuthority.to), week.to);

  return from <= to ? { from, to } : null;
};

/**
 * The period an edition may be projected over, given **every** edition published beside it.
 *
 * ## Why one edition's own window is not enough
 *
 * The two published Koblenz tables both declare authority over 2026-12-26, and ADR 0008 requires
 * them to agree about it. A projection narrowed only to the chosen edition's own coverage and
 * authority still contains that day, and then copies that edition's rows and verdict over it —
 * ignoring what the other table says. So an installed client was handed a `verified` ordinary
 * Biotonne collection on a day this same backend withholds, and its alarm sent a notification for it,
 * whenever the arriving table had changed, become unavailable, or disagreed. A response that parses
 * is not a response that is safe: the old client's *computation* is what has to be right.
 *
 * ## The rule
 *
 * A day may be projected when the chosen edition alone can answer for it **and** every other edition
 * whose table also reaches that day is usable and says the same thing. Concretely, a day is unsafe
 * when another edition with authority over it:
 *
 * - is `changed` — the operator has published something that transcription no longer matches, which
 *   is the one state the updated calculation withholds for; or
 * - asserts a different landing date or reason for it — including a row the chosen edition does not
 *   have at all, which is a collection the old client would announce on the wrong day.
 *
 * The window is truncated to end the day before the **earliest** unsafe day. A single interval is all
 * the legacy contract has, so a safe tail beyond an unsafe day cannot be expressed and is given up:
 * narrower than the truth is a supported answer, wrong is not. The 2026 edition's window is therefore
 * 2026-01-01 to 2026-12-26 while both tables agree, and to 2026-12-25 the moment the arriving one
 * stops being usable — derived from the evidence, not shortened by a fixed number of days.
 *
 * A day no other table reaches is unaffected by any of this, which is why an ordinary month keeps
 * working and why one year's republication cannot shorten another year's window.
 */
export const safeWindowOf = (
  edition: HouseholdRuleEdition,
  beside: readonly HouseholdRuleEdition[] = [],
): { readonly from: string; readonly to: string } | null => {
  const alone = aloneWindowOf(edition);

  if (alone === null) {
    return null;
  }

  const others = beside.filter((other) => other !== edition);
  const unsafeDays: string[] = [];

  for (const other of others) {
    const overlapFrom = laterOf(alone.from, other.replacementAuthority.from);
    const overlapTo = earlierOf(alone.to, other.replacementAuthority.to);

    if (overlapFrom > overlapTo) {
      continue;
    }

    if (other.verification === 'changed') {
      // Nothing in the overlap can be trusted to this edition's rows any more.
      unsafeDays.push(overlapFrom);

      continue;
    }

    /*
     * Only a day one of the two tables actually has a row for can be a disagreement: where neither
     * has one, both are saying the same thing — that the operator collects normally.
     */
    const candidates = [...other.replacements, ...edition.replacements]
      .map((replacement) => replacement.nominalDate)
      .filter((day) => day >= overlapFrom && day <= overlapTo);

    for (const day of candidates) {
      const mine = assertionAt(edition, day);
      const theirs = assertionAt(other, day);

      if (mine.actualDate !== theirs.actualDate || mine.reason !== theirs.reason) {
        unsafeDays.push(day);
      }
    }
  }

  if (unsafeDays.length === 0) {
    return alone;
  }

  const earliestUnsafe = unsafeDays.reduce(earlierOf);

  if (earliestUnsafe <= alone.from) {
    // Not one day of this edition can be presented safely on its own.
    return null;
  }

  return { from: alone.from, to: dayBefore(earliestUnsafe) };
};

/**
 * The verdict a single-edition client must be given for a window, over all evidence behind it.
 *
 * The projected edition's own verdict described only its own documents. A day inside the window that
 * another table also reaches rests on that table too, so an unavailable neighbour makes the answer
 * `unverified` — exactly as the updated calculation reports it — rather than leaving the old client
 * presenting an unchecked day as verified. `changed` cannot appear here for a neighbour, because a
 * changed neighbour's days were removed from the window instead.
 */
const verificationOver = (
  edition: HouseholdRuleEdition,
  window: { readonly from: string; readonly to: string },
  beside: readonly HouseholdRuleEdition[],
): HouseholdRuleEdition['verification'] => {
  if (edition.verification === 'changed') {
    return 'changed';
  }

  const overlapping = beside.filter(
    (other) =>
      other !== edition &&
      laterOf(window.from, other.replacementAuthority.from) <=
        earlierOf(window.to, other.replacementAuthority.to),
  );

  return [edition, ...overlapping].every((part) => part.verification === 'verified')
    ? 'verified'
    : 'unverified';
};

/**
 * The edition a single-edition client should be given, for a given day.
 *
 * The earliest whose own window has not already ended, so a client reading this in December 2026 gets
 * the edition it is living in rather than one that expired or one that has not started. Once that
 * window passes, the next edition takes over by itself — no switch to schedule and nothing to
 * hardcode. The last published edition is the fallback once every window has ended, because a client
 * is better served by the most recent rules with an honest coverage bound than by nothing.
 */
export const legacyEditionFor = (
  editions: readonly HouseholdRuleEdition[],
  today: string,
): HouseholdRuleEdition | null => {
  const projectable = editions
    .map((edition) => ({ edition, window: safeWindowOf(edition, editions) }))
    .filter(
      (
        candidate,
      ): candidate is { edition: HouseholdRuleEdition; window: { from: string; to: string } } =>
        candidate.window !== null,
    )
    .sort((left, right) => left.window.from.localeCompare(right.window.from));

  const current = projectable.find((candidate) => candidate.window.to >= today);

  return (current ?? projectable[projectable.length - 1])?.edition ?? null;
};

/**
 * The rules as v1 serves them: every edition, plus the legacy projection of one of them.
 *
 * `asOf` is the instant the response was built, which is already the response's own `checkedAt`. The
 * calendar date is taken in the projected edition's published time zone rather than the server's,
 * because a collection day is a date in the operator's zone and the whole question here is which day
 * it is where the bins are.
 */
export const legacyHouseholdProjection = (
  rules: HouseholdCollectionRules,
  asOf: Date,
): ProjectedHouseholdRules => {
  /*
   * Editions in a canonical order, so two permutations of the same published record serialize the
   * same response. Nothing downstream selects by position — a consumer picks by ISO week-year — but a
   * response that differs only by the order a store happened to return rows in is a response two
   * caches, two digests and two reviewers disagree about for no reason.
   */
  const editions = [...rules.editions].sort(
    (left, right) =>
      left.weekYear - right.weekYear || left.editionId.localeCompare(right.editionId),
  );
  const ordered: HouseholdCollectionRules = { ...rules, editions };

  /*
   * One zone, or nothing at all.
   *
   * A collection day is a date in the operator's zone, so the zone decides which edition a legacy
   * client is handed and which day its reminder is about. Editions disagreeing about it is not
   * something to average or to fall back from: the updated reminder refuses to act on that evidence
   * at all, and a projection that quietly picked one of the two zones would have the old client act
   * on exactly what the new one declines. So it fails closed, into the state the old client already
   * understands — no projection, rules reported unavailable, confirmed weekday kept.
   */
  const zones = new Set(rules.editions.map((edition) => edition.source.timeZone));
  const zone = zones.size === 1 ? ([...zones][0] as string) : null;
  const today = zone === null ? null : localCalendarDate(zone, asOf);
  const legacy = today === null ? null : legacyEditionFor(editions, today);

  if (legacy === null) {
    // Nothing is safely expressible in the single-edition shape. Saying nothing beats a window no
    // published document supports; a legacy client reports the response unusable and keeps its setup.
    return ordered;
  }

  const window = safeWindowOf(legacy, editions);

  if (window === null) {
    return ordered;
  }

  /*
   * Every row whose **nominal** date the window claims, wherever that row says the collection lands.
   *
   * This is the whole of the rule, and the asymmetry is the point. To the old calculator a table is a
   * list of exceptions and *absence of a row is a positive statement*: no row for a nominal date means
   * the operator collects normally that day. Dropping a row therefore does not withhold a date — it
   * asserts the opposite of what the operator published. A row whose landing falls outside the window
   * used to be dropped for looking out of range, which turned "moved to the 27th" into "collected on
   * the 26th" and sent a notification for it.
   *
   * Keeping it is safe because the old calculator clips its own output by **actual** date to the
   * coverage it was given: a landing outside the window is simply not returned, so the old client
   * loses that one collection instead of inventing an ordinary one. Narrower is supported; the
   * reversal was not.
   *
   * A row whose nominal date lies outside the window is left out, which costs nothing: the old
   * calculator clamps its nominal search to coverage and so never looks that date up.
   */
  const replacements = legacy.replacements.filter(
    (replacement) => replacement.nominalDate >= window.from && replacement.nominalDate <= window.to,
  );

  return {
    ...ordered,
    coverage: window,
    parity: legacy.parity,
    replacements,
    source: legacy.source,
    revision: legacy.revision,
    announcementsReviewedThrough: legacy.announcementsReviewedThrough,
    checks: legacy.checks,
    verification: verificationOver(legacy, window, editions),
  };
};

/** The calendar date an instant falls on in a named zone, or `null` when the zone is unusable. */
const localCalendarDate = (timeZone: string, instant: Date): string | null => {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(instant);
  } catch {
    return null;
  }
};
