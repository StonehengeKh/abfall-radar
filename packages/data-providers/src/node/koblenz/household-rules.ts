import type {
  CollectionDateReplacement,
  HouseholdRuleEdition,
  HouseholdRuleSource,
} from '@abfall-radar/domain';

/**
 * The Koblenz rules for the Braune Tonne and the Graue Tonne, transcribed from the operator's own
 * publications, one **edition** per ISO week-year.
 *
 * **These are maintained transcriptions, not extractions.** The operator publishes the week-parity
 * rule as a sentence on the schedule page and each year's holiday replacements as an **image**.
 * Neither is machine-readable, and the digital calendars exclude both bins outright. Nothing in this
 * repository parses those images: a person read them, wrote the rows below, and recorded the digest of
 * exactly the bytes that were read. What *is* automatic is the check that the published documents
 * still match — `verifyHouseholdRuleSource` fetches them per edition and compares, so a changed source
 * stops that edition being served as verified rather than quietly producing plausible dates from a
 * superseded table.
 *
 * ## Why editions exist
 *
 * 2026 is a **53-week** ISO year. ISO 2026-W53 and ISO 2027-W01 are therefore consecutive **odd**
 * weeks, which would have put the Graue Tonne out twice running. The operator resolved it by inverting
 * the parity for 2027 and said so in its own words on
 * <https://servicebetrieb.koblenz.de/abfallwirtschaft/neues-fuer/neues-fuer-2027/>:
 *
 * > Das Jahr 2026 hat 53 und nicht wie üblich 52 Wochen. Somit folgen zum Jahreswechsel 2026/27
 * > zweimal „ungerade" Kalenderwochen (KW) aufeinander (53. KW / 1. KW). Daher ändert sich der
 * > Leerungsrhythmus von Biotonne und Restabfalltonne in 2027.
 *
 * That is why an edition is keyed by **ISO week-year** and not by calendar year: 2027-01-01 lies in
 * ISO 2026-W53 and is governed by the 2026 edition. Keying on the calendar year would apply the
 * inverted rule a week early and swap a household's bins.
 *
 * ## Refreshing this for a new year
 *
 * 1. open the schedule page, find the section that states the rule **for that year**, and record its
 *    three facts in `parityClaim`, and the section's lines as a reader sees them in `publication`;
 * 2. take the URL that section links and put it in `tableUrl`, without the volatile `cid`;
 * 3. read every row of that table and write the replacements here;
 * 4. record the document's SHA-256 in `tableDigest`, the publication's in `publicationDigest`, and set
 *    the edition's `revision`;
 * 5. set `coverage` to the period the rows and the parity claim actually describe, and no further;
 * 6. read the operator's announcements published since the last review and move
 *    `announcementsReviewedThrough` to the date a **person** read up to.
 *
 * Until that is done the application reports limited coverage past the covered period. It does **not**
 * extrapolate the parity rule, which the operator states per year and not as a standing rule — and the
 * 2027 inversion is the proof that extrapolating it would have been wrong.
 */

export const KOBLENZ_SCHEDULE_PAGE_URL =
  'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine/';

/**
 * The page explaining the 2026/2027 transition, kept as the attribution for the parity change itself.
 *
 * Recorded rather than fetched: it is corroboration a reviewer can follow, not a runtime input.
 */
export const KOBLENZ_TRANSITION_NOTICE_URL =
  'https://servicebetrieb.koblenz.de/abfallwirtschaft/neues-fuer/neues-fuer-2027/';

/**
 * The facts a year's section on the schedule page must still state.
 *
 * Declared rather than hashed from the whole page, and **scoped to one year's section**. The operator
 * publishes the years side by side, so a fingerprint taken across the page reports a change every time
 * a new year appears — which is exactly how an unchanged 2026 transcription came to report itself as
 * out of date. The digest below is taken over these three canonicalised facts alone.
 */
export interface KoblenzParityClaim {
  /** The year the section says the rule applies to, as the operator writes it. */
  readonly year: number;
  /** The operator's own words for the bin emptied in even ISO weeks. */
  readonly even: string;
  /** The operator's own words for the bin emptied in odd ISO weeks. */
  readonly odd: string;
}

/** Everything the automatic checks need for one edition, kept beside the rows they verify. */
export interface KoblenzEditionSource {
  readonly editionId: string;
  /** The published table, without the operator's volatile `cid` query. */
  readonly tableUrl: string;
  /**
   * SHA-256 of the published table as retrieved when the rows were transcribed.
   *
   * The whole value of this constant is that it is **not** derived from anything at runtime: it is the
   * fingerprint of the document a person actually read.
   */
  readonly tableDigest: string;
  /**
   * The representations this particular table may arrive as.
   *
   * Declared per edition rather than widened globally, because the two published tables genuinely
   * differ: the 2026 document is a JPEG at a `.jpg` path, while the 2027 document sits at a `.png`
   * path and is served as `image/jpeg`. Listing what each one actually is keeps the check narrow
   * instead of accepting any image anywhere.
   */
  readonly tableMediaTypes: readonly string[];
  readonly parityClaim: KoblenzParityClaim;
  /** SHA-256 of `gilt-fuer:<year>|geraden:<even>|ungeraden:<odd>`. */
  readonly parityClaimDigest: string;
  /**
   * The year's publication on the schedule page, exactly as a reader sees it, as a person approved it.
   *
   * This is the reference evidence the page is compared with: the page verifies a year only while it
   * still publishes these statements and nothing unapproved about them (`household-publications.ts`).
   * Each string is one line as published, in the operator's own words and spelling — the 2027 section's
   * "Feiertage 202" is the operator's text, not a transcription error — because what is compared is the
   * published text, not a corrected one.
   */
  readonly publication: KoblenzApprovedPublication;
  /**
   * SHA-256 of `canonicalPublication(source)`: the approved publication above, canonicalised.
   *
   * Pinned so that the approved text cannot change without the change being visible in review, exactly
   * as `parityClaimDigest` pins the parity claim. Introduced in AR-010 revision 8; the independent
   * revision 8 closure review recomputed both values from its own extraction and found them suitable as
   * reference evidence (ADR 0008 stays Proposed).
   */
  readonly publicationDigest: string;
}

/**
 * One year's approved publication, line by line as published.
 *
 * The four required statements must all be on the page, in that year's section. The supplementary lines
 * are the rest of the section as published: they may be removed, but an altered one is not approved text
 * and is judged like any other unapproved content.
 */
export interface KoblenzApprovedPublication {
  /** The line introducing the year's rule. */
  readonly opener: string;
  /** The rule's even-week half, as a line of its own. */
  readonly evenWeeks: string;
  /** The rule's odd-week half, as a line of its own. */
  readonly oddWeeks: string;
  /** The words of the link to `tableUrl`. The link itself, not only its words, is required. */
  readonly tableLabel: string;
  readonly supplementary: readonly string[];
}

/**
 * Builds the replacement rows for one holiday.
 *
 * Written as the published table is read — a list of dates in order, each moving to the next one along
 * in the direction the arrows point — so a transcription error is visible as a wrong date rather than
 * hidden in an index. `later` walks forwards (Nachverlegung), `earlier` walks backwards
 * (Vorverlegung).
 */
const shift = (
  reason: string,
  direction: 'later' | 'earlier',
  /** The nominal dates the operator moves, in calendar order, and the date the first one moves to. */
  { target, nominal }: { readonly target: string; readonly nominal: readonly string[] },
): CollectionDateReplacement[] => {
  const chain = direction === 'later' ? [...nominal, target] : [target, ...nominal];

  return nominal.map((nominalDate, index) => ({
    nominalDate,
    actualDate: direction === 'later' ? (chain[index + 1] as string) : (chain[index] as string),
    reason,
  }));
};

/**
 * Every row of "Feiertagsverlegungen 2026", in the operator's order.
 *
 * Each entry names the holiday exactly as the table does. The cross-check against the press notices is
 * recorded in [AR-007](../../../../../docs/tasks/AR-007-household-bin-schedules.md); where a notice
 * exists, it states the same mapping.
 */
const KOBLENZ_REPLACEMENTS_2026: readonly CollectionDateReplacement[] = [
  // Neujahr, Thursday 01.01.: the Thursday and Friday routes move one day later.
  ...shift('Neujahr', 'later', { nominal: ['2026-01-01', '2026-01-02'], target: '2026-01-03' }),
  // Rosenmontag, Monday 16.02.: the whole week moves one day later.
  ...shift('Rosenmontag', 'later', {
    nominal: ['2026-02-16', '2026-02-17', '2026-02-18', '2026-02-19', '2026-02-20'],
    target: '2026-02-21',
  }),
  /*
   * Karfreitag, Friday 03.04.: the whole week moves one day **earlier**, so the Monday route is
   * collected on the Saturday before. The operator's notice of 2026-03-20 states this row exactly:
   * "Die Biotonnen der Montagsreviere werden somit bereits am Samstag, den 28.03.2026 entleert".
   */
  ...shift('Karfreitag', 'earlier', {
    target: '2026-03-28',
    nominal: ['2026-03-30', '2026-03-31', '2026-04-01', '2026-04-02', '2026-04-03'],
  }),
  // Ostermontag, Monday 06.04.: the whole week moves one day later.
  ...shift('Ostermontag', 'later', {
    nominal: ['2026-04-06', '2026-04-07', '2026-04-08', '2026-04-09', '2026-04-10'],
    target: '2026-04-11',
  }),
  // Maifeiertag, Friday 01.05.: only the Friday route moves.
  ...shift('Maifeiertag', 'later', { nominal: ['2026-05-01'], target: '2026-05-02' }),
  // Christi Himmelfahrt, Thursday 14.05.: the Thursday and Friday routes move one day later.
  ...shift('Christi Himmelfahrt', 'later', {
    nominal: ['2026-05-14', '2026-05-15'],
    target: '2026-05-16',
  }),
  // Pfingstmontag, Monday 25.05.: the whole week moves one day later.
  ...shift('Pfingstmontag', 'later', {
    nominal: ['2026-05-25', '2026-05-26', '2026-05-27', '2026-05-28', '2026-05-29'],
    target: '2026-05-30',
  }),
  // Fronleichnam, Thursday 04.06.: the Thursday and Friday routes move one day later.
  ...shift('Fronleichnam', 'later', {
    nominal: ['2026-06-04', '2026-06-05'],
    target: '2026-06-06',
  }),
  // Weihnachten I, Friday 25.12.: the whole week moves one day earlier, Monday onto the Saturday before.
  ...shift('Weihnachten I', 'earlier', {
    target: '2026-12-19',
    nominal: ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25'],
  }),
];

/**
 * Every row of "Feiertagsverlegungen 2027", in the operator's order.
 *
 * Transcribed on 2026-12-17 from the linked image and corroborated row for row against page 23 of the
 * operator's own `Abfallratgeber 2027`, whose text version lists the same eight holidays with the same
 * dates. The image draws each row's arrows in the band directly above it; a row with one arrow moves
 * one route and a row with five moves the whole week.
 *
 * **The Neujahr row is the reason the 2026 edition now reaches into January.** It enumerates
 * Sa 26.12.2026, Mo 28.12., Di 29.12., Mi 30.12., Do 31.12., Fr 01.01.2027 and Sa 02.01.2027, and
 * draws exactly **one** arrow — over 01.01. to 02.01. The four December weekdays carry no arrow, which
 * is the operator stating they are collected on their normal days. Those dates sit in ISO 2026-W53 and
 * are therefore governed by the 2026 edition's parity, while the row that moves one of them is
 * published here, in the 2027 table.
 *
 * Absent by arithmetic rather than omission: Maifeiertag (01.05.2027 is a Saturday), Tag der Deutschen
 * Einheit (03.10. Sunday) and both Weihnachtstage (25./26.12. Saturday and Sunday) displace no weekday
 * route, so the operator publishes no row for them.
 */
const KOBLENZ_REPLACEMENTS_2027: readonly CollectionDateReplacement[] = [
  // Neujahr, Friday 01.01.: one arrow only — the Friday route moves to the Saturday.
  ...shift('Neujahr', 'later', { nominal: ['2027-01-01'], target: '2027-01-02' }),
  // Rosenmontag, Monday 08.02.: the whole week moves one day later.
  ...shift('Rosenmontag', 'later', {
    nominal: ['2027-02-08', '2027-02-09', '2027-02-10', '2027-02-11', '2027-02-12'],
    target: '2027-02-13',
  }),
  // Karfreitag, Friday 26.03.: the whole week moves one day earlier, Monday onto the Saturday before.
  ...shift('Karfreitag', 'earlier', {
    target: '2027-03-20',
    nominal: ['2027-03-22', '2027-03-23', '2027-03-24', '2027-03-25', '2027-03-26'],
  }),
  // Ostermontag, Monday 29.03.: the whole week moves one day later.
  ...shift('Ostermontag', 'later', {
    nominal: ['2027-03-29', '2027-03-30', '2027-03-31', '2027-04-01', '2027-04-02'],
    target: '2027-04-03',
  }),
  // Christi Himmelfahrt, Thursday 06.05.: the Thursday and Friday routes move one day later.
  ...shift('Christi Himmelfahrt', 'later', {
    nominal: ['2027-05-06', '2027-05-07'],
    target: '2027-05-08',
  }),
  // Pfingstmontag, Monday 17.05.: the whole week moves one day later.
  ...shift('Pfingstmontag', 'later', {
    nominal: ['2027-05-17', '2027-05-18', '2027-05-19', '2027-05-20', '2027-05-21'],
    target: '2027-05-22',
  }),
  // Fronleichnam, Thursday 27.05.: the Thursday and Friday routes move one day later.
  ...shift('Fronleichnam', 'later', {
    nominal: ['2027-05-27', '2027-05-28'],
    target: '2027-05-29',
  }),
  // Allerheiligen, Monday 01.11.: the whole week moves one day later.
  ...shift('Allerheiligen', 'later', {
    nominal: ['2027-11-01', '2027-11-02', '2027-11-03', '2027-11-04', '2027-11-05'],
    target: '2027-11-06',
  }),
];

const sourceFor = (tableUrl: string): HouseholdRuleSource => ({
  name: 'Kommunaler Servicebetrieb',
  attribution: 'Kommunaler Servicebetrieb, Koblenz',
  landingPageUrl: KOBLENZ_SCHEDULE_PAGE_URL,
  replacementsSourceUrl: tableUrl,
  parityRuleSourceUrl: KOBLENZ_SCHEDULE_PAGE_URL,
  timeZone: 'Europe/Berlin',
});

/**
 * The date through which a **person** has read the operator's announcements for amendments.
 *
 * Nothing automatic covers this, and nothing automatic may move it. The per-holiday notices are free
 * prose on a news page: a notice that *amends* a row looks exactly like one that restates it, so a
 * parser guessing at them would be a machine inventing collection dates. Retrieving the page proves
 * only that bytes arrived.
 *
 * It is deliberately shared by both editions and deliberately **not** advanced for the 2027 edition
 * transcribed in AR-010: no person has reviewed the operator's announcements past this date, and a
 * newer edition does not change that. Moving it is an owner action.
 */
export const KOBLENZ_ANNOUNCEMENTS_REVIEWED_THROUGH = '2026-09-23';

export const KOBLENZ_EDITION_SOURCES: readonly KoblenzEditionSource[] = [
  {
    editionId: 'koblenz-2026',
    tableUrl:
      'https://servicebetrieb.koblenz.de/downloads/abfallratgeber-zusatzinformationen/feiertagsverlegungen-2026.jpg',
    tableDigest: '92337b89b01dd1c17d009dbc11a7fa70e0ecf7847347f4607efe9399a3b50df8',
    tableMediaTypes: ['image/jpeg', 'image/jpg'],
    parityClaim: { year: 2026, even: 'braune', odd: 'grauen' },
    /*
     * Unchanged from AR-007. Scoping the extraction to one year's section reproduces exactly the three
     * facts that were pinned when only 2026 was published, so restoring this check restores the
     * original provenance rather than re-baselining it.
     */
    parityClaimDigest: '9b87516b0eec76388b4d9db89c7a89c04b3f628aea8607a630627d3418cce754',
    publication: {
      opener: 'Grundsätzlich gilt für 2026:',
      evenWeeks: 'in geraden Kalenderwochen: Abfuhr Braune Tonne',
      oddWeeks: 'in ungeraden Kalenderwochen: Abfuhr der Grauen Tonne',
      tableLabel: 'Feiertagsverlegungen 2026',
      supplementary: [
        'Bitte klicken Sie einfach Ihren Stadtteil an, um zu den Sammelterminen für',
        'Altpapier - Grünschnitt - Gelbe Säcke - Weihnachtsbäume und Schadtoffe/Elektrokleinteile',
        'zum Ausdrucken zu gelangen.',
        'Bitte beachten Sie, dass die Feiertage 2026 bei den unten gelisteten Wertstoff- und Schadstoffsammlungsterminen bereits berücksichtigt wurden.',
        'Den genauen Abfuhrtag Ihrer Grauen Tonne (Restabfalltonne) oder Ihrer Braunen Tonne (Biotonne) können Sie telefonisch erfragen unter 129-4545.',
        '(gelten nur für die Graue Tonne und die Braune Tonne)',
      ],
    },
    publicationDigest: 'b846da7a5a470dbea4bc5c6907852481c8f7aaf06112f04c8c08da756c2c1d6e',
  },
  {
    editionId: 'koblenz-2027',
    tableUrl:
      'https://servicebetrieb.koblenz.de/bilder/abfallratgeber/2027-feiertagsverlegungen.png',
    tableDigest: '0fe26e0d8a46fbfc8731997fca2ed245fd901c8fa06f9ce7154b5cfac3716a15',
    tableMediaTypes: ['image/jpeg', 'image/jpg', 'image/png'],
    parityClaim: { year: 2027, even: 'grauen', odd: 'braune' },
    parityClaimDigest: 'a4dbdd5915c2bac876d6e4a7c6b5a185e17ed3f2fd44e6e97052196cc117106c',
    publication: {
      opener: 'Grundsätzlich gilt für 2027:',
      evenWeeks: 'in geraden Kalenderwochen: Abfuhr Grauen Tonne',
      oddWeeks: 'in ungeraden Kalenderwochen: Abfuhr Braune Tonne',
      tableLabel: 'Feiertagsverlegungen 2027',
      supplementary: [
        'Bitte klicken Sie einfach Ihren Stadtteil an, um zu den Sammelterminen für',
        'Altpapier - Grünschnitt - Gelbe Säcke - Weihnachtsbäume und Schadtoffe/Elektrokleinteile',
        'zum Ausdrucken zu gelangen.',
        'Bitte beachten Sie, dass die Feiertage 202 bei den unten gelisteten Wertstoff- und Schadstoffsammlungsterminen bereits berücksichtigt wurden.',
        'Den genauen Abfuhrtag Ihrer Grauen Tonne (Restabfalltonne) oder Ihrer Braunen Tonne (Biotonne) können Sie telefonisch erfragen unter 129-4545.',
        '(gelten nur für die Graue Tonne und die Braune Tonne)',
      ],
    },
    publicationDigest: '0a7145f0691a9957dc2250ad414cc8bfc1ce04220ba9dbf645e6d62a3be5ce6d',
  },
];

/** The editions as served, minus the verification state, which only a fetch can establish. */
export const KOBLENZ_HOUSEHOLD_EDITIONS: readonly Omit<
  HouseholdRuleEdition,
  'verification' | 'checks'
>[] = [
  {
    editionId: 'koblenz-2026',
    weekYear: 2026,
    /*
     * **Why this now ends on 2027-01-03 rather than 2026-12-26.**
     *
     * AR-007 stopped at the last day the 2026 table described, because nothing published said whether
     * the week of 28.12.2026 was moved. That week is ISO 2026-W53, and the operator has since
     * published the answer in two places: the 2027 table's Neujahr row enumerates 28.12. to 02.01. and
     * moves only the Friday, and the transition notice states that W53 and W01 are consecutive odd
     * weeks in the rhythm. 2027-01-03 is the Sunday that ends ISO 2026-W53 — no route is collected on
     * it, so the boundary adds no date, but it leaves no false gap before the 2027 edition begins.
     *
     * This is evidence, not extrapolation: without the 2027 publication the old boundary would still
     * stand.
     */
    coverage: { from: '2026-01-01', to: '2027-01-03' },
    /*
     * **What the 2026 table itself accounts for**, which is not the same period its parity governs.
     *
     * The image's first row is the Neujahr week of 2025/26 — 27.12.2025 through 03.01.2026 — and its
     * last is Weihnachten I, ending 26.12.2026. Between those it is the complete statement: a date with
     * no row is a date the operator collects normally.
     *
     * It stops there, and the operator's own first row is the proof of why. The week straddling New
     * Year is described in the **arriving** year's table, which is how 29.–31.12.2025 appear here
     * rather than in the 2025 document. So this table says nothing whatsoever about 28.–31.12.2026,
     * and reading its silence about those days as "not moved" would be inventing the one week AR-007
     * deliberately refused to cover.
     */
    replacementAuthority: { from: '2025-12-27', to: '2026-12-26' },
    /*
     * "in geraden Kalenderwochen: Braune Tonne" and "in ungeraden Kalenderwochen: Graue Tonne", as the
     * schedule page's 2026 section states it. ISO weeks, which is what a German municipal calendar
     * means by Kalenderwoche.
     */
    parity: { even: 'bio', odd: 'residual' },
    replacements: [...KOBLENZ_REPLACEMENTS_2026],
    announcementsReviewedThrough: KOBLENZ_ANNOUNCEMENTS_REVIEWED_THROUGH,
    source: sourceFor(
      'https://servicebetrieb.koblenz.de/downloads/abfallratgeber-zusatzinformationen/feiertagsverlegungen-2026.jpg',
    ),
    /* 2026.2: the rows are untouched; the covered period now reaches the end of ISO 2026-W53. */
    revision: '2026.2',
  },
  {
    editionId: 'koblenz-2027',
    weekYear: 2027,
    /*
     * Begins on the Monday of ISO 2027-W01. Ends on the Sunday that closes ISO 2027-W51, deliberately
     * short of the final week of the year: ISO 2027-W52 runs from 27.12.2027 into 02.01.2028, and the
     * operator's own habit — proven by the Neujahr row above — is to describe that straddling week in
     * the *following* year's table, which does not exist yet. Stopping here is the same conservative
     * reading that left W53 uncovered until the 2027 table appeared.
     */
    coverage: { from: '2027-01-04', to: '2027-12-26' },
    /*
     * **Begins in December 2026**, where this table's own Neujahr row begins.
     *
     * The row enumerates Sa 26.12.2026, Mo 28.12., Di 29.12., Mi 30.12., Do 31.12., Fr 01.01.2027 and
     * Sa 02.01.2027, and draws exactly one arrow. This document is therefore the authority for the
     * week ISO 2026-W53 — whose parity still belongs to the 2026 edition — and it is the only
     * published evidence that those four December weekdays are collected normally and that the Friday
     * route moves to the Saturday.
     *
     * 26.12.2026 is deliberately claimed by both tables. Each shows that Saturday without an arrow, so
     * they agree, and an overlap where two publications say the same thing is not a conflict.
     *
     * It runs to the end of the covered period rather than to the last row: a table titled
     * "Feiertagsverlegungen 2027" accounts for the whole of 2027, and the absence of a Christmas row is
     * arithmetic — 25./26.12.2027 are a Saturday and a Sunday and displace no weekday route.
     */
    replacementAuthority: { from: '2026-12-26', to: '2027-12-26' },
    /*
     * Inverted, and stated by the operator three times: the schedule page's 2027 section, page 12 of
     * the Abfallratgeber 2027 ("Graue Tonne … wird 2027 in den geraden Kalenderwochen geleert"), and
     * the transition notice at `KOBLENZ_TRANSITION_NOTICE_URL`.
     */
    parity: { even: 'residual', odd: 'bio' },
    replacements: [...KOBLENZ_REPLACEMENTS_2027],
    announcementsReviewedThrough: KOBLENZ_ANNOUNCEMENTS_REVIEWED_THROUGH,
    source: sourceFor(
      'https://servicebetrieb.koblenz.de/bilder/abfallratgeber/2027-feiertagsverlegungen.png',
    ),
    revision: '2027.1',
  },
];
