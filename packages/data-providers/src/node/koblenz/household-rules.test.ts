import { createHash } from 'node:crypto';
import { HouseholdCollectionRulesSchema } from '@abfall-radar/domain';
import { describe, expect, it, vi } from 'vitest';
import { approvedPublicationDigest } from './household-publications';
import {
  KOBLENZ_ANNOUNCEMENTS_REVIEWED_THROUGH,
  KOBLENZ_EDITION_SOURCES,
  KOBLENZ_HOUSEHOLD_EDITIONS,
  type KoblenzEditionSource,
} from './household-rules';
import {
  canonicalParityClaim,
  getKoblenzHouseholdRules,
  overallVerification,
  readPublications,
  verifyHouseholdRuleSource,
} from './household-verification';

/**
 * The transcriptions themselves, asserted row by row, and the per-edition checks that guard them.
 *
 * This is the one place in the repository where dates were copied from a document by a person, so it
 * is the one place where a test can only check that the copy is *self-consistent and complete* — it
 * cannot re-read the image. What these assertions protect is each transcription against later edits,
 * and the checks against the failure that made AR-010 necessary: one year's publication invalidating
 * another's.
 */

const editionOf = (weekYear: number) => {
  const edition = KOBLENZ_HOUSEHOLD_EDITIONS.find((entry) => entry.weekYear === weekYear);

  if (edition === undefined) {
    throw new Error(`no edition for ${weekYear}`);
  }

  return edition;
};

const sourceOf = (editionId: string): KoblenzEditionSource => {
  const source = KOBLENZ_EDITION_SOURCES.find((entry) => entry.editionId === editionId);

  if (source === undefined) {
    throw new Error(`no source for ${editionId}`);
  }

  return source;
};

const EDITION_2026 = editionOf(2026);
const EDITION_2027 = editionOf(2027);

describe('the published editions', () => {
  it('is a valid rule set once verification is filled in', () => {
    const complete = {
      providerId: 'koblenz-servicebetrieb',
      cityId: 'koblenz',
      checkedAt: '2026-12-17T08:00:00.000Z',
      editions: KOBLENZ_HOUSEHOLD_EDITIONS.map((edition) => ({
        ...edition,
        checks: { table: 'verified', parityRule: 'verified', tableLink: 'verified' } as const,
        verification: 'verified' as const,
      })),
    };

    expect(HouseholdCollectionRulesSchema.safeParse(complete).success).toBe(true);
  });

  it('states the 2026 parity the operator publishes: brown in even weeks, grey in odd', () => {
    expect(EDITION_2026.parity).toEqual({ even: 'bio', odd: 'residual' });
  });

  /**
   * The inversion, and the reason for it.
   *
   * 2026 is a 53-week ISO year, so ISO 2026-W53 and ISO 2027-W01 are consecutive odd weeks. The
   * operator inverted the 2027 parity to keep the bins alternating and said so on its own
   * "Neues für 2027" page. Extrapolating 2026's rule would have put the grey bin out twice running.
   */
  it('states the inverted 2027 parity: grey in even weeks, brown in odd', () => {
    expect(EDITION_2027.parity).toEqual({ even: 'residual', odd: 'bio' });
  });

  it('keys each edition by ISO week-year rather than calendar year', () => {
    expect(KOBLENZ_HOUSEHOLD_EDITIONS.map((edition) => edition.weekYear)).toEqual([2026, 2027]);
  });

  /**
   * The 2026 edition now reaches into January, and only because the operator published the answer.
   *
   * AR-007 stopped at 2026-12-26 because nothing described the week of 28.12.2026. The 2027 table's
   * Neujahr row now enumerates that week and moves only the Friday, so the covered period runs to the
   * Sunday that closes ISO 2026-W53.
   */
  it('covers ISO 2026-W53 on the strength of the 2027 publication', () => {
    expect(EDITION_2026.coverage).toEqual({ from: '2026-01-01', to: '2027-01-03' });
  });

  /**
   * And stops short of the week that straddles the next New Year, for exactly the same reason the
   * old boundary existed: ISO 2027-W52 runs into 2028 and will be described by the 2028 table.
   */
  it('stops the 2027 edition before the week that straddles the next year', () => {
    expect(EDITION_2027.coverage).toEqual({ from: '2027-01-04', to: '2027-12-26' });
  });

  it('leaves no gap between the two editions', () => {
    // 2027-01-03 is a Sunday; the next edition opens on the Monday. No collection day falls between.
    expect(EDITION_2027.coverage.from > EDITION_2026.coverage.to).toBe(true);
    expect(new Date(EDITION_2027.coverage.from).getTime()).toBe(
      new Date(EDITION_2026.coverage.to).getTime() + 86_400_000,
    );
  });

  it('does not advance the human review date for a newly transcribed edition', () => {
    // Nothing automatic may move this, and a newer transcription is not a newer reading of notices.
    expect(KOBLENZ_ANNOUNCEMENTS_REVIEWED_THROUGH).toBe('2026-12-19');
    for (const edition of KOBLENZ_HOUSEHOLD_EDITIONS) {
      expect(edition.announcementsReviewedThrough).toBe(KOBLENZ_ANNOUNCEMENTS_REVIEWED_THROUGH);
    }
  });

  it('attributes each edition to its own published table', () => {
    expect(EDITION_2026.source.replacementsSourceUrl).toBe(
      'https://servicebetrieb.koblenz.de/downloads/abfallratgeber-zusatzinformationen/feiertagsverlegungen-2026.jpg',
    );
    expect(EDITION_2027.source.replacementsSourceUrl).toBe(
      'https://servicebetrieb.koblenz.de/bilder/abfallratgeber/2027-feiertagsverlegungen.png',
    );
  });

  it('records a distinct revision per edition', () => {
    expect(EDITION_2026.revision).toBe('2026.2');
    expect(EDITION_2027.revision).toBe('2027.1');
  });
});

/**
 * Every row of the 2026 table, unchanged from AR-007.
 *
 * Written out as the operator's own table reads, holiday by holiday, so a reviewer can hold the image
 * beside this list. A missing row is a silently wrong date on somebody's screen.
 */
describe('the nine transcribed 2026 holidays', () => {
  it.each([
    ['Neujahr', '2026-01-01', '2026-01-02'],
    ['Neujahr', '2026-01-02', '2026-01-03'],
    ['Rosenmontag', '2026-02-16', '2026-02-17'],
    ['Rosenmontag', '2026-02-17', '2026-02-18'],
    ['Rosenmontag', '2026-02-18', '2026-02-19'],
    ['Rosenmontag', '2026-02-19', '2026-02-20'],
    ['Rosenmontag', '2026-02-20', '2026-02-21'],
    // Vorverlegung: the whole week is collected one day earlier, the Monday route on the Saturday.
    ['Karfreitag', '2026-03-30', '2026-03-28'],
    ['Karfreitag', '2026-03-31', '2026-03-30'],
    ['Karfreitag', '2026-04-01', '2026-03-31'],
    ['Karfreitag', '2026-04-02', '2026-04-01'],
    ['Karfreitag', '2026-04-03', '2026-04-02'],
    ['Ostermontag', '2026-04-06', '2026-04-07'],
    ['Ostermontag', '2026-04-07', '2026-04-08'],
    ['Ostermontag', '2026-04-08', '2026-04-09'],
    ['Ostermontag', '2026-04-09', '2026-04-10'],
    ['Ostermontag', '2026-04-10', '2026-04-11'],
    // Only the Friday route moves, which the notice of 2026-04-27 states.
    ['Maifeiertag', '2026-05-01', '2026-05-02'],
    ['Christi Himmelfahrt', '2026-05-14', '2026-05-15'],
    ['Christi Himmelfahrt', '2026-05-15', '2026-05-16'],
    ['Pfingstmontag', '2026-05-25', '2026-05-26'],
    ['Pfingstmontag', '2026-05-26', '2026-05-27'],
    ['Pfingstmontag', '2026-05-27', '2026-05-28'],
    ['Pfingstmontag', '2026-05-28', '2026-05-29'],
    ['Pfingstmontag', '2026-05-29', '2026-05-30'],
    ['Fronleichnam', '2026-06-04', '2026-06-05'],
    ['Fronleichnam', '2026-06-05', '2026-06-06'],
    ['Weihnachten I', '2026-12-21', '2026-12-19'],
    ['Weihnachten I', '2026-12-22', '2026-12-21'],
    ['Weihnachten I', '2026-12-23', '2026-12-22'],
    ['Weihnachten I', '2026-12-24', '2026-12-23'],
    ['Weihnachten I', '2026-12-25', '2026-12-24'],
  ])('%s moves %s to %s', (reason, nominalDate, actualDate) => {
    expect(
      EDITION_2026.replacements.find((replacement) => replacement.nominalDate === nominalDate),
    ).toEqual({ nominalDate, actualDate, reason });
  });

  it('carries exactly the rows the table publishes and no more', () => {
    expect(EDITION_2026.replacements).toHaveLength(32);
    expect(new Set(EDITION_2026.replacements.map((row) => row.reason)).size).toBe(9);
  });
});

/**
 * Every row of the 2027 table, transcribed in AR-010.
 *
 * Read from the linked image and corroborated row for row against page 23 of the operator's
 * `Abfallratgeber 2027`. The image draws each row's arrows in the band directly above it: one arrow
 * moves one route, five move the whole week.
 */
describe('the eight transcribed 2027 holidays', () => {
  it.each([
    // One arrow only. The four December weekdays beside it carry none and are therefore not moved.
    ['Neujahr', '2027-01-01', '2027-01-02'],
    ['Rosenmontag', '2027-02-08', '2027-02-09'],
    ['Rosenmontag', '2027-02-09', '2027-02-10'],
    ['Rosenmontag', '2027-02-10', '2027-02-11'],
    ['Rosenmontag', '2027-02-11', '2027-02-12'],
    ['Rosenmontag', '2027-02-12', '2027-02-13'],
    // Vorverlegung, drawn in red: the whole week one day earlier.
    ['Karfreitag', '2027-03-22', '2027-03-20'],
    ['Karfreitag', '2027-03-23', '2027-03-22'],
    ['Karfreitag', '2027-03-24', '2027-03-23'],
    ['Karfreitag', '2027-03-25', '2027-03-24'],
    ['Karfreitag', '2027-03-26', '2027-03-25'],
    ['Ostermontag', '2027-03-29', '2027-03-30'],
    ['Ostermontag', '2027-03-30', '2027-03-31'],
    ['Ostermontag', '2027-03-31', '2027-04-01'],
    ['Ostermontag', '2027-04-01', '2027-04-02'],
    ['Ostermontag', '2027-04-02', '2027-04-03'],
    ['Christi Himmelfahrt', '2027-05-06', '2027-05-07'],
    ['Christi Himmelfahrt', '2027-05-07', '2027-05-08'],
    ['Pfingstmontag', '2027-05-17', '2027-05-18'],
    ['Pfingstmontag', '2027-05-18', '2027-05-19'],
    ['Pfingstmontag', '2027-05-19', '2027-05-20'],
    ['Pfingstmontag', '2027-05-20', '2027-05-21'],
    ['Pfingstmontag', '2027-05-21', '2027-05-22'],
    ['Fronleichnam', '2027-05-27', '2027-05-28'],
    ['Fronleichnam', '2027-05-28', '2027-05-29'],
    ['Allerheiligen', '2027-11-01', '2027-11-02'],
    ['Allerheiligen', '2027-11-02', '2027-11-03'],
    ['Allerheiligen', '2027-11-03', '2027-11-04'],
    ['Allerheiligen', '2027-11-04', '2027-11-05'],
    ['Allerheiligen', '2027-11-05', '2027-11-06'],
  ])('%s moves %s to %s', (reason, nominalDate, actualDate) => {
    expect(
      EDITION_2027.replacements.find((replacement) => replacement.nominalDate === nominalDate),
    ).toEqual({ nominalDate, actualDate, reason });
  });

  it('carries exactly the rows the table publishes and no more', () => {
    expect(EDITION_2027.replacements).toHaveLength(30);
    expect(new Set(EDITION_2027.replacements.map((row) => row.reason)).size).toBe(8);
  });

  /**
   * The one row that crosses a year boundary, and the reason the lookup spans editions.
   *
   * It is printed in the 2027 table but its nominal date lies in ISO 2026-W53, which the 2026 edition
   * governs. It also moves nothing else: the operator draws no arrow over 28.–31.12.2026.
   */
  it('moves only New Year’s Day and leaves the December weekdays alone', () => {
    const december = EDITION_2027.replacements.filter((row) =>
      row.nominalDate.startsWith('2026-12'),
    );

    expect(december).toEqual([]);
    expect(EDITION_2027.replacements.filter((row) => row.reason === 'Neujahr')).toEqual([
      { nominalDate: '2027-01-01', actualDate: '2027-01-02', reason: 'Neujahr' },
    ]);
  });

  it('moves the Easter week earlier and the Whitsun week later', () => {
    const mapping = (nominalDate: string) =>
      EDITION_2027.replacements.find((row) => row.nominalDate === nominalDate)?.actualDate;

    expect(mapping('2027-03-22')).toBe('2027-03-20');
    expect(mapping('2027-05-17')).toBe('2027-05-18');
  });
});

describe('every edition’s rows', () => {
  it.each(KOBLENZ_HOUSEHOLD_EDITIONS.map((edition) => [edition.editionId, edition] as const))(
    '%s never maps one nominal date twice',
    (_id, edition) => {
      // The lookup is by nominal date, so a duplicate would silently make one of the two unreachable.
      const nominalDates = edition.replacements.map((row) => row.nominalDate);

      expect(new Set(nominalDates).size).toBe(nominalDates.length);
    },
  );

  it('never maps one nominal date differently in two editions', () => {
    const byNominalDate = new Map<string, string>();

    for (const edition of KOBLENZ_HOUSEHOLD_EDITIONS) {
      for (const row of edition.replacements) {
        const existing = byNominalDate.get(row.nominalDate);

        expect(existing === undefined || existing === row.actualDate).toBe(true);
        byNominalDate.set(row.nominalDate, row.actualDate);
      }
    }
  });

  /**
   * A row belongs to the edition that **published** it, not to the one that governs its date.
   *
   * The operator prints the New Year row in the arriving year's table while the date it moves still
   * sits in the outgoing week-year, so the 2027 edition legitimately carries a nominal date below its
   * own `coverage.from`. What must hold is that every row lands inside *some* published period —
   * otherwise it describes a collection nothing would ever generate.
   */
  it('keeps every nominal date inside some edition’s covered period', () => {
    const covers = (date: string) =>
      KOBLENZ_HOUSEHOLD_EDITIONS.some(
        (edition) => date >= edition.coverage.from && date <= edition.coverage.to,
      );

    for (const edition of KOBLENZ_HOUSEHOLD_EDITIONS) {
      for (const { nominalDate } of edition.replacements) {
        expect(covers(nominalDate)).toBe(true);
      }
    }
  });

  it('publishes the New Year row in the arriving edition while the outgoing one governs its date', () => {
    const neujahr = EDITION_2027.replacements.find((row) => row.reason === 'Neujahr');

    expect(neujahr?.nominalDate).toBe('2027-01-01');
    // Below the 2027 edition's own start, and inside the 2026 edition's covered period.
    expect((neujahr?.nominalDate ?? '') < EDITION_2027.coverage.from).toBe(true);
    expect((neujahr?.nominalDate ?? '') <= EDITION_2026.coverage.to).toBe(true);
  });
});

/**
 * What the automatic checks establish per edition, and what they deliberately do not.
 *
 * Three documents' worth of claim per year, checked separately because they fail separately: the
 * table's bytes, that year's parity sentence, and that year's link to that table. The operator's
 * announcements are not checked at all — that is human work.
 */
describe('verifying the published sources', () => {
  const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');

  const TABLE_2026 = 'the published 2026 table';
  const TABLE_2027 = 'the published 2027 table';

  const SOURCE_2026: KoblenzEditionSource = {
    ...sourceOf('koblenz-2026'),
    tableDigest: sha256(TABLE_2026),
  };

  const SOURCE_2027: KoblenzEditionSource = {
    ...sourceOf('koblenz-2027'),
    tableDigest: sha256(TABLE_2027),
  };

  const SOURCES = [SOURCE_2026, SOURCE_2027];

  /**
   * One year's section, in the shape and the words the operator publishes it: a self-contained callout.
   *
   * The words matter, because a year verifies only while its section states the approved text: the
   * operator writes "Abfuhr der Grauen Tonne" in 2026's odd-week half and "Abfuhr Braune Tonne" in
   * 2027's, with no article — so `der` appears exactly where the operator puts it. The help sentence is
   * the operator's too, because text in a publication that nobody approved is not the publication.
   */
  const section = ({
    year,
    even,
    odd,
    tableUrl,
  }: {
    year: number;
    even: string;
    odd: string;
    tableUrl: string;
  }) =>
    `<p class="paragraph callout">Den genauen Abfuhrtag Ihrer Grauen Tonne (Restabfalltonne) oder Ihrer Braunen Tonne (Biotonne) können Sie telefonisch erfragen unter 129-4545.<br/><br/>Grundsätzlich gilt für ${year}:<br/><strong>in geraden Kalenderwochen: </strong>Abfuhr ${even} Tonne<br/><strong>in ungeraden Kalenderwochen:</strong> Abfuhr ${odd === 'Grauen' ? 'der ' : ''}${odd} Tonne<br/><a href="${tableUrl}?cid=abc.def">Feiertagsverlegungen ${year}</a></p>`;

  const SECTION_2026 = section({
    year: 2026,
    even: 'Braune',
    odd: 'Grauen',
    tableUrl: SOURCE_2026.tableUrl,
  });

  const SECTION_2027 = section({
    year: 2027,
    even: 'Grauen',
    odd: 'Braune',
    tableUrl: SOURCE_2027.tableUrl,
  });

  /** Navigation, campaigns and cookie notices — everything that changes weekly and means nothing. */
  const CHROME = `
    <nav><ul><li><a href="/abfallwirtschaft/">Abfallwirtschaft</a></li>
    <li><a href="/presse/">Presse</a></li></ul></nav>
    <div class="banner">Dreck-weg-Tag 2027 — jetzt anmelden!</div>`;

  const page = (...sections: readonly string[]) =>
    `<html><body>${CHROME}<main>${sections.join('<hr/>')}</main></body></html>`;

  /**
   * Answers each URL with its own body and its own media type, as the real host does.
   *
   * The types are part of the fixture rather than an afterthought: what a response *claims to be* is
   * checked before its bytes are, so a test that omitted them would exercise a different path from
   * production.
   */
  const host = ({
    pageHtml = page(SECTION_2026, SECTION_2027) as string | null,
    tables = { [SOURCE_2026.tableUrl]: TABLE_2026, [SOURCE_2027.tableUrl]: TABLE_2027 } as Record<
      string,
      string | null
    >,
    pageType = 'text/html; charset=UTF-8',
    tableTypes = {} as Record<string, string | null>,
    redirects = {} as Record<string, string>,
  } = {}) =>
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      const redirectTo = redirects[url];

      if (redirectTo !== undefined) {
        return new Response(null, { status: 302, headers: { location: redirectTo } });
      }

      const withoutQuery = url.split('?')[0] as string;
      const table = Object.entries(tables).find(([key]) => key === withoutQuery);

      if (table !== undefined) {
        const [key, body] = table;

        return body === null
          ? new Response('missing', { status: 404 })
          : new Response(body, {
              status: 200,
              headers: { 'content-type': tableTypes[key] ?? 'image/jpeg' },
            });
      }

      if (pageHtml === null) {
        return new Response('missing', { status: 404 });
      }

      return new Response(pageHtml, {
        status: 200,
        ...(pageType === null ? {} : { headers: { 'content-type': pageType } }),
      });
    });

  const verify = async (overrides: Parameters<typeof host>[0] = {}) =>
    verifyHouseholdRuleSource({ fetch: host(overrides), editionSources: SOURCES });

  const verdicts = async (overrides: Parameters<typeof host>[0] = {}) => {
    const checks = await verify(overrides);

    return Object.fromEntries(
      [...checks].map(([editionId, result]) => [editionId, overallVerification(result)]),
    );
  };

  it('verifies one edition when the page carries only that year', async () => {
    const checks = await verify({ pageHtml: page(SECTION_2026) });

    expect(checks.get('koblenz-2026')).toEqual({
      table: 'verified',
      parityRule: 'verified',
      tableLink: 'verified',
    });
  });

  /**
   * The regression AR-010 exists for.
   *
   * The operator published a 2027 section beside an untouched 2026 one. A global match over the page
   * found six parity facts instead of three and reported 2026 as `changed`, which withheld every
   * household date in the product. Both years must now verify independently.
   */
  it('verifies both editions when both years are published side by side', async () => {
    expect(await verdicts()).toEqual({ 'koblenz-2026': 'verified', 'koblenz-2027': 'verified' });
  });

  /**
   * A second table offered for the same year, beside the pinned one.
   *
   * The page has moved on: it is pointing at a newer document while the old link sits there. Checking
   * only that the pinned URL is *among* the links attests a table nobody is being sent to any more,
   * which is precisely the failure `tableLink` exists to catch.
   */
  it('refuses a year whose section offers a second, different table', async () => {
    const twoTables = section({
      year: 2026,
      even: 'Braune',
      odd: 'Grauen',
      tableUrl: SOURCE_2026.tableUrl,
    }).replace(
      '</p>',
      '<a href="https://servicebetrieb.koblenz.de/downloads/feiertagsverlegungen-2026-neu.jpg">Feiertagsverlegungen 2026 (neu)</a></p>',
    );
    const checks = await verify({ pageHtml: page(twoTables, SECTION_2027) });

    expect(checks.get('koblenz-2026')?.tableLink).toBe('changed');
    // And the untouched neighbour is not dragged down with it.
    expect(overallVerification(checks.get('koblenz-2027') as never)).toBe('verified');
  });

  it('accepts the same document offered twice under different fingerprints', async () => {
    const restated = section({
      year: 2026,
      even: 'Braune',
      odd: 'Grauen',
      tableUrl: SOURCE_2026.tableUrl,
    }).replace(
      '</p>',
      `<br/><a href="${SOURCE_2026.tableUrl}?cid=zzz.yyy">Feiertagsverlegungen 2026</a></p>`,
    );

    // Two references to one document, differing only by the operator's volatile `cid`.
    expect((await verify({ pageHtml: page(restated, SECTION_2027) })).get('koblenz-2026')).toEqual({
      table: 'verified',
      parityRule: 'verified',
      tableLink: 'verified',
    });
  });

  /**
   * The same two links run together with nothing between them.
   *
   * A reader sees "Feiertagsverlegungen 2026Feiertagsverlegungen 2026": words nobody approved, on the
   * line that carries the year's table. The page verifies what it publishes, not what was probably
   * meant, so the year's table link is withheld — and the neighbour is untouched.
   */
  it('withholds the table link when one document is offered twice with the words run together', async () => {
    const glued = section({
      year: 2026,
      even: 'Braune',
      odd: 'Grauen',
      tableUrl: SOURCE_2026.tableUrl,
    }).replace(
      '</p>',
      `<a href="${SOURCE_2026.tableUrl}?cid=zzz.yyy">Feiertagsverlegungen 2026</a></p>`,
    );
    const checks = await verify({ pageHtml: page(glued, SECTION_2027) });

    expect(checks.get('koblenz-2026')?.tableLink).toBe('changed');
    expect(overallVerification(checks.get('koblenz-2027') as never)).toBe('verified');
  });

  /**
   * Two sections for one year that agree about the rule and disagree about the document.
   *
   * Comparing only the parity halves let the later section silently replace the earlier one's table
   * reference, so the page could offer a newer table beside the old wording and the link check would
   * still pass against whichever section happened to be read last.
   *
   * The second table bears on the table, not on the rule both sections state identically, so it is the
   * table link that is withheld; the year as a whole is withheld either way.
   */
  it('refuses a year stated twice with two different tables', async () => {
    const elsewhere = section({
      year: 2026,
      even: 'Braune',
      odd: 'Grauen',
      tableUrl: 'https://servicebetrieb.koblenz.de/downloads/feiertagsverlegungen-2026-neu.jpg',
    });
    const checks = await verify({ pageHtml: page(elsewhere, SECTION_2026, SECTION_2027) });

    expect(checks.get('koblenz-2026')?.tableLink).toBe('changed');
    expect(overallVerification(checks.get('koblenz-2026') as never)).toBe('changed');
    expect(overallVerification(checks.get('koblenz-2027') as never)).toBe('verified');
  });

  it('accepts a year stated twice identically, which is a restatement and not a conflict', async () => {
    expect(await verdicts({ pageHtml: page(SECTION_2026, SECTION_2026, SECTION_2027) })).toEqual({
      'koblenz-2026': 'verified',
      'koblenz-2027': 'verified',
    });
  });

  /**
   * A claim nobody can read is not a claim.
   *
   * A commented-out section from a previous year looks exactly like a published one to a scan over raw
   * markup, so the check would go on attesting a table the page no longer offers anybody.
   */
  /**
   * The three markers the closure review found the subtree masker still reading through.
   *
   * Each is a different kind of mistake. A nested `<template>` defeated a lazy regex pair, because a
   * template is ordinary markup that nests — the inner `</template>` closed the outer one and left the
   * rest of its content readable. `hidden="false"` was excluded on the assumption that the attribute
   * is boolean; it is enumerated, and every value but `until-found` means hidden, so the string
   * `false` hides the element rather than revealing it. And an inline `display: none` is the one
   * hiding declaration that can be established without the cascade at all.
   */
  it.each([
    [
      'a nested inert template',
      (part: string) => `<template><template><p>Entwurf</p></template>${part}</template>`,
    ],
    [
      'hidden="false", which the HTML specification reads as hidden',
      (part: string) => `<div hidden="false">${part}</div>`,
    ],
    [
      'an inline display:none declaration',
      (part: string) => `<div style="display: none">${part}</div>`,
    ],
    [
      'an inline visibility:hidden declaration',
      // A `section`, not a `p`: a paragraph cannot contain a paragraph, and a browser closes the outer
      // one at the inner tag, leaving the section a visible sibling rather than hidden content.
      (part: string) => `<section style="visibility:hidden">${part}</section>`,
    ],
    [
      'an inline display:none with !important, among other declarations',
      (part: string) => `<div style="color:#333;display:none !important;margin:0">${part}</div>`,
    ],
    [
      'an inline hiding declaration on an ancestor several levels up',
      (part: string) =>
        `<section style="display:none"><div><article>${part}</article></div></section>`,
    ],
  ])('does not read a year’s claim out of %s', async (_label, wrap) => {
    const checks = await verify({ pageHtml: page(wrap(SECTION_2026), SECTION_2027) });

    expect(checks.get('koblenz-2026')?.parityRule).toBe('changed');
    expect(checks.get('koblenz-2026')?.tableLink).toBe('changed');
    // One year's withdrawal is never another year's problem.
    expect(overallVerification(checks.get('koblenz-2027') as never)).toBe('verified');
  });

  /** The values that are *not* hiding declarations, so the policy cannot drift into refusing a page. */
  it.each([
    ['display:block', (part: string) => `<div style="display:block">${part}</div>`],
    ['visibility:visible', (part: string) => `<div style="visibility: visible">${part}</div>`],
    [
      'an unrelated declaration',
      (part: string) => `<div style="color:#333;margin:0 auto">${part}</div>`,
    ],
    [
      'a word containing none, which is not the keyword',
      (part: string) => `<div style="font-family: Nonesuch, serif">${part}</div>`,
    ],
    [
      'hidden="until-found", which a page search reveals',
      (part: string) => `<div hidden="until-found">${part}</div>`,
    ],
  ])('still reads a year’s claim under %s', async (_label, wrap) => {
    expect(await verdicts({ pageHtml: page(wrap(SECTION_2026), SECTION_2027) })).toEqual({
      'koblenz-2026': 'verified',
      'koblenz-2027': 'verified',
    });
  });

  /**
   * The section's own opening tag, carrying ordinary valid attributes beside a hiding marker.
   *
   * This is the shape the independent review demonstrated against the captured municipal page, and it
   * needs nothing unusual: a descriptive `title` is what a CMS writes. A marker that follows a quoted
   * value containing `>` was unreadable to a bound of `[^>]*`, which stopped inside the quotes — so the
   * withdrawn year kept attesting a table the page no longer offered.
   */
  const withOpeningTag = (openTag: string) =>
    SECTION_2026.replace('<p class="paragraph callout">', openTag);

  it.each([
    [
      'a quoted title containing > before hidden',
      '<p class="paragraph callout" title="Entsorgungstermine > 2026" hidden>',
    ],
    [
      'a quoted title containing > before an inline display:none',
      '<p class="paragraph callout" title="Entsorgungstermine > 2026" style="display:none">',
    ],
    [
      'a quoted title containing < before aria-hidden',
      '<p class="paragraph callout" title="Termine < 2026" aria-hidden="true">',
    ],
    [
      'an inline declaration split by a CSS comment',
      '<p class="paragraph callout" style="display: /* zurückgezogen */ none">',
    ],
    [
      'a quoted value holding apparent markup before hidden',
      `<p class="paragraph callout" data-snippet="<div hidden>&lt;/div&gt;" hidden>`,
    ],
    ['a single-quoted inline declaration', `<p class="paragraph callout" style='display:none'>`],
    [
      'mixed capitalization and generous whitespace',
      '<p class="paragraph callout"   TITLE = "Termine > 2026"   HIDDEN >',
    ],
  ])('withdraws a year whose own tag carries %s', async (_label, openTag) => {
    const checks = await verify({ pageHtml: page(withOpeningTag(openTag), SECTION_2027) });

    expect(checks.get('koblenz-2026')?.parityRule).toBe('changed');
    expect(checks.get('koblenz-2026')?.tableLink).toBe('changed');
    // The table itself still matches its digest; only what the page says about it has gone.
    expect(checks.get('koblenz-2026')?.table).toBe('verified');
    // One year's withdrawal is never another year's problem.
    expect(overallVerification(checks.get('koblenz-2027') as never)).toBe('verified');
  });

  /**
   * The false positives, which matter exactly as much.
   *
   * Reading the word `hidden` out of a tooltip withdrew a schedule the operator was still publishing.
   * A published year disappearing because of a word in an attribute is the same class of failure as a
   * withdrawn year being served, and a page is far more likely to contain the word than the marker.
   */
  it.each([
    [
      'a tooltip containing the word hidden',
      '<p class="paragraph callout" title="previous hidden collection">',
    ],
    [
      'a note quoting an aria-hidden attribute',
      '<p class="paragraph callout" data-note="aria-hidden=&quot;true&quot; wurde entfernt">',
    ],
    ['a class named not-hidden', '<p class="paragraph callout not-hidden">'],
    [
      'a data attribute quoting a display declaration',
      '<p class="paragraph callout" data-css="display:none">',
    ],
    [
      'a quoted title containing > and no marker at all',
      '<p class="paragraph callout" title="Entsorgungstermine > 2026">',
    ],
  ])('keeps reading a year whose own tag carries %s', async (_label, openTag) => {
    expect(await verdicts({ pageHtml: page(withOpeningTag(openTag), SECTION_2027) })).toEqual({
      'koblenz-2026': 'verified',
      'koblenz-2027': 'verified',
    });
  });

  it('still reads a claim that merely sits beside a hidden template', async () => {
    expect(
      await verdicts({
        pageHtml: page(`<template><p>Entwurf</p></template>${SECTION_2026}`, SECTION_2027),
      }),
    ).toEqual({ 'koblenz-2026': 'verified', 'koblenz-2027': 'verified' });
  });

  it('does not read a year’s claim out of an HTML comment', async () => {
    const commented = `<!-- ${SECTION_2026} -->`;
    const checks = await verify({ pageHtml: page(commented, SECTION_2027) });

    // The 2026 section is gone from the page, and that is what is reported.
    expect(checks.get('koblenz-2026')?.parityRule).toBe('changed');
    expect(checks.get('koblenz-2026')?.tableLink).toBe('changed');
    expect(overallVerification(checks.get('koblenz-2027') as never)).toBe('verified');
  });

  it('does not read a year’s claim out of a script or a stylesheet', async () => {
    const buried = `<script type="text/template">${SECTION_2026}</script><style>/* ${SECTION_2026} */</style>`;

    expect(await verdicts({ pageHtml: page(buried, SECTION_2027) })).toEqual({
      'koblenz-2026': 'changed',
      'koblenz-2027': 'verified',
    });
  });

  /**
   * The counterexamples the closure review found: a complete, correct section nobody can see.
   *
   * Withdrawing an annual section by hiding it, or parking next year's in a `<template>`, is ordinary
   * site maintenance. Either leaves a historical claim in the markup, and a check that reads it says
   * the operator is still publishing a table it has stopped offering.
   */
  it.each([
    ['a hidden container', (part: string) => `<div hidden>${part}</div>`],
    ['an inert template', (part: string) => `<template>${part}</template>`],
    [
      'a hidden ancestor several levels up',
      (part: string) => `<section hidden><div><article>${part}</article></div></section>`,
    ],
    ['an aria-hidden container', (part: string) => `<div aria-hidden="true">${part}</div>`],
    [
      'a hidden container nesting the same element',
      (part: string) => `<div hidden><div>${part}</div></div>`,
    ],
  ])('does not read a year\u2019s claim out of %s', async (_label, wrap) => {
    const checks = await verify({ pageHtml: page(wrap(SECTION_2026), SECTION_2027) });

    expect(checks.get('koblenz-2026')?.parityRule).toBe('changed');
    expect(checks.get('koblenz-2026')?.tableLink).toBe('changed');
    // The visible adjacent year is untouched: one year's withdrawal is not another year's problem.
    expect(overallVerification(checks.get('koblenz-2027') as never)).toBe('verified');
  });

  it('still reads a claim whose container is hidden="until-found"', async () => {
    // Collapsed for find-in-page, not withdrawn: the browser reveals it, so a reader can see it.
    const wrapped = `<div hidden="until-found">${SECTION_2026}</div>`;

    expect(await verdicts({ pageHtml: page(wrapped, SECTION_2027) })).toEqual({
      'koblenz-2026': 'verified',
      'koblenz-2027': 'verified',
    });
  });

  it('still reads a claim whose container says aria-hidden="false"', async () => {
    const wrapped = `<div aria-hidden="false">${SECTION_2026}</div>`;

    expect((await verify({ pageHtml: page(wrapped, SECTION_2027) })).get('koblenz-2026')).toEqual({
      table: 'verified',
      parityRule: 'verified',
      tableLink: 'verified',
    });
  });

  it('still reads a claim that merely follows a hidden sibling', async () => {
    const withSibling = `<div hidden><p>Archiv 2025</p></div>${SECTION_2026}`;

    expect(await verdicts({ pageHtml: page(withSibling, SECTION_2027) })).toEqual({
      'koblenz-2026': 'verified',
      'koblenz-2027': 'verified',
    });
  });

  it('hides both years when both sections sit under one hidden ancestor', async () => {
    const both = `<div hidden>${SECTION_2026}<hr/>${SECTION_2027}</div>`;

    expect(await verdicts({ pageHtml: page(both) })).toEqual({
      'koblenz-2026': 'changed',
      'koblenz-2027': 'changed',
    });
  });

  it('is not fooled by a hidden image between the claim and its link', async () => {
    const withVoid = SECTION_2026.replace('<br/><a', '<img hidden src="x.png"><br/><a');

    expect((await verify({ pageHtml: page(withVoid, SECTION_2027) })).get('koblenz-2026')).toEqual({
      table: 'verified',
      parityRule: 'verified',
      tableLink: 'verified',
    });
  });

  /**
   * A second holiday table for a published year, offered anywhere on the page.
   *
   * Revision 7 ignored it outside the year's section. But a page offering two different 2026 tables —
   * the approved one and another — is the case of a document replaced while the old link stays live,
   * so the year it names is withheld. Only that year: the neighbour is untouched.
   */
  it('withholds the year a different holiday table is offered for, wherever on the page', async () => {
    // v9: until revision 8 this link was labelled "Archiv"; a link the page labels as archive is now
    // neutral (the next test), so the competing current offer is written as one.
    const stray =
      '<footer><a href="https://servicebetrieb.koblenz.de/downloads/feiertagsverlegungen-2026-alt.jpg">Feiertagstabelle</a></footer>';

    expect(await verdicts({ pageHtml: page(SECTION_2026, SECTION_2027, stray) })).toEqual({
      'koblenz-2026': 'changed',
      'koblenz-2027': 'verified',
    });
  });

  /**
   * A table the page itself labels as archive is retired, not offered: it neither withdraws the current
   * publication nor, below, stands in for it.
   */
  it('leaves a year verified beside a table the page labels as archive', async () => {
    const archived =
      '<footer><a href="https://servicebetrieb.koblenz.de/downloads/feiertagsverlegungen-2026-alt.jpg">Archiv</a></footer>';

    expect(await verdicts({ pageHtml: page(SECTION_2026, SECTION_2027, archived) })).toEqual({
      'koblenz-2026': 'verified',
      'koblenz-2027': 'verified',
    });
  });

  it('does not let an archived copy of the approved table stand in for the current one', async () => {
    const unlinked = SECTION_2026.replace(/<a [^>]*>Feiertagsverlegungen 2026<\/a>/u, '');
    const archived = `<footer><section><h3>Archiv – nicht mehr gültig</h3><p><a href="${SOURCE_2026.tableUrl}">Feiertagsverlegungen 2026</a></p></section></footer>`;

    expect(unlinked).not.toBe(SECTION_2026);
    expect(await verdicts({ pageHtml: page(unlinked, SECTION_2027, archived) })).toEqual({
      'koblenz-2026': 'changed',
      'koblenz-2027': 'verified',
    });
  });

  it('ignores an archived table for a year no edition covers, wherever on the page', async () => {
    const archive =
      '<footer><a href="https://servicebetrieb.koblenz.de/downloads/feiertagsverlegungen-2024.jpg">Feiertagsverlegungen 2024</a></footer>';

    expect(await verdicts({ pageHtml: page(SECTION_2026, SECTION_2027, archive) })).toEqual({
      'koblenz-2026': 'verified',
      'koblenz-2027': 'verified',
    });
  });

  it('still reads a visible claim that a comment merely sits beside', async () => {
    const withComment = `<!-- Hinweis: Abfuhrtermine 2025 entfernt -->${SECTION_2026}`;

    expect(await verdicts({ pageHtml: page(withComment, SECTION_2027) })).toEqual({
      'koblenz-2026': 'verified',
      'koblenz-2027': 'verified',
    });
  });

  it('verifies both editions whichever order they appear in', async () => {
    expect(await verdicts({ pageHtml: page(SECTION_2027, SECTION_2026) })).toEqual({
      'koblenz-2026': 'verified',
      'koblenz-2027': 'verified',
    });
  });

  it('is unaffected by an unrelated future edition appearing', async () => {
    const section2028 = section({
      year: 2028,
      even: 'Braune',
      odd: 'Grauen',
      tableUrl:
        'https://servicebetrieb.koblenz.de/bilder/abfallratgeber/2028-feiertagsverlegungen.png',
    });

    expect(await verdicts({ pageHtml: page(SECTION_2026, SECTION_2027, section2028) })).toEqual({
      'koblenz-2026': 'verified',
      'koblenz-2027': 'verified',
    });
  });

  it('is unaffected by navigation and campaign content changing', async () => {
    const noisy = `<html><body><nav>Völlig andere Navigation</nav><aside>Neue Kampagne 2029</aside><main>${SECTION_2026}${SECTION_2027}</main></body></html>`;

    expect(await verdicts({ pageHtml: noisy })).toEqual({
      'koblenz-2026': 'verified',
      'koblenz-2027': 'verified',
    });
  });

  it('reports a changed parity rule for only the edition whose rule changed', async () => {
    const flipped2027 = section({
      year: 2027,
      even: 'Braune',
      odd: 'Grauen',
      tableUrl: SOURCE_2027.tableUrl,
    });
    const checks = await verify({ pageHtml: page(SECTION_2026, flipped2027) });

    expect(checks.get('koblenz-2026')?.parityRule).toBe('verified');
    expect(checks.get('koblenz-2027')?.parityRule).toBe('changed');
    expect(await verdicts({ pageHtml: page(SECTION_2026, flipped2027) })).toEqual({
      'koblenz-2026': 'verified',
      'koblenz-2027': 'changed',
    });
  });

  it('reports a changed table for only the edition whose document changed', async () => {
    const checks = await verify({
      tables: {
        [SOURCE_2026.tableUrl]: TABLE_2026,
        [SOURCE_2027.tableUrl]: 'a different 2027 table',
      },
    });

    expect(checks.get('koblenz-2026')?.table).toBe('verified');
    expect(checks.get('koblenz-2027')?.table).toBe('changed');
  });

  it('reports a changed link when a year’s section points at another document', async () => {
    const relinked = section({
      year: 2026,
      even: 'Braune',
      odd: 'Grauen',
      tableUrl: 'https://servicebetrieb.koblenz.de/downloads/x/feiertagsverlegungen-2099.jpg',
    });
    const checks = await verify({ pageHtml: page(relinked, SECTION_2027) });

    expect(checks.get('koblenz-2026')?.tableLink).toBe('changed');
    expect(checks.get('koblenz-2027')?.tableLink).toBe('verified');
  });

  it('ignores the operator’s volatile cid when comparing the linked document', async () => {
    // The page's own link carries a fingerprint that changes whenever a document is re-saved.
    const refingerprinted = SECTION_2026.replace('cid=abc.def', 'cid=zzz.yyy');

    expect(await verdicts({ pageHtml: page(refingerprinted, SECTION_2027) })).toEqual({
      'koblenz-2026': 'verified',
      'koblenz-2027': 'verified',
    });
  });

  it('fails closed for a year the page no longer states, and no other', async () => {
    const checks = await verify({ pageHtml: page(SECTION_2027) });

    expect(checks.get('koblenz-2026')).toMatchObject({
      parityRule: 'changed',
      tableLink: 'changed',
    });
    expect(overallVerification(checks.get('koblenz-2027') as never)).toBe('verified');
  });

  it('fails closed for a year stated twice with different rules, and no other', async () => {
    const contradiction = section({
      year: 2026,
      even: 'Grauen',
      odd: 'Braune',
      tableUrl: SOURCE_2026.tableUrl,
    });
    const checks = await verify({ pageHtml: page(SECTION_2026, contradiction, SECTION_2027) });

    expect(overallVerification(checks.get('koblenz-2026') as never)).toBe('changed');
    expect(overallVerification(checks.get('koblenz-2027') as never)).toBe('verified');
  });

  it('fails closed for a year named without a complete rule', async () => {
    const halfStated =
      '<p>Grundsätzlich gilt für 2026:<br/><strong>in geraden Kalenderwochen: </strong>Abfuhr Braune Tonne</p>';
    const checks = await verify({ pageHtml: page(halfStated, SECTION_2027) });

    expect(checks.get('koblenz-2026')?.parityRule).toBe('changed');
    expect(overallVerification(checks.get('koblenz-2027') as never)).toBe('verified');
  });

  it('reports unverified, never changed, when the page cannot be read', async () => {
    const checks = await verify({ pageHtml: null });

    // Being unable to reach a document is evidence of nothing about its content.
    expect(checks.get('koblenz-2026')).toMatchObject({
      parityRule: 'unverified',
      tableLink: 'unverified',
    });
  });

  it('reports unverified for a table that cannot be read, and verified for the one that can', async () => {
    const checks = await verify({
      tables: { [SOURCE_2026.tableUrl]: TABLE_2026, [SOURCE_2027.tableUrl]: null },
    });

    expect(checks.get('koblenz-2026')?.table).toBe('verified');
    expect(checks.get('koblenz-2027')?.table).toBe('unverified');
  });

  it('refuses a table served as the wrong representation', async () => {
    const checks = await verify({
      tableTypes: { [SOURCE_2026.tableUrl]: 'text/html' },
    });

    // A digest proves bytes match, never that they are the document they were taken from.
    expect(checks.get('koblenz-2026')?.table).toBe('unverified');
  });

  it('accepts the PNG representation the 2027 table is published at', async () => {
    const checks = await verify({
      tableTypes: { [SOURCE_2027.tableUrl]: 'image/png' },
    });

    expect(checks.get('koblenz-2027')?.table).toBe('verified');
  });

  it('follows the operator’s same-document redirect', async () => {
    const fingerprinted = `${SOURCE_2027.tableUrl}?cid=3ug3.jdgjd`;
    const checks = await verify({ redirects: { [SOURCE_2027.tableUrl]: fingerprinted } });

    expect(checks.get('koblenz-2027')?.table).toBe('verified');
  });

  it('refuses a redirect to another host', async () => {
    const checks = await verify({
      redirects: { [SOURCE_2027.tableUrl]: 'https://example.invalid/table.jpg' },
    });

    expect(checks.get('koblenz-2027')?.table).toBe('unverified');
  });

  it('refuses a redirect that downgrades to HTTP', async () => {
    const checks = await verify({
      redirects: {
        [SOURCE_2027.tableUrl]: SOURCE_2027.tableUrl.replace('https://', 'http://'),
      },
    });

    expect(checks.get('koblenz-2027')?.table).toBe('unverified');
  });

  it('refuses a redirect to a different document on the same host', async () => {
    const checks = await verify({
      redirects: {
        [SOURCE_2027.tableUrl]:
          'https://servicebetrieb.koblenz.de/bilder/abfallratgeber/2099-feiertagsverlegungen.png',
      },
    });

    expect(checks.get('koblenz-2027')?.table).toBe('unverified');
  });

  it('refuses a redirect loop rather than following it', async () => {
    const once = `${SOURCE_2027.tableUrl}?cid=a`;
    const checks = await verify({
      redirects: { [SOURCE_2027.tableUrl]: once, [once]: SOURCE_2027.tableUrl },
    });

    expect(checks.get('koblenz-2027')?.table).toBe('unverified');
  });

  it('fetches the shared page once however many editions are checked', async () => {
    const fetchImpl = host();

    await verifyHouseholdRuleSource({ fetch: fetchImpl, editionSources: SOURCES });

    const pageRequests = fetchImpl.mock.calls.filter(
      ([input]) => !String(input).includes('feiertagsverlegungen'),
    );

    expect(pageRequests).toHaveLength(1);
  });

  /**
   * Where a year's evidence is read from, when the page nests one section inside another.
   *
   * The independent closure review of revision 4 demonstrated the failure these cover. The section
   * selection asked which elements *contained* a year's claim and then discarded every one that had a
   * containing descendant, on the assumption that a matching ancestor is only wrapping its child's
   * claim. An ancestor can state a claim of its own as well, and when it did, its claim — the opposite
   * parity rule and a different holiday table — was dropped in full. The page said two contradictory
   * things about 2026 in ordinary visible markup, the check reported the transcription as current, and
   * the installed client sent `Morgen: Biotonne` for a date the operator was no longer attesting.
   *
   * Evidence is therefore attributed to the element whose own words state it. Each of these says the
   * same thing from a different direction: an applicable visible claim is never silently discarded
   * because of where in the tree it happens to sit.
   */
  describe('a year claimed in a containing section as well as a nested one', () => {
    /** The operator's own 2026 section, with a contradicting claim stated directly in its container. */
    const nestedIn = (container: (part: string) => string, claim: string) =>
      page(container(`${claim}${SECTION_2026}`), SECTION_2027);

    /** An independent claim: the opposite parity rule, and a second table for the same year. */
    const OPPOSITE = `Grundsätzlich gilt für 2026:<br/><strong>in geraden Kalenderwochen: </strong>Abfuhr Grauen Tonne<br/><strong>in ungeraden Kalenderwochen:</strong> Abfuhr der Braune Tonne<br/><a href="https://servicebetrieb.koblenz.de/downloads/feiertagsverlegungen-2026-neu.jpg">neue Tabelle</a>`;

    /** The same rule the operator publishes, restated: a repetition, and not a disagreement. */
    const RESTATED = `Grundsätzlich gilt für 2026:<br/><strong>in geraden Kalenderwochen: </strong>Abfuhr Braune Tonne<br/><strong>in ungeraden Kalenderwochen:</strong> Abfuhr der Grauen Tonne<br/><a href="${SOURCE_2026.tableUrl}?cid=zzz.yyy">Feiertagsverlegungen 2026</a>`;

    it.each([
      ['its direct parent', (part: string) => `<section>${part}</section>`],
      [
        'an ancestor several neutral wrappers up',
        (part: string) => `<article><div><section>${part}</section></div></article>`,
      ],
      ['a list item holding the section', (part: string) => `<li>${part}</li>`],
      [
        'a table cell holding the section',
        (part: string) => `<table><tr><td>${part}</td></tr></table>`,
      ],
    ])('fails the year closed when a contradiction is stated in %s', async (_label, container) => {
      const checks = await verify({ pageHtml: nestedIn(container, OPPOSITE) });

      expect(checks.get('koblenz-2026')).toMatchObject({
        parityRule: 'changed',
        tableLink: 'changed',
      });
      // And the year published beside it is not dragged down with it.
      expect(overallVerification(checks.get('koblenz-2027') as never)).toBe('verified');
    });

    it('fails the year closed wherever in the container the contradiction is stated', async () => {
      const before = `<section>${OPPOSITE}${SECTION_2026}</section>`;
      const after = `<section>${SECTION_2026}${OPPOSITE}</section>`;
      const both = `<section>${OPPOSITE}${SECTION_2026}${OPPOSITE}</section>`;

      for (const container of [before, after, both]) {
        expect(await verdicts({ pageHtml: page(container, SECTION_2027) })).toEqual({
          'koblenz-2026': 'changed',
          'koblenz-2027': 'verified',
        });
      }
    });

    it('still verifies when the container restates the very same rule and document', async () => {
      expect(
        await verdicts({ pageHtml: nestedIn((part) => `<section>${part}</section>`, RESTATED) }),
      ).toEqual({
        'koblenz-2026': 'verified',
        'koblenz-2027': 'verified',
      });
    });

    /**
     * A container that names the year and asserts nothing further.
     *
     * "Grundsätzlich gilt für 2026:" above the paragraph stating the rule is a lead-in, not a second
     * claim: it contradicts nothing, and withdrawing a publication over it would fail in the opposite
     * direction for no evidence at all.
     */
    it('still verifies when the container only names the year above the section', async () => {
      expect(
        await verdicts({
          pageHtml: nestedIn(
            (part) => `<section>${part}</section>`,
            'Grundsätzlich gilt für 2026:<br/>',
          ),
        }),
      ).toEqual({ 'koblenz-2026': 'verified', 'koblenz-2027': 'verified' });
    });

    it('fails the year closed when the container names it and offers a different table', async () => {
      const checks = await verify({
        pageHtml: nestedIn(
          (part) => `<section>${part}</section>`,
          '<a href="https://servicebetrieb.koblenz.de/downloads/feiertagsverlegungen-2026-neu.jpg">gilt für 2026</a>',
        ),
      });

      expect(checks.get('koblenz-2026')?.tableLink).toBe('changed');
      expect(overallVerification(checks.get('koblenz-2027') as never)).toBe('verified');
    });

    it('fails the year closed when the container names it and states half a rule', async () => {
      const checks = await verify({
        pageHtml: nestedIn(
          (part) => `<section>${part}</section>`,
          'gilt für 2026: <strong>in geraden Kalenderwochen: </strong>Abfuhr Grauen Tonne<br/>',
        ),
      });

      expect(checks.get('koblenz-2026')?.parityRule).toBe('changed');
      expect(overallVerification(checks.get('koblenz-2027') as never)).toBe('verified');
    });

    /** A contradiction the operator has taken down is not a contradiction. */
    it('ignores a contradiction the container hides', async () => {
      expect(
        await verdicts({
          pageHtml: nestedIn(
            (part) => `<section><div hidden>${OPPOSITE}</div>${part}</section>`,
            '',
          ),
        }),
      ).toEqual({ 'koblenz-2026': 'verified', 'koblenz-2027': 'verified' });
    });

    /** And a hidden claim cannot supply what the visible page fails to state, either. */
    it('does not complete a half-stated visible rule from a hidden container claim', async () => {
      const halfStated =
        '<p>Grundsätzlich gilt für 2026:<br/><strong>in geraden Kalenderwochen: </strong>Abfuhr Braune Tonne</p>';
      const checks = await verify({
        pageHtml: page(
          `<section><div hidden>${RESTATED}</div>${halfStated}</section>`,
          SECTION_2027,
        ),
      });

      expect(checks.get('koblenz-2026')?.parityRule).toBe('changed');
    });

    it('leaves a neighbouring year’s section out of a container’s own claim', async () => {
      // Both years nested in one container that claims nothing: each is read from its own section.
      expect(
        await verdicts({ pageHtml: page(`<section>${SECTION_2026}${SECTION_2027}</section>`) }),
      ).toEqual({ 'koblenz-2026': 'verified', 'koblenz-2027': 'verified' });
    });

    /**
     * The invariant behind all of the above: layout markup carries no evidence.
     *
     * Wrapping, unwrapping and reordering neutral containers is something a content management system
     * does on its own, and it must never change what the page is found to say.
     */
    it('answers the same however the sections are wrapped and ordered', async () => {
      const expected = { 'koblenz-2026': 'verified', 'koblenz-2027': 'verified' };
      const wrap = (part: string) => `<article><div><section>${part}</section></div></article>`;

      expect(await verdicts({ pageHtml: page(SECTION_2026, SECTION_2027) })).toEqual(expected);
      expect(await verdicts({ pageHtml: page(wrap(SECTION_2026), wrap(SECTION_2027)) })).toEqual(
        expected,
      );
      expect(await verdicts({ pageHtml: page(wrap(SECTION_2027), wrap(SECTION_2026)) })).toEqual(
        expected,
      );
      expect(
        await verdicts({
          pageHtml: page(`<div>${wrap(SECTION_2027)}<div>${SECTION_2026}</div></div>`),
        }),
      ).toEqual(expected);
    });

    /**
     * Adding a contradiction can only ever withdraw a year, never grant it.
     *
     * Stated as a property rather than as another example, because it is the one direction the check
     * must not be able to fail in: more disagreement must not produce more confidence.
     */
    it('never turns an unstated or withdrawn year into a verified one', async () => {
      const absent = await verdicts({ pageHtml: page(SECTION_2027) });
      const contradicted = await verdicts({
        pageHtml: page(`<section>${OPPOSITE}</section>`, SECTION_2027),
      });

      expect(absent['koblenz-2026']).toBe('changed');
      expect(contradicted['koblenz-2026']).toBe('changed');
    });

    /** Unrelated prose and another municipality's publication are not this year's evidence. */
    it('reads nothing from unrelated text in the same container', async () => {
      const noise =
        '<p>Hinweis: Die Sperrmüllabfuhr gilt für 2026 nicht als Regeltermin.</p><p>Für Mayen gilt für 2026 eine andere Regelung.</p>';

      expect(
        await verdicts({
          pageHtml: page(`<section>${noise}${SECTION_2026}</section>`, SECTION_2027),
        }),
      ).toEqual({ 'koblenz-2026': 'verified', 'koblenz-2027': 'verified' });
    });

    /**
     * The same notes, no longer scoped to another waste stream.
     *
     * Read by words rather than understood, "gilt für 2026 nicht mehr" cannot be told apart from a
     * withdrawal of the year's rule. The year is withheld — the documented price of failing safe — and
     * only that year.
     */
    it('withholds the year that prose negates without naming another waste stream', async () => {
      for (const noise of [
        '<p>Hinweis: Diese Regelung gilt für 2026 nicht mehr.</p>',
        '<p>Hinweis: Für 2026 wird die Abfuhr neu geregelt.</p>',
      ]) {
        expect(
          await verdicts({
            pageHtml: page(`<section>${noise}${SECTION_2026}</section>`, SECTION_2027),
          }),
        ).toEqual({ 'koblenz-2026': 'changed', 'koblenz-2027': 'verified' });
      }
    });

    /** A year the operator has not published yet behaves exactly the same way. */
    it('applies the same rules to a future year’s publication', async () => {
      const section2029 = section({
        year: 2029,
        even: 'Grauen',
        odd: 'Braune',
        tableUrl: 'https://servicebetrieb.koblenz.de/downloads/feiertagsverlegungen-2029.jpg',
      });
      const contradiction = `Grundsätzlich gilt für 2029:<br/><strong>in geraden Kalenderwochen: </strong>Abfuhr Braune Tonne<br/><strong>in ungeraden Kalenderwochen:</strong> Abfuhr der Grauen Tonne<br/>`;
      // A 2029 edition approved in the operator's 2027 words, as a future review would record it.
      const source2029: KoblenzEditionSource = {
        ...SOURCE_2027,
        editionId: 'koblenz-2029' as KoblenzEditionSource['editionId'],
        tableUrl: 'https://servicebetrieb.koblenz.de/downloads/feiertagsverlegungen-2029.jpg',
        parityClaim: { year: 2029, even: 'grauen', odd: 'braune' },
        publication: {
          ...SOURCE_2027.publication,
          opener: 'Grundsätzlich gilt für 2029:',
          tableLabel: 'Feiertagsverlegungen 2029',
        },
      };
      const sources = [SOURCE_2026, SOURCE_2027, source2029];
      const read = (html: string) => readPublications(html, sources);
      const clean = (reading: ReturnType<typeof read>, editionId: string) => {
        const edition = reading.get(editionId as KoblenzEditionSource['editionId']);

        return edition !== undefined && edition.missing.length + edition.unaccounted.length === 0;
      };

      const published = read(page(SECTION_2026, SECTION_2027, `<section>${section2029}</section>`));
      const contradicted = read(
        page(SECTION_2026, SECTION_2027, `<section>${contradiction}${section2029}</section>`),
      );

      expect(
        ['koblenz-2026', 'koblenz-2027', 'koblenz-2029'].map((id) => clean(published, id)),
      ).toEqual([true, true, true]);
      expect(
        ['koblenz-2026', 'koblenz-2027', 'koblenz-2029'].map((id) => clean(contradicted, id)),
      ).toEqual([true, true, false]);
    });
  });
});

describe('the approved publication', () => {
  /**
   * The pinned digest is the approved text, canonicalised — recomputable by anyone from this source file.
   *
   * Recorded in revision 8 and awaiting independent review. A change to the approved text that is not
   * accompanied by a reviewed change to its digest fails here, and withholds the edition at runtime.
   */
  it.each(KOBLENZ_EDITION_SOURCES.map((source) => [source.editionId, source] as const))(
    'pins %s to the digest of its approved publication',
    (_id, source) => {
      expect(approvedPublicationDigest(source)).toBe(source.publicationDigest);
    },
  );

  it('states the rule the pinned parity claim records', () => {
    for (const source of KOBLENZ_EDITION_SOURCES) {
      const article = (bin: string) => (bin === 'grauen' ? '(?:der )?' : '');
      const { even, odd } = source.parityClaim;

      expect(source.publication.evenWeeks.toLowerCase()).toMatch(
        new RegExp(`^in geraden kalenderwochen: abfuhr ${article(even)}${even} tonne$`, 'u'),
      );
      expect(source.publication.oddWeeks.toLowerCase()).toMatch(
        new RegExp(`^in ungeraden kalenderwochen: abfuhr ${article(odd)}${odd} tonne$`, 'u'),
      );
      expect(source.publication.opener).toBe(`Grundsätzlich gilt für ${source.parityClaim.year}:`);
    }
  });
});

describe('the canonical parity claim', () => {
  it('is the three facts a year’s section states, and nothing about the page', () => {
    expect(canonicalParityClaim({ year: 2026, even: 'braune', odd: 'grauen' })).toBe(
      'gilt-fuer:2026|geraden:braune|ungeraden:grauen',
    );
  });

  /**
   * The pinned 2026 digest is the one AR-007 recorded.
   *
   * Scoping the extraction to one year reproduces exactly the three facts that were fingerprinted when
   * only 2026 was published, so this fix restores the original provenance rather than re-baselining it.
   */
  it('still matches the digest pinned before the second year was published', () => {
    const digest = createHash('sha256')
      .update(canonicalParityClaim(sourceOf('koblenz-2026').parityClaim), 'utf8')
      .digest('hex');

    expect(digest).toBe(sourceOf('koblenz-2026').parityClaimDigest);
    expect(digest).toBe('9b87516b0eec76388b4d9db89c7a89c04b3f628aea8607a630627d3418cce754');
  });

  it('pins the 2027 claim to its own inverted facts', () => {
    const digest = createHash('sha256')
      .update(canonicalParityClaim(sourceOf('koblenz-2027').parityClaim), 'utf8')
      .digest('hex');

    expect(digest).toBe(sourceOf('koblenz-2027').parityClaimDigest);
  });
});

describe('reading the real page shape', () => {
  it('finds one complete claim per published year', () => {
    const html = `<p class="paragraph callout secondary">Grundsätzlich gilt für 2026:<br/><strong>in geraden Kalenderwochen: </strong>Abfuhr Braune Tonne<br/><strong>in ungeraden Kalenderwochen:</strong> Abfuhr der Grauen Tonne<br/><a href="https://servicebetrieb.koblenz.de/downloads/abfallratgeber-zusatzinformationen/feiertagsverlegungen-2026.jpg?cid=3mpm.ivdzs">Feiertagsverlegungen 2026</a></p>
      <h2 id="2027-8a128f88">2027</h2>
      <p class="paragraph callout success">Grundsätzlich gilt für 2027:<br/><strong>in geraden Kalenderwochen: </strong>Abfuhr Grauen Tonne<br/><strong>in ungeraden Kalenderwochen:</strong> Abfuhr Braune Tonne<br/><a href="https://servicebetrieb.koblenz.de/bilder/abfallratgeber/2027-feiertagsverlegungen.png?cid=3t36.jctj0">Feiertagsverlegungen 2027</a></p>`;
    const reading = readPublications(html, KOBLENZ_EDITION_SOURCES);

    expect(reading.get('koblenz-2026')).toMatchObject({
      missing: [],
      unaccounted: [],
      parityClaim: { year: 2026, even: 'braune', odd: 'grauen' },
    });
    expect(reading.get('koblenz-2027')).toMatchObject({
      missing: [],
      unaccounted: [],
      parityClaim: { year: 2027, even: 'grauen', odd: 'braune' },
    });
  });
});

describe('the rules as served', () => {
  it('carries one verification per edition and the moment the checks ran', async () => {
    const clock = { now: () => new Date('2026-12-17T10:00:00.000Z') };
    const rules = await getKoblenzHouseholdRules({
      fetch: vi.fn(async () => new Response('nope', { status: 500 })),
      clock,
    });

    expect(rules.checkedAt).toBe('2026-12-17T10:00:00.000Z');
    expect(rules.editions.map((edition) => edition.editionId)).toEqual([
      'koblenz-2026',
      'koblenz-2027',
    ]);
    // Unreachable everywhere: every edition says so, and none claims a change.
    expect(rules.editions.every((edition) => edition.verification === 'unverified')).toBe(true);
  });

  it('is a valid rule set', async () => {
    const rules = await getKoblenzHouseholdRules({
      fetch: vi.fn(async () => new Response('nope', { status: 500 })),
      clock: { now: () => new Date('2026-12-17T10:00:00.000Z') },
    });

    expect(HouseholdCollectionRulesSchema.safeParse(rules).success).toBe(true);
  });
});
