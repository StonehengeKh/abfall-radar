import { HouseholdRulesSchema as CurrentClientSchema } from '@abfall-radar/api-client';
import {
  KOBLENZ_EDITION_SOURCES,
  KOBLENZ_SCHEDULE_PAGE_URL,
} from '@abfall-radar/data-providers/node';
import { describe, expect, it, vi } from 'vitest';
import { HouseholdRulesSchema as FrozenClientSchema } from '../../contract/baseline/ar-009-household-rules';
import { buildTestApp } from '../../test/build-test-app';

/**
 * What the route serves when the *source page itself* disagrees with the transcription.
 *
 * Every other household-rules suite here starts from a rule set and checks how it is serialized. This
 * one starts from HTML, drives the genuine provider through the real route, and asserts the
 * verification a client is actually told. It exists because the independent closure review of revision 4
 * reproduced a false `verified` exactly here: the page stated two contradictory parity rules for one
 * year, the provider's section selection discarded the one made in the containing element, and the
 * route reported the edition as current — which the installed client then turned into a reminder.
 *
 * The independent closure review of revision 5 then reproduced two more faults here, which is why the
 * cases below go past that one: a contradictory rule whose own introductory statement sat in a separate
 * paragraph was dropped and the year served as current again, and an unrelated sentence naming the
 * neighbouring year withdrew that year's perfectly valid publication.
 *
 * The reviewer's own reproduction pinned the real published table bytes. A digest preimage cannot be
 * committed, so `table` is `changed` for both editions here and the assertions are on `parityRule` and
 * `tableLink`, which are the two checks this page's evidence decides. That is sufficient: `verification`
 * is the worst of the three, so a year whose parity evidence is withheld can never reach a client as
 * verified, and the reminder gate for a non-verified edition is asserted in the extension's own suite.
 */
describe('the source evidence a household-rules route serves', () => {
  const [SOURCE_2026, SOURCE_2027] = KOBLENZ_EDITION_SOURCES as readonly [
    (typeof KOBLENZ_EDITION_SOURCES)[number],
    (typeof KOBLENZ_EDITION_SOURCES)[number],
  ];

  /**
   * One year's section, in the shape and the words the operator publishes it — "Abfuhr der Grauen Tonne"
   * but "Abfuhr Braune Tonne", as the page has it, because a year verifies only on its approved text.
   */
  const section = (year: number, even: string, odd: string, tableUrl: string) =>
    `<p class="paragraph callout">Grundsätzlich gilt für ${year}:<br/><strong>in geraden Kalenderwochen: </strong>Abfuhr ${even} Tonne<br/><strong>in ungeraden Kalenderwochen:</strong> Abfuhr ${odd === 'Grauen' ? 'der ' : ''}${odd} Tonne<br/><a href="${tableUrl}?cid=abc.def">Feiertagsverlegungen ${year}</a></p>`;

  const SECTION_2026 = section(2026, 'Braune', 'Grauen', SOURCE_2026.tableUrl);
  const SECTION_2027 = section(2027, 'Grauen', 'Braune', SOURCE_2027.tableUrl);

  /**
   * The same year claimed again with the opposite rule and a second table, stated **directly** in the
   * container's own text rather than in a paragraph beside the operator's.
   *
   * The distinction is the whole finding: a contradiction in a sibling was always caught, and this one
   * — valid, visible, ordinary markup — was not.
   */
  const CONTRADICTION = `Grundsätzlich gilt für 2026:<br/><strong>in geraden Kalenderwochen: </strong>Abfuhr Grauen Tonne<br/><strong>in ungeraden Kalenderwochen:</strong> Abfuhr der Braune Tonne<br/><a href="https://servicebetrieb.koblenz.de/downloads/feiertagsverlegungen-2026-neu.jpg">Feiertagsverlegungen 2026 (neu)</a>`;

  const page = (body: string) => `<html><body><main>${body}</main></body></html>`;

  const host = (pageHtml: string) =>
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input).split('?')[0] as string;

      if (url === KOBLENZ_SCHEDULE_PAGE_URL) {
        return new Response(pageHtml, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=UTF-8' },
        });
      }

      return new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      });
    });

  const responseFor = async (pageHtml: string, instant = '2026-12-25T18:00:00Z') => {
    const app = await buildTestApp({
      providerRuntime: { fetch: host(pageHtml), clock: { now: () => new Date(instant) } },
    });
    try {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/providers/koblenz-servicebetrieb/household-rules',
      });
      expect(response.statusCode).toBe(200);
      return response.json().data as unknown;
    } finally {
      await app.close();
    }
  };

  const editionsFor = async (pageHtml: string) =>
    CurrentClientSchema.parse(await responseFor(pageHtml));

  const checksById = async (pageHtml: string) =>
    Object.fromEntries(
      (await editionsFor(pageHtml)).editions.map((edition) => [
        edition.editionId,
        { parityRule: edition.checks.parityRule, tableLink: edition.checks.tableLink },
      ]),
    );

  // The fake table bodies make the shared Dec 26 unsafe. The 2026 projection ends on
  // Dec 25 in Berlin. A projection assertion must say which side of that boundary it exercises.
  it.each([
    ['2026-12-25T22:59:59Z', '2026-01-01', 'verified'],
    ['2026-12-25T23:00:00Z', '2027-01-04', 'changed'],
    ['2026-12-26T08:00:00Z', '2027-01-04', 'changed'],
    ['2026-12-31T23:00:00Z', '2027-01-04', 'changed'],
    ['2027-01-03T18:00:00Z', '2027-01-04', 'changed'],
  ])('projects the applicable publication at %s', async (instant, from, parityRule) => {
    const html = page(`${SECTION_2026}${SECTION_2027}<p>Am 04.01.2027 fällt die Abholung aus.</p>`);
    const body = await responseFor(html, instant);
    expect(FrozenClientSchema.parse(body)).toMatchObject({
      coverage: { from },
      checks: { parityRule, tableLink: 'verified' },
    });
    expect(CurrentClientSchema.parse(body).editions).toMatchObject([
      { weekYear: 2026, checks: { parityRule: 'verified', tableLink: 'verified' } },
      { weekYear: 2027, checks: { parityRule: 'changed', tableLink: 'verified' } },
    ]);
  });

  it.each([
    [
      'adjacent withdrawal',
      `${SECTION_2026}<p>Die oben genannten Termine sind hinfällig.</p>`,
      'changed',
      'verified',
    ],
    [
      'retired publication',
      `<section><h3>Archiv – nicht mehr gültig</h3>${SECTION_2026}</section>`,
      'changed',
      'changed',
    ],
    [
      'reopened inline partial',
      SECTION_2026 +
        '<p><b>Grundsätzlich gilt für 2026:</b> in geraden Kalenderwochen: Abfuhr Braune Tonne</p>',
      'changed',
      'verified',
    ],
    [
      'unrelated address',
      SECTION_2026.replace(
        'Abfuhr Braune Tonne<br/>',
        'Abfuhr Braune Tonne<br/>Siehe <a href="/info/2027">Öffnungszeiten des Kundenbüros</a><br>',
      ),
      'verified',
      'changed',
    ],
  ])('isolates the affected year for %s', async (_label, part, parityRule, tableLink) => {
    const html = page(part + SECTION_2027);
    expect(await checksById(html)).toEqual({
      'koblenz-2026': { parityRule, tableLink },
      'koblenz-2027': { parityRule: 'verified', tableLink: 'verified' },
    });
    expect(FrozenClientSchema.parse(await responseFor(html)).checks).toMatchObject({
      parityRule,
      tableLink,
    });
    expect(
      FrozenClientSchema.parse(await responseFor(html, '2027-01-03T18:00:00Z')).checks,
    ).toMatchObject({ parityRule: 'verified', tableLink: 'verified' });
  });

  const table = `<a href="${new URL(SOURCE_2026.tableUrl).pathname}">Feiertagsverlegungen 2026</a>`;
  const replacement = table.replace('.jpg', '-neu.jpg').replace('</a>', ' – neue Fassung</a>');
  it.each([
    [`<p>${table} (ersetzt)</p>`, 'verified', 'changed'],
    [`<ul><li>${table} (ersetzt)<br>${replacement}</li></ul>`, 'verified', 'changed'],
    [`<ul><li>${replacement}<br>${table} (ersetzt)</li></ul>`, 'verified', 'changed'],
    [
      `<div>Archiv: ${table.replaceAll('2026', '2025')}<p>Am 26.12. entfällt die Abfuhr der Braunen Tonne.</p></div>`,
      'changed',
      'verified',
    ],
    ['<p>Am 26.12.2026 werden Altpapier und Biomüll nicht abgeholt.</p>', 'changed', 'verified'],
    ['<p>Am 19.12.2026 werden Altpapier und Restmüll nicht abgeholt.</p>', 'changed', 'verified'],
    [
      '<p>Am 26.12. entfällt die Sammlung von Altpapier und Bioabfällen.</p>',
      'changed',
      'verified',
    ],
    ['<p>Die Sperrmüllabfuhr findet am 28.12. statt.</p>', 'verified', 'verified'],
    [`<section><h3>Archiv</h3><p>${table} (ersetzt)</p></section>`, 'verified', 'verified'],
  ])(
    'keeps the affected checks local in both response shapes (%#)',
    async (notice, parityRule, tableLink) => {
      const html = page(SECTION_2026 + notice + SECTION_2027);
      const body = await responseFor(html);
      const healthy = { parityRule: 'verified', tableLink: 'verified' };
      expect(CurrentClientSchema.parse(body).editions).toMatchObject([
        { weekYear: 2026, checks: { parityRule, tableLink } },
        { weekYear: 2027, checks: healthy },
      ]);
      expect(FrozenClientSchema.parse(body).checks).toMatchObject({ parityRule, tableLink });
      expect(
        FrozenClientSchema.parse(await responseFor(html, '2027-01-03T18:00:00Z')).checks,
      ).toMatchObject(healthy);
    },
  );

  it('reports both years from the page the operator publishes', async () => {
    expect(await checksById(page(`${SECTION_2026}<hr/>${SECTION_2027}`))).toEqual({
      'koblenz-2026': { parityRule: 'verified', tableLink: 'verified' },
      'koblenz-2027': { parityRule: 'verified', tableLink: 'verified' },
    });
  });

  it('withholds a year contradicted by the section containing it, and serves its neighbour', async () => {
    expect(
      await checksById(
        page(`<section>${CONTRADICTION}${SECTION_2026}</section><hr/>${SECTION_2027}`),
      ),
    ).toEqual({
      'koblenz-2026': { parityRule: 'changed', tableLink: 'changed' },
      'koblenz-2027': { parityRule: 'verified', tableLink: 'verified' },
    });
  });

  /**
   * The installed AR-009 client reads only the projection, so a withheld year has to be withheld there
   * too. Nothing about the contradiction can reach it as a parity rule it would calculate dates from.
   */
  it('withholds the contradicted year from the projection the installed client reads', async () => {
    const healthy = FrozenClientSchema.parse(
      await responseFor(page(`${SECTION_2026}<hr/>${SECTION_2027}`)),
    );
    const contradicted = FrozenClientSchema.parse(
      await responseFor(
        page(`<section>${CONTRADICTION}${SECTION_2026}</section><hr/>${SECTION_2027}`),
      ),
    );

    // The projection is served, so this is about what it says rather than about its absence.
    expect(healthy.checks.parityRule).toBe('verified');
    expect(contradicted.checks.parityRule).toBe('changed');
    expect(contradicted.checks.tableLink).toBe('changed');
  });

  /**
   * The contradictory rule and its introductory statement in two ordinary adjacent paragraphs.
   *
   * This is the shape that defeated the ownership reader: neither paragraph on its own is a complete
   * claim about 2026, so neither was selected, and the contradiction vanished.
   */
  const SPLIT_CONTRADICTION = `<p>Grundsätzlich gilt für 2026:</p><p><strong>in geraden Kalenderwochen: </strong>Abfuhr Grauen Tonne<br/><strong>in ungeraden Kalenderwochen:</strong> Abfuhr der Braune Tonne<br/><a href="https://servicebetrieb.koblenz.de/downloads/feiertagsverlegungen-2026-neu.jpg">Feiertagsverlegungen 2026 (neu)</a></p>`;

  it('withholds a year contradicted by a rule published in a paragraph of its own', async () => {
    expect(
      await checksById(
        page(`<section>${SPLIT_CONTRADICTION}${SECTION_2026}</section><hr/>${SECTION_2027}`),
      ),
    ).toEqual({
      'koblenz-2026': { parityRule: 'changed', tableLink: 'changed' },
      'koblenz-2027': { parityRule: 'verified', tableLink: 'verified' },
    });
  });

  it('withholds it from the projection the installed client reads as well', async () => {
    const contradicted = FrozenClientSchema.parse(
      await responseFor(
        page(`<section>${SPLIT_CONTRADICTION}${SECTION_2026}</section><hr/>${SECTION_2027}`),
      ),
    );

    expect(contradicted.checks.parityRule).toBe('changed');
  });

  it('withholds a year whose rule is restated in wording the transcription cannot read', async () => {
    // Present but unreadable evidence about the rule is evidence, and is not quietly passed over. It
    // bears on the rule and names no document, so the rule is what is withheld; the year is either way.
    const unreadable =
      '<p>Grundsätzlich gilt für 2026:</p><p>in geraden Kalenderwochen: Graue Tonne<br/>in ungeraden Kalenderwochen: Braune Tonne</p>';

    expect(
      await checksById(page(`<section>${unreadable}${SECTION_2026}</section><hr/>${SECTION_2027}`)),
    ).toEqual({
      'koblenz-2026': { parityRule: 'changed', tableLink: 'verified' },
      'koblenz-2027': { parityRule: 'verified', tableLink: 'verified' },
    });
  });

  it('serves a year unchanged when a neighbouring year is merely mentioned beside it', async () => {
    // A year named inside a sentence establishes nothing, and withdraws nothing.
    const note = '<p>Hinweis: Für die Sperrmüllsammlung gilt für 2027 eine andere Regelung.</p>';

    expect(await checksById(page(`${SECTION_2026}${note}<hr/>${SECTION_2027}`))).toEqual({
      'koblenz-2026': { parityRule: 'verified', tableLink: 'verified' },
      'koblenz-2027': { parityRule: 'verified', tableLink: 'verified' },
    });
  });

  it('withholds only the publication a note is inserted into, whatever year it names', async () => {
    // v9: until revision 8 this note sat inside the 2026 paragraph and both years were served. Inside an
    // approved publication nothing unapproved is exempt (ADR 0008, revision 9); the year it names is not
    // touched.
    const inside = SECTION_2026.replace(
      '</p>',
      '<br/>Hinweis: Für die Sperrmüllsammlung gilt für 2027 eine andere Regelung.</p>',
    );

    expect(await checksById(page(`${inside}<hr/>${SECTION_2027}`))).toEqual({
      'koblenz-2026': { parityRule: 'changed', tableLink: 'verified' },
      'koblenz-2027': { parityRule: 'verified', tableLink: 'verified' },
    });
  });

  it('serves both years unchanged when unrelated prose names each of them', async () => {
    const chatter =
      '<p>Was für 2026 und 2027 gilt, entnehmen Sie bitte dem Abfallratgeber.</p><p>Der Dreck-weg-Tag 2027 findet im März statt.</p>';

    expect(
      await checksById(page(`${chatter}${SECTION_2026}<hr/>${SECTION_2027}${chatter}`)),
    ).toEqual({
      'koblenz-2026': { parityRule: 'verified', tableLink: 'verified' },
      'koblenz-2027': { parityRule: 'verified', tableLink: 'verified' },
    });
  });

  it('serves both years unchanged beside a list of previous years’ calendars', async () => {
    const archive =
      '<section><h3>Archiv</h3><ul><li><a href="https://servicebetrieb.koblenz.de/downloads/feiertagsverlegungen-2019.jpg">2019</a></li><li><a href="https://servicebetrieb.koblenz.de/downloads/feiertagsverlegungen-2020.jpg">2020</a></li></ul></section>';

    expect(await checksById(page(`${SECTION_2026}<hr/>${SECTION_2027}${archive}`))).toEqual({
      'koblenz-2026': { parityRule: 'verified', tableLink: 'verified' },
      'koblenz-2027': { parityRule: 'verified', tableLink: 'verified' },
    });
  });

  /**
   * The four source-admission defects the independent closure review of revision 6 demonstrated, each
   * served through the real route and each paired with the control that must stay as it is.
   */
  describe('the revision 6 closure findings', () => {
    const REPLACEMENT = `<p><strong>Korrektur:</strong> Die bisherige Tabelle wird ersetzt. <a href="${SOURCE_2026.tableUrl.replace('.jpg', '-new.jpg')}">Feiertagsverlegungen 2026 (aktualisiert)</a></p>`;
    const CORRECTION =
      'in geraden Kalenderwochen: Abfuhr Grauen Tonne<br>in ungeraden Kalenderwochen: Abfuhr Braune Tonne';
    const BOTH_VERIFIED = {
      'koblenz-2026': { parityRule: 'verified', tableLink: 'verified' },
      'koblenz-2027': { parityRule: 'verified', tableLink: 'verified' },
    };

    it.each([
      [
        'a replacement table in the paragraph after the publication',
        `${SECTION_2026}${REPLACEMENT}`,
      ],
      [
        'a correction written with optional break opportunities',
        `${SECTION_2026}<p>Berichtigung: ${CORRECTION.replaceAll('Kalenderwochen', 'Kalender<wbr>wochen')}</p>`,
      ],
      [
        'a correction with formatting inside its negative prefix',
        `${SECTION_2026}<p>Berichtigung: in <strong>un</strong>geraden Kalenderwochen: Abfuhr Braune Tonne</p>`,
      ],
      [
        'a correction cut inside its parity marker across two paragraphs',
        `${SECTION_2026}<p>in geraden</p><p>Kalenderwochen: Abfuhr Grauen Tonne</p>`,
      ],
      [
        'the table link replaced by a tooltip holding its address',
        SECTION_2026.replace(
          /<a [^>]*>(.*?)<\/a>/u,
          `<span title="${SOURCE_2026.tableUrl}">$1</span>`,
        ),
      ],
    ])('withholds 2026 and serves 2027 for %s', async (_label, section2026) => {
      const checks = await checksById(page(`${section2026}<hr/>${SECTION_2027}`));

      expect(checks['koblenz-2026']).not.toEqual(BOTH_VERIFIED['koblenz-2026']);
      expect(checks['koblenz-2027']).toEqual(BOTH_VERIFIED['koblenz-2027']);
    });

    it.each([
      [
        'the pinned table linked again in a paragraph of its own',
        `${SECTION_2026}<p><a href="${SOURCE_2026.tableUrl}?cid=zzz">Feiertagsverlegungen 2026</a></p>`,
      ],
      ['a hidden replacement table', `${SECTION_2026}<div hidden>${REPLACEMENT}</div>`],
      [
        'optional break opportunities in the publication itself',
        SECTION_2026.replaceAll('Kalenderwochen', 'Kalender<wbr>wochen'),
      ],
      // v9: these two notes were inside the 2026 paragraph until revision 8; inside it they now withhold
      // 2026 (below), so the controls for 2027 are the same notes in a paragraph of their own.
      [
        'a note naming 2027 with a colon after the 2026 publication',
        `${SECTION_2026}<p>Hinweis: Für die Sperrmüllsammlung gilt für 2027: Bitte vereinbaren Sie telefonisch einen Termin.</p>`,
      ],
      [
        'a sentence ending on 2027 after the 2026 publication',
        `${SECTION_2026}<p>Der neue Sperrmüllkalender gilt für 2027</p>`,
      ],
    ])('serves both years for %s', async (_label, section2026) => {
      expect(await checksById(page(`${section2026}<hr/>${SECTION_2027}`))).toEqual(BOTH_VERIFIED);
    });

    it.each([
      [
        'a note naming 2027 with a colon inside the 2026 publication',
        SECTION_2026.replace(
          '</p>',
          '<br>Hinweis: Für die Sperrmüllsammlung gilt für 2027: Bitte vereinbaren Sie telefonisch einen Termin.</p>',
        ),
      ],
      [
        'a sentence ending on 2027 inside the 2026 publication',
        SECTION_2026.replace('</p>', '<br>Der neue Sperrmüllkalender gilt für 2027</p>'),
      ],
    ])('withholds 2026 alone for %s', async (_label, section2026) => {
      expect(await checksById(page(`${section2026}<hr/>${SECTION_2027}`))).toEqual({
        'koblenz-2026': { parityRule: 'changed', tableLink: 'verified' },
        'koblenz-2027': BOTH_VERIFIED['koblenz-2027'],
      });
    });

    it('withholds the replaced year from the projection the installed client reads', async () => {
      const replaced = FrozenClientSchema.parse(
        await responseFor(page(`${SECTION_2026}${REPLACEMENT}<hr/>${SECTION_2027}`)),
      );

      expect(replaced.checks.tableLink).toBe('changed');
    });
  });

  /**
   * The four source-admission defects the independent closure review of revision 8 demonstrated, each
   * through the real route, with what the installed AR-009 client is served. The reviewer's
   * transformations of the operator's page are applied to this suite's sanitized fixture: no session
   * identifier, no third-party capture.
   */
  describe('the revision 8 closure findings', () => {
    const LINK = /<a [^>]*>Feiertagsverlegungen 2026<\/a>/u;
    const between = (line: string) =>
      SECTION_2026.replace('Abfuhr Braune Tonne<br/>', `Abfuhr Braune Tonne<br/>${line}`);
    const opened = (...parts: readonly string[]) =>
      `<p class="paragraph callout">${['Grundsätzlich gilt für 2026:', ...parts].join('<br/>')}</p>`;
    const EVEN = '<strong>in geraden Kalenderwochen: </strong>Abfuhr Braune Tonne';
    const ODD = '<strong>in ungeraden Kalenderwochen:</strong> Abfuhr der Grauen Tonne';
    const TABLE = `<a href="${SOURCE_2026.tableUrl}?cid=abc.def">Feiertagsverlegungen 2026</a>`;
    const footer = (body: string, addition: string) =>
      `<html><body><main>${body}</main><footer>${addition}</footer></body></html>`;
    const SERVED = { parityRule: 'verified', tableLink: 'verified' };

    const withheld2026: readonly (readonly [string, string, object])[] = [
      [
        'a cancellation naming a comparison year inside the publication',
        page(
          `${between('Anders als 2025 entfällt die Leerung am 26.12.<br>')}<hr/>${SECTION_2027}`,
        ),
        { parityRule: 'changed', tableLink: 'verified' },
      ],
      [
        'a replacement whose address names another year inside the publication',
        page(
          `${between('Die bisherige Tabelle wird ersetzt: <a href="/downloads/2025/feiertagsverlegungen-neu.pdf">Neue Feiertagsverlegungen</a><br>')}<hr/>${SECTION_2027}`,
        ),
        // A line carrying a link bears on the table; the year is withheld either way.
        { parityRule: 'verified', tableLink: 'changed' },
      ],
      [
        'a dated cancellation at the end of the publication’s paragraph',
        page(
          `${SECTION_2026.replace('</p>', '<br/>Am 26.12.2026 fällt die Abholung aus.</p>')}<hr/>${SECTION_2027}`,
        ),
        { parityRule: 'changed', tableLink: 'verified' },
      ],
      [
        'the only copy of the table kept in a retired archive',
        footer(
          `${SECTION_2026.replace(LINK, '')}<hr/>${SECTION_2027}`,
          `<section><h3>Archiv – nicht mehr gültig</h3><p>${TABLE}</p></section>`,
        ),
        { parityRule: 'verified', tableLink: 'changed' },
      ],
      [
        'two separately opened publications holding one half each',
        page(`${opened(EVEN, TABLE)}${opened(ODD, TABLE)}<hr/>${SECTION_2027}`),
        { parityRule: 'changed', tableLink: 'verified' },
      ],
      [
        'a complete publication followed by a reopened partial one',
        page(`${SECTION_2026}${opened(EVEN, TABLE)}<hr/>${SECTION_2027}`),
        { parityRule: 'changed', tableLink: 'verified' },
      ],
    ];

    it.each(withheld2026)('withholds 2026 and serves 2027 for %s', async (_label, html, checks) => {
      expect(await checksById(html)).toEqual({ 'koblenz-2026': checks, 'koblenz-2027': SERVED });
    });

    it.each(withheld2026)(
      'withholds 2026 from the projection the installed client reads for %s',
      async (_label, html, checks) => {
        const { parityRule, tableLink } = FrozenClientSchema.parse(await responseFor(html)).checks;

        // `verification` is `changed` in this suite whatever the page says (the table bytes cannot be
        // committed), so the projection's own page checks are what is asserted.
        expect({ parityRule, tableLink }).toEqual(checks);
      },
    );

    it.each([
      [
        'a retired 2026 file labelled as archive beside the current publication',
        footer(
          `${SECTION_2026}<hr/>${SECTION_2027}`,
          '<p>Archiv: <a href="/downloads/feiertagsverlegungen-2026-alt.pdf">Feiertagsverlegungen 2026</a> (nicht mehr gültig)</p>',
        ),
      ],
      [
        'the only current copy in an ordinary download list',
        footer(
          `${SECTION_2026.replace(LINK, '')}<hr/>${SECTION_2027}`,
          `<section><h3>Downloads</h3><p>${TABLE}</p></section>`,
        ),
      ],
      [
        'one publication continued over ordinary paragraphs',
        page(
          `<p>Grundsätzlich gilt für 2026:</p><p>${EVEN}</p><p>${ODD}</p><p>${TABLE}</p><hr/>${SECTION_2027}`,
        ),
      ],
      [
        'two complete copies of the publication',
        page(`${SECTION_2026}${SECTION_2026}<hr/>${SECTION_2027}`),
      ],
    ])('serves both years for %s', async (_label, html) => {
      expect(await checksById(html)).toEqual({ 'koblenz-2026': SERVED, 'koblenz-2027': SERVED });
    });

    /**
     * A note naming 2027 between the 2026 halves. Revision 8 charged the approved 2026 odd line to 2027
     * and withdrew 2027. The note is inside the 2026 publication, so 2026 is withheld; 2027 is not.
     */
    it('never withdraws 2027 over a note naming it inside the 2026 publication', async () => {
      for (const [note, bears] of [
        [
          'Der neue Sperrmüllkalender gilt für 2027<br>',
          { parityRule: 'changed', tableLink: 'verified' },
        ],
        [
          '</p><p><a href="/downloads/sperrmuell-2027.pdf">Sperrmüll 2027</a></p><p>',
          { parityRule: 'verified', tableLink: 'changed' },
        ],
      ] as const) {
        expect(await checksById(page(`${between(note)}<hr/>${SECTION_2027}`))).toEqual({
          'koblenz-2026': bears,
          'koblenz-2027': SERVED,
        });
      }
    });
  });

  it('serves the whole page unchanged when the contradiction is one the operator has hidden', async () => {
    expect(
      await checksById(
        page(
          `<section><div hidden>${CONTRADICTION}</div>${SECTION_2026}</section><hr/>${SECTION_2027}`,
        ),
      ),
    ).toEqual({
      'koblenz-2026': { parityRule: 'verified', tableLink: 'verified' },
      'koblenz-2027': { parityRule: 'verified', tableLink: 'verified' },
    });
  });
});
