import { z } from 'zod';
import { HouseholdBinSchema } from './collection-policy';

/**
 * The municipal rules a household collection is calculated from.
 *
 * Two of the bins a municipality empties are not in any machine-readable feed. Koblenz publishes the
 * rule for them in prose — brown bin in even calendar weeks, grey bin in odd ones — states that the
 * weekday depends on the household and is only available by telephone, and publishes the holiday
 * replacements for the year as an **image**. So a date for these bins is not retrieved; it is
 * *calculated* from three things: a published parity rule, a published table of replacements, and a
 * weekday the person confirmed.
 *
 * This shape is what the server hands a client to do that calculation with. It is deliberately data
 * rather than dates: the server cannot know the household's weekday, and a client must never invent the
 * rules. Everything here is transcribed from one named source and carries what is needed to say so —
 * where it came from, what period it covers, and whether the published source still matches the
 * transcription.
 */

/** ISO-8601 calendar date, `YYYY-MM-DD`. Never an instant: a collection day is a date, not a moment. */
export const CalendarDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'a calendar date must be written as YYYY-MM-DD');

/**
 * ISO-8601 weekday numbering: 1 is Monday and 7 is Sunday.
 *
 * The ISO numbering rather than `Date.getDay()`, because every other calculation here is ISO — the week
 * number, the week's parity, and the weekday — and mixing the two numbering schemes is how a Sunday
 * becomes a Monday.
 */
export const IsoWeekdaySchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
  z.literal(6),
  z.literal(7),
]);

export type IsoWeekday = z.infer<typeof IsoWeekdaySchema>;

/**
 * Which bin is emptied in an even ISO week and which in an odd one.
 *
 * Stated as data rather than written into the calculation, because it is the municipality's rule and a
 * second municipality may well state the opposite one — or none at all.
 */
export const WeekParityRuleSchema = z.strictObject({
  // Only a household bin: the calculated day becomes a curbside instruction (see `HouseholdBinSchema`).
  even: HouseholdBinSchema,
  odd: HouseholdBinSchema,
});

export type WeekParityRule = z.infer<typeof WeekParityRuleSchema>;

/**
 * One published replacement: the date a collection would nominally fall on, and the date the operator
 * actually collects instead.
 *
 * Keyed by the **nominal** date, which is what keeps a cascade from chaining. In a week where the
 * Thursday route moves to Friday and the Friday route moves to Saturday, both entries are present and
 * each is applied to its own nominal date; nothing is applied twice.
 */
export const CollectionDateReplacementSchema = z.strictObject({
  /** The date the parity rule and the household's weekday would otherwise produce. */
  nominalDate: CalendarDateSchema,
  /** The date the operator publishes instead. May be earlier or later, and may cross a week boundary. */
  actualDate: CalendarDateSchema,
  /** The holiday the operator names for this row, as published. */
  reason: z.string().min(1),
});

export type CollectionDateReplacement = z.infer<typeof CollectionDateReplacementSchema>;

/**
 * How the transcription stands against the source it was taken from.
 *
 * `verified` means the published source was fetched and still matches the digest recorded when it was
 * transcribed. `unverified` means it could not be reached, which is not evidence of anything. `changed`
 * means it was reached and no longer matches — the strongest statement of the three, and the one that
 * must stop the rules being presented as current.
 */
export const RuleVerificationSchema = z.enum(['verified', 'unverified', 'changed']);

export type RuleVerification = z.infer<typeof RuleVerificationSchema>;

/**
 * The individual checks behind that one word, because they fail separately and mean different things.
 *
 * - `table`: the published document the replacements were read from is byte-for-byte unchanged.
 * - `parityRule`: the page still states the same week-parity rule, for the same year.
 * - `tableLink`: the page still points at that same document, rather than at a newer one.
 *
 * Reported individually so a surface can say what was actually established. A digest check of one image
 * does not make a schedule "freshly verified": the operator can change the sentence without touching the
 * image, or publish next year's table beside the old one and simply stop linking it.
 *
 * **Not represented here, because it is not automated:** the operator's per-holiday announcements, which
 * restate and could amend a row. They are prose on a news page; a machine guessing at them would be
 * inventing collection dates. `announcementsReviewedThrough` records how far a person has read them.
 */
export const HouseholdRuleChecksSchema = z.strictObject({
  table: RuleVerificationSchema,
  parityRule: RuleVerificationSchema,
  tableLink: RuleVerificationSchema,
});

export type HouseholdRuleChecks = z.infer<typeof HouseholdRuleChecksSchema>;

export const HouseholdRuleSourceSchema = z.strictObject({
  name: z.string().min(1),
  attribution: z.string().min(1),
  /** The public page a client attributes, never a download URL. */
  landingPageUrl: z.string().url(),
  /** The published document the replacements were transcribed from. */
  replacementsSourceUrl: z.string().url(),
  /** The published page the parity rule was transcribed from. */
  parityRuleSourceUrl: z.string().url(),
  /** The zone every date in these rules is a calendar date in. */
  timeZone: z.string().min(1),
});

export type HouseholdRuleSource = z.infer<typeof HouseholdRuleSourceSchema>;

/**
 * One published rule edition: the operator's rules for one ISO week-year.
 *
 * An edition exists because a municipality states these rules **per year** and may state a different
 * rule for the next one. Koblenz did exactly that: 2026 is a 53-week ISO year, so ISO 2026-W53 and
 * ISO 2027-W01 are both odd, and the operator inverted the 2027 parity to keep the two bins
 * alternating. An edition is therefore not a formatting detail — it is the unit a parity rule is
 * published, verified and superseded in.
 *
 * `weekYear` is the **ISO week-year** the parity governs, not the calendar year. The two differ at
 * every year boundary, and the difference is the whole point: 2027-01-01 belongs to ISO 2026-W53 and
 * is therefore governed by the 2026 edition, which is how the alternation stays unbroken. Keying on
 * the calendar year would put two consecutive odd weeks under opposite rules and silently swap one
 * household's bins for a week.
 *
 * Every edition carries its **own** source, digests, checks and verification, because they fail
 * independently. A newly published next year must never invalidate the year a household is living in,
 * and a real change to one year must still be caught.
 */
/** An inclusive run of calendar dates. Validated as a range, not as two independent fields. */
export const DateRangeSchema = z
  .strictObject({ from: CalendarDateSchema, to: CalendarDateSchema })
  .refine((range) => range.from <= range.to, {
    message: 'a date range must not end before it starts',
  });

export type DateRange = z.infer<typeof DateRangeSchema>;

export const HouseholdRuleEditionSchema = z.strictObject({
  /** Opaque and stable, so a revision history can refer to one edition without parsing a year out. */
  editionId: z.string().min(1),
  /**
   * The ISO week-year this edition's parity rule governs.
   *
   * A nominal collection date selects its edition by the ISO week-year of that date. Nothing else
   * selects an edition, and no edition is ever inferred from a neighbouring one.
   */
  weekYear: z.number().int(),
  /**
   * The nominal dates this edition is evidence for, inclusive — a hard boundary, not a hint.
   *
   * It is bounded by what the operator actually published, never by what a year happens to contain.
   * Generating past it would produce dates indistinguishable on screen from transcribed ones.
   */
  coverage: DateRangeSchema,
  /**
   * The nominal dates this edition's **table** is the complete statement for, inclusive.
   *
   * Separate from `coverage`, and the separation is the point. `coverage` says which dates this
   * edition's *parity rule* governs; this says which dates its *replacement table* accounts for. The
   * two genuinely differ at a year boundary: an operator states the parity for a whole ISO week-year,
   * then publishes the table describing the week that straddles New Year in the **arriving** year's
   * document. The outgoing edition therefore governs the bin on 2027-01-01 while the arriving
   * edition's table is what says the collection moves to the Saturday.
   *
   * Inside this range an absent row means the operator leaves that date alone — the only reading under
   * which absence is evidence of anything. Outside it the same absence means nothing at all, so a
   * nominal date no edition is authoritative for produces no collection rather than an assumed one.
   *
   * Overlap between editions is legitimate where two published tables describe the same days. They are
   * then required to agree; a disagreement withholds the date instead of picking a publication.
   */
  replacementAuthority: DateRangeSchema,
  parity: WeekParityRuleSchema,
  replacements: z.array(CollectionDateReplacementSchema),
  source: HouseholdRuleSourceSchema,
  /** The transcription's own identity, bumped when the rows change whether or not the source did. */
  revision: z.string().min(1),
  /**
   * The date through which a person has read the operator's announcements for amendments to **this**
   * edition's table.
   *
   * Human work, stated as data. Nothing automatic may advance it: retrieving a page establishes that
   * bytes arrived, never that somebody understood what a notice changes.
   */
  announcementsReviewedThrough: CalendarDateSchema,
  checks: HouseholdRuleChecksSchema,
  /** The three checks in one word, for this edition alone. */
  verification: RuleVerificationSchema,
});

export type HouseholdRuleEdition = z.infer<typeof HouseholdRuleEditionSchema>;

/**
 * The invariants a set of editions has to satisfy before anything calculates a date from it.
 *
 * Both are about **ambiguity**, which is the one malformation that does not announce itself: a second
 * edition claiming an ISO week-year another already claims produces a perfectly well-formed answer
 * whose bin depends on which one a reader happened to reach first. Two rows in a database, two
 * revisions of one year, or one serialization order rather than another would decide what somebody
 * puts outside their door. Rejected here, at the boundary, rather than resolved anywhere downstream.
 *
 * A row outside the range its own table is authoritative for is refused for the same reason: the
 * calculation would silently ignore it, and a transcribed replacement that is silently ignored is a
 * collection date quietly going missing.
 */
export interface EditionInvariantViolation {
  /** Where in a parsed `editions` array the violation is, for a schema issue path. */
  readonly path: readonly (string | number)[];
  readonly message: string;
}

/**
 * Every way a set of editions is ambiguous, as a list rather than as a thrown error.
 *
 * One implementation, used by everything that admits editions into the system: this package's schema,
 * and the HTTP route that serializes a provider's result. Those were two separate refinements, and a
 * provider result that never went through a schema reached the wire unchecked — which is how an
 * ambiguous edition set became a successful response whose parity rule depended on array order.
 *
 * Returned as data so each caller can use its own failure vocabulary: a Zod issue in a schema, a
 * documented upstream-source problem at a route. The rule itself is stated once.
 */
export const editionInvariantViolations = (
  editions: readonly HouseholdRuleEdition[],
): EditionInvariantViolation[] => {
  const violations: EditionInvariantViolation[] = [];
  const seenIds = new Set<string>();
  const seenWeekYears = new Set<number>();

  for (const [index, edition] of editions.entries()) {
    if (seenIds.has(edition.editionId)) {
      violations.push({
        path: ['editions', index, 'editionId'],
        message: `duplicate edition ${edition.editionId}`,
      });
    }

    if (seenWeekYears.has(edition.weekYear)) {
      violations.push({
        path: ['editions', index, 'weekYear'],
        message: `two editions claim ISO week-year ${edition.weekYear}`,
      });
    }

    seenIds.add(edition.editionId);
    seenWeekYears.add(edition.weekYear);

    /*
     * One answer per nominal date, within the one table.
     *
     * Two editions disagreeing about a day is a contradiction between two documents, and ADR 0008
     * resolves it by withholding that day. Two rows of *one* table disagreeing is different in kind:
     * the document that is supposed to settle the question contradicts itself, so there is nothing
     * to withhold against and no disclosure to make. Left to the consumers it is worse than
     * undefined — this calculation takes the first matching row and the installed AR-009 client
     * takes the last, so the two put different dates on screen from one response, and reversing the
     * array swaps them. A restatement of the same row is not a conflict and stays accepted.
     */
    const assertedBy = new Map<string, { readonly actualDate: string; readonly reason: string }>();

    for (const [row, replacement] of edition.replacements.entries()) {
      if (
        replacement.nominalDate < edition.replacementAuthority.from ||
        replacement.nominalDate > edition.replacementAuthority.to
      ) {
        violations.push({
          path: ['editions', index, 'replacements', row, 'nominalDate'],
          message: `${replacement.nominalDate} lies outside the range this table is authoritative for`,
        });
      }

      const already = assertedBy.get(replacement.nominalDate);

      if (
        already !== undefined &&
        (already.actualDate !== replacement.actualDate || already.reason !== replacement.reason)
      ) {
        violations.push({
          path: ['editions', index, 'replacements', row, 'nominalDate'],
          message: `this table gives ${replacement.nominalDate} two different replacements`,
        });
      }

      assertedBy.set(replacement.nominalDate, {
        actualDate: replacement.actualDate,
        reason: replacement.reason,
      });
    }
  }

  return violations;
};

const editionsAreUnambiguous = (
  rules: { readonly editions: readonly HouseholdRuleEdition[] },
  ctx: z.RefinementCtx,
): void => {
  for (const violation of editionInvariantViolations(rules.editions)) {
    ctx.addIssue({ code: 'custom', path: [...violation.path], message: violation.message });
  }
};

/**
 * Every rule edition a provider publishes, with the attribution they share.
 *
 * The editions are the whole truth: there is deliberately no top-level parity, coverage or
 * verification to disagree with them. A surface that wants one word for "can I show these dates"
 * asks the calculation, which answers for the range actually requested — because the honest answer
 * depends on which editions that range touches, and a changed next year says nothing about this one.
 */
export const HouseholdCollectionRulesSchema = z
  .strictObject({
    providerId: z.string().min(1),
    cityId: z.string().min(1),
    /** At least one. Never assumed contiguous or ordered, because a gap is a real answer. */
    editions: z.array(HouseholdRuleEditionSchema).min(1),
    /** When the automatic checks last ran. One moment for the whole read, not per edition. */
    checkedAt: z.string().datetime(),
  })
  .superRefine(editionsAreUnambiguous);

export type HouseholdCollectionRules = z.infer<typeof HouseholdCollectionRulesSchema>;

/**
 * A household's own setting: the weekday the operator told them, and nothing else.
 *
 * Bound to the confirmed location by `providerId` and `serviceAreaId`, because a weekday is a fact
 * about one address. Carrying it to another district — let alone another municipality — would produce
 * confident dates for a route nobody checked.
 */
export const HouseholdBinSetupSchema = z.strictObject({
  providerId: z.string().min(1),
  serviceAreaId: z.string().min(1),
  weekday: IsoWeekdaySchema,
});

export type HouseholdBinSetup = z.infer<typeof HouseholdBinSetupSchema>;

/** Local answers for the two-bin calculation. Never part of municipal evidence. */
export const HouseholdProfileSchema = z.enum(['both', 'grey', 'unsure']);
export type HouseholdProfile = z.infer<typeof HouseholdProfileSchema>;
export const HouseholdConfigurationSchema = HouseholdBinSetupSchema.extend({
  profile: HouseholdProfileSchema.nullable(),
  weekday: IsoWeekdaySchema.nullable(),
});
export type HouseholdConfiguration = z.infer<typeof HouseholdConfigurationSchema>;

export const eligibleHousehold = (
  setup: HouseholdConfiguration | null,
  location: Pick<HouseholdConfiguration, 'providerId' | 'serviceAreaId'> | null,
): setup is HouseholdBinSetup & { profile: 'both' } =>
  setup?.profile === 'both' &&
  location !== null &&
  setup.providerId === location.providerId &&
  setup.serviceAreaId === location.serviceAreaId &&
  IsoWeekdaySchema.safeParse(setup.weekday).success;
