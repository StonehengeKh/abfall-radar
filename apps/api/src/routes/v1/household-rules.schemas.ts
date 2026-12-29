import { z } from 'zod';

/**
 * The wire shape of the municipal rules for the two household bins.
 *
 * These are **rules, not dates**. The operator publishes no calendar for the Braune and Graue Tonne, so
 * there is nothing to retrieve per district: what exists is a parity rule, a table of holiday
 * replacements, and a weekday that only the household knows. This endpoint serves the first two and
 * says where they came from; the client supplies the third and does the arithmetic.
 *
 * Every field a client needs in order to *disclose* what it is showing is part of the contract:
 * `verification`, `checkedAt`, `revision` and both source URLs. A client that could not say
 * "calculated from rules published here, last checked then" would have to present calculated dates as
 * though they were retrieved ones.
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

export const WasteTypeSchema = z.enum([
  'residual',
  'bio',
  'paper',
  'yellow_bag',
  'green_waste',
  'christmas_tree',
  'hazardous',
  'small_electronics',
]);

/**
 * The bins a household rule may name. A client turns a calculated day into a curbside instruction, so a rule naming a
 * category accepted only at a drop-off would tell a household to put it outside. Narrower than `WasteTypeSchema` on
 * purpose; the frozen AR-009 schema names the full vocabulary and still accepts every value this one does.
 */
export const HouseholdBinSchema = WasteTypeSchema.extract(['residual', 'bio']);

export const WeekParityRuleSchema = z
  .object({ even: HouseholdBinSchema, odd: HouseholdBinSchema })
  .meta({
    id: 'WeekParityRule',
    description:
      'Which bin the operator empties in an even ISO calendar week and which in an odd one. Stated as data because it is a municipal rule, not a property of waste collection. Only `residual` and `bio`: a calculated day is a curbside instruction, so no other category may be named.',
    examples: [{ even: 'bio', odd: 'residual' }],
  });

export const CollectionDateReplacementSchema = z
  .object({
    nominalDate: z.iso.date(),
    actualDate: z.iso.date(),
    reason: z.string().min(1),
  })
  .meta({
    id: 'CollectionDateReplacement',
    description:
      'One published change of collection date, keyed by the date the regular rule would produce. `actualDate` may be earlier (Vorverlegung) or later (Nachverlegung) and may fall in another ISO week; the waste type is still decided by the nominal week. A client applies at most one replacement per nominal date and never chains them.',
    examples: [
      { nominalDate: '2026-03-30', actualDate: '2026-03-28', reason: 'Karfreitag' },
      { nominalDate: '2026-05-14', actualDate: '2026-05-15', reason: 'Christi Himmelfahrt' },
    ],
  });

export const HouseholdRuleChecksSchema = z
  .object({
    table: z.enum(['verified', 'unverified', 'changed']),
    parityRule: z.enum(['verified', 'unverified', 'changed']),
    tableLink: z.enum(['verified', 'unverified', 'changed']),
  })
  .meta({
    id: 'HouseholdRuleChecks',
    description: [
      'The checks behind `verification`, reported separately because they fail separately and mean different things.',
      '`table`: the published document the replacements were read from is byte-for-byte unchanged. `parityRule`: the page still states the same week-parity rule, for the same year. `tableLink`: the page still points at that same document rather than a newer one.',
      "A client must not describe a schedule as freshly verified on the strength of one of these. The operator can change the sentence without touching the document, or publish next year's table and stop linking the old one.",
      "**Not covered at all:** the operator's per-holiday announcements, which restate and could amend a row. They are prose on a news page; `announcementsReviewedThrough` says how far a person has read them.",
    ].join('\n\n'),
  });

export const RuleVerificationSchema = z.enum(['verified', 'unverified', 'changed']).meta({
  id: 'RuleVerification',
  description: [
    'How the served rules stand against the document they were transcribed from.',
    '`verified`: the published document was retrieved and still matches the digest recorded when it was transcribed.',
    '`unverified`: it could not be retrieved, which is evidence of nothing — the rules are served unchanged and the client says they could not be checked.',
    '`changed`: it was retrieved and differs. The operator has published something new, so the transcription is out of date and a client must not present its dates as current.',
  ].join('\n\n'),
});

export const HouseholdRuleSourceSchema = z
  .object({
    name: z.string().min(1),
    attribution: z.string().min(1),
    landingPageUrl: z.url(),
    replacementsSourceUrl: z.url(),
    parityRuleSourceUrl: z.url(),
    timeZone: z.string().min(1),
  })
  .meta({
    id: 'HouseholdRuleSource',
    description:
      'Where the rules were transcribed from. `replacementsSourceUrl` is the document carrying the holiday table — for Koblenz an image, which is why this is a maintained transcription rather than an extraction.',
  });

export const DateRangeSchema = z.object({ from: z.iso.date(), to: z.iso.date() }).meta({
  id: 'DateRange',
  description: 'An inclusive run of calendar dates. `from` is never after `to`.',
});

export const HouseholdRuleEditionSchema = z
  .object({
    editionId: z.string().min(1),
    weekYear: z.number().int(),
    coverage: DateRangeSchema,
    replacementAuthority: DateRangeSchema,
    parity: WeekParityRuleSchema,
    replacements: z.array(CollectionDateReplacementSchema),
    source: HouseholdRuleSourceSchema,
    revision: z.string().min(1),
    announcementsReviewedThrough: z.iso.date(),
    checks: HouseholdRuleChecksSchema,
    verification: RuleVerificationSchema,
  })
  .meta({
    id: 'HouseholdRuleEdition',
    description: [
      'The rules the operator published for one **ISO week-year**, with their own source, coverage and verification.',
      '`weekYear` is the ISO week-year the parity governs, **not** the calendar year. A nominal collection date selects its edition by the ISO week-year of that date, which is how a date in the final week of December can still be governed by the outgoing year: 2027-01-01 lies in ISO 2026-W53. Selecting by calendar year would apply the next edition a week early.',
      'Editions are verified independently. A newly published year says nothing about the year before it, and must never cause its dates to be withheld.',
      "A replacement published in one edition may move a nominal date governed by another — operators publish the New Year row in the arriving year's table. A client therefore looks replacements up across every edition by nominal date, and still applies at most one per nominal date.",
      '`replacementAuthority` is which nominal dates this edition’s **table** accounts for, and it is not `coverage`. `coverage` is the period the parity rule governs; this is the period the holiday table is a complete statement for. Inside it, a nominal date with no row is one the operator collects normally. Outside it, the same absence means nothing at all, and a client must withhold the date rather than present an assumed collection — which is exactly what the week straddling New Year requires, because the outgoing edition governs its bins while the arriving edition’s table is the only document that says whether they move.',
      'Two editions may both be authoritative for the same days where published tables overlap. They are then required to agree; a disagreement withholds the date.',
    ].join('\n\n'),
  });

/**
 * The fields a client built before editions reads, carried alongside them.
 *
 * AR-009 clients are **installed software**. An extension already on somebody's machine reads this
 * response, and it requires a single `coverage`, `parity`, `replacements`, `source`, `revision`,
 * `announcementsReviewedThrough`, `checks` and `verification` at the top level. Replacing those with
 * `editions` would leave every installed copy unable to parse a response it still asks for — its
 * household dates and reminders would disappear while its stored weekday sat there looking fine.
 *
 * So v1 keeps them, projected from exactly **one** edition and never from a blend of several. A
 * blended parity rule is not a thing that exists: the operator inverted it between 2026 and 2027, and
 * an averaged `verification` would let one year speak for another. The projected edition is the one
 * governing the day the response was built, and `coverage` is narrowed to what that edition alone can
 * justify — the period its parity rule governs **and** its own table accounts for. A legacy client
 * therefore calculates correct dates inside that window and reports limited coverage past it, which is
 * exactly what it did before the second edition existed.
 *
 * They are optional for one case only: no edition being safely projectable at all. Saying nothing is
 * then the honest answer, and a legacy client treats the response as unusable rather than calculating
 * from a window nothing supports.
 *
 * **Deprecated.** New clients read `editions` and must ignore these; reading both is how the two
 * representations drift apart.
 */
const legacyProjection = {
  coverage: DateRangeSchema.optional(),
  parity: WeekParityRuleSchema.optional(),
  replacements: z.array(CollectionDateReplacementSchema).optional(),
  source: HouseholdRuleSourceSchema.optional(),
  revision: z.string().min(1).optional(),
  announcementsReviewedThrough: z.iso.date().optional(),
  checks: HouseholdRuleChecksSchema.optional(),
  verification: RuleVerificationSchema.optional(),
};

export const HouseholdRulesSchema = z
  .object({
    providerId: z.string().min(1),
    cityId: z.string().min(1),
    editions: z.array(HouseholdRuleEditionSchema).min(1),
    checkedAt: z.iso.datetime(),
    ...legacyProjection,
  })
  .meta({
    id: 'HouseholdRules',
    description: [
      'The municipal rules a client calculates household collections from, as one edition per published ISO week-year.',
      'Each edition carries its own `coverage`, which is a hard boundary: the operator publishes holiday replacements one year at a time, so beyond the covered period nothing is known about whether a week is moved. A client reports limited coverage there rather than extending a parity rule — the rule is stated per year and can be inverted between years.',
      'There is deliberately no schedule-wide parity, coverage or verification. A single verdict across every edition would let a newly published year speak for the one a household is living in.',
      '`coverage`, `parity`, `replacements`, `source`, `revision`, `announcementsReviewedThrough`, `checks` and `verification` appear at the top level **only for clients built before editions existed**, and are deprecated. They project one single edition — the one governing the day the response was built — with its coverage narrowed to the period that edition’s own parity rule and own table both support, so a legacy client calculates correct dates and reports limited coverage beyond them. They are never a blend of several editions, and a client that understands `editions` must ignore them.',
    ].join('\n\n'),
  });

export type HouseholdRules = z.infer<typeof HouseholdRulesSchema>;

export const HouseholdRulesResponseSchema = z.object({ data: HouseholdRulesSchema }).meta({
  id: 'HouseholdRulesResponse',
  description:
    'The municipal rules for the household bins this provider publishes no calendar for, with the period they cover and how they stand against the documents they were transcribed from.',
});
