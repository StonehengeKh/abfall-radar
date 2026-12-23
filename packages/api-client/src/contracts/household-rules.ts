import { z } from 'zod';
import { WasteTypeTransportSchema } from './collection-events';

/**
 * The municipal rules for the two household bins, as they arrive over HTTP.
 *
 * Hand-written and validated for the same reason every other contract here is: a response is untrusted
 * input, and these rules decide dates a person will put a bin outside for. A malformed replacement or a
 * missing coverage bound must fail validation rather than reach a calculation, because the output of
 * that calculation is indistinguishable, on screen, from a date the operator published.
 *
 * Unknown members are stripped, so a server that adds a field cannot break an installed client.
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
 * The bins a household rule may name. A calculated day is turned into a curbside instruction ("put it out tonight"),
 * so a rule naming any other category — above all one accepted only at a drop-off — is refused here rather than
 * calculated. The same set as the domain's `HouseholdBinSchema`, restated because this package trusts no other.
 */
export const HouseholdBinTransportSchema = WasteTypeTransportSchema.extract(['residual', 'bio']);

export const WeekParityRuleSchema = z.object({
  even: HouseholdBinTransportSchema,
  odd: HouseholdBinTransportSchema,
});

export const CollectionDateReplacementSchema = z.object({
  nominalDate: z.iso.date(),
  actualDate: z.iso.date(),
  reason: z.string().min(1),
});

export type CollectionDateReplacement = z.infer<typeof CollectionDateReplacementSchema>;

/**
 * Closed rather than open, unlike a problem code.
 *
 * A verification state a build does not understand cannot be degraded to something harmless: the three
 * values mean "trust these dates", "say they could not be checked" and "do not present these dates as
 * current", and guessing between them is exactly the mistake this field exists to prevent.
 */
export const RuleVerificationSchema = z.enum(['verified', 'unverified', 'changed']);

export type RuleVerification = z.infer<typeof RuleVerificationSchema>;

/**
 * The three checks behind that one word.
 *
 * Carried separately so a client can say what was actually established rather than implying the whole
 * schedule was re-read: the bytes of the published table, the parity sentence on the page, and the fact
 * that the page still links that table rather than a newer one.
 */
export const HouseholdRuleChecksSchema = z.object({
  table: RuleVerificationSchema,
  parityRule: RuleVerificationSchema,
  tableLink: RuleVerificationSchema,
});

export type HouseholdRuleChecks = z.infer<typeof HouseholdRuleChecksSchema>;

export const HouseholdRuleSourceSchema = z.object({
  name: z.string().min(1),
  attribution: z.string().min(1),
  landingPageUrl: z.string().min(1),
  replacementsSourceUrl: z.string().min(1),
  parityRuleSourceUrl: z.string().min(1),
  timeZone: z.string().min(1),
});

/**
 * One published ISO week-year of rules, with its own source, coverage and verification.
 *
 * `weekYear` is the ISO week-year, not the calendar year, and the difference is load-bearing: the
 * first days of January can belong to the previous ISO week-year and are governed by the previous
 * edition. An operator may state opposite parity rules for consecutive years — one did — so picking
 * the wrong edition swaps a household's bins rather than shifting a date.
 */
export const DateRangeSchema = z
  .object({ from: z.iso.date(), to: z.iso.date() })
  .refine((range) => range.from <= range.to, 'a date range must not end before it starts');

export const HouseholdRuleEditionSchema = z.object({
  editionId: z.string().min(1),
  weekYear: z.number().int(),
  coverage: DateRangeSchema,
  /**
   * The nominal dates this edition's **table** accounts for, which is not the period its parity rule
   * governs.
   *
   * Inside it an absent row means the operator leaves that date alone; outside it the same absence
   * means nothing. The two ranges differ at a year boundary, where an operator describes the week
   * straddling New Year in the arriving year's table while the outgoing edition still decides the bin.
   * Validated as its own range so a client can never read a missing row as a normal collection day.
   */
  replacementAuthority: DateRangeSchema,
  parity: WeekParityRuleSchema,
  replacements: z.array(CollectionDateReplacementSchema),
  source: HouseholdRuleSourceSchema,
  revision: z.string().min(1),
  /** How far a person has read the operator's announcements; nothing automatic covers them. */
  announcementsReviewedThrough: z.iso.date(),
  checks: HouseholdRuleChecksSchema,
  verification: RuleVerificationSchema,
});

export type HouseholdRuleEdition = z.infer<typeof HouseholdRuleEditionSchema>;

/**
 * Non-empty on purpose.
 *
 * An empty edition list would validate into a client that calculates nothing while reporting success,
 * which reads on screen exactly like a municipality with no collections.
 */
export const HouseholdRulesSchema = z
  .object({
    providerId: z.string().min(1),
    cityId: z.string().min(1),
    editions: z.array(HouseholdRuleEditionSchema).min(1),
    checkedAt: z.iso.datetime(),
  })
  /**
   * Ambiguity refused here rather than resolved later.
   *
   * Two editions claiming one ISO week-year is well-formed JSON and a silently wrong bin: whichever
   * the calculation reached first would decide what somebody puts outside, so the order a server
   * serialized its rows in would decide it. A row outside the range its own table accounts for is
   * refused for the matching reason — the calculation would ignore it, and an ignored replacement is a
   * collection date quietly going missing.
   *
   * The legacy single-edition fields a v1 response also carries are deliberately not declared. They
   * exist for installed clients built before editions, this validator strips them, and reading both
   * representations is how the two would drift apart.
   */
  .superRefine((rules, ctx) => {
    const seenIds = new Set<string>();
    const seenWeekYears = new Set<number>();

    for (const [index, edition] of rules.editions.entries()) {
      if (seenIds.has(edition.editionId)) {
        ctx.addIssue({
          code: 'custom',
          path: ['editions', index, 'editionId'],
          message: `duplicate edition ${edition.editionId}`,
        });
      }

      if (seenWeekYears.has(edition.weekYear)) {
        ctx.addIssue({
          code: 'custom',
          path: ['editions', index, 'weekYear'],
          message: `two editions claim ISO week-year ${edition.weekYear}`,
        });
      }

      seenIds.add(edition.editionId);
      seenWeekYears.add(edition.weekYear);

      /*
       * One answer per nominal date within one table. A table that contradicts itself leaves nothing
       * to disclose and no way to choose: this client takes the first matching row and the installed
       * AR-009 one takes the last, so one response would put two different dates on two screens.
       */
      const assertedBy = new Map<string, string>();

      for (const [row, replacement] of edition.replacements.entries()) {
        if (
          replacement.nominalDate < edition.replacementAuthority.from ||
          replacement.nominalDate > edition.replacementAuthority.to
        ) {
          ctx.addIssue({
            code: 'custom',
            path: ['editions', index, 'replacements', row, 'nominalDate'],
            message: `${replacement.nominalDate} lies outside the range this table accounts for`,
          });
        }

        const asserted = `${replacement.actualDate}\u0000${replacement.reason}`;
        const already = assertedBy.get(replacement.nominalDate);

        if (already !== undefined && already !== asserted) {
          ctx.addIssue({
            code: 'custom',
            path: ['editions', index, 'replacements', row, 'nominalDate'],
            message: `this table gives ${replacement.nominalDate} two different replacements`,
          });
        }

        assertedBy.set(replacement.nominalDate, asserted);
      }
    }
  });

export type HouseholdRules = z.infer<typeof HouseholdRulesSchema>;

export const HouseholdRulesResponseSchema = z.object({
  data: HouseholdRulesSchema,
});

export type HouseholdRulesResponse = z.infer<typeof HouseholdRulesResponseSchema>;
