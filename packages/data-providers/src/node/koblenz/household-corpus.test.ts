import { describe, expect, it } from 'vitest';
import { KOBLENZ_EDITION_SOURCES } from './household-rules';
import { checksForEdition, readPublications } from './household-verification';

/**
 * The semantic regression corpus: the operator's own publication structure, transformed.
 *
 * Every case starts from the schedule page as the operator publishes it — section dividers, the intro
 * paragraph with its own mention of the year, the download widget whose items live in a configuration
 * attribute, the callout paragraph with the exact markup of the real page — and applies one controlled
 * change. Each change either preserves what the page says, withdraws a year, or must leave a year it does
 * not concern untouched. The expected result is written next to the change from the verification contract in
 * ADR 0008, not taken from a run of the code. Where revision 8's contract decides a case differently from
 * revision 7's grammar, the case says so and why.
 *
 * The verdict is the page's half of the source check: `parityRule` and `tableLink` against the real
 * pinned 2026 and 2027 transcriptions. The table bytes are the third check and cannot be committed, so
 * they are not part of a page verdict; the API's source suite and the closure evidence cover them.
 *
 * Every counterexample the independent closure reviews demonstrated, revisions 3 to 6, is here on the
 * operator's real structure, marked with the revision that found it.
 */

const [SOURCE_2026, SOURCE_2027] = KOBLENZ_EDITION_SOURCES as readonly [
  (typeof KOBLENZ_EDITION_SOURCES)[number],
  (typeof KOBLENZ_EDITION_SOURCES)[number],
];

const TABLE_2026 = SOURCE_2026.tableUrl;
const TABLE_2027 = SOURCE_2027.tableUrl;
const REPLACEMENT_2026 = TABLE_2026.replace('.jpg', '-new.jpg');

/** The operator's anchor, attribute for attribute. */
const anchor = (url: string, year: number, cid = '3mpm.ivdzs') =>
  `<a rel="" data-file-type="image/jpeg" href="${url}?cid=${cid}" title="Springe zu Bild-Datei „Feiertagsverlegungen ${year}“ (öffnet sich in einem neuen Browserfenster)" class="hyperlink internal-link" target="_blank"><br/>Feiertagsverlegungen ${year} </a>`;

const EVEN_2026 = '<strong>in geraden Kalenderwochen: </strong>Abfuhr Braune Tonne';
const ODD_2026 = '<strong>in ungeraden Kalenderwochen:</strong> Abfuhr der Grauen Tonne';
const LINK_2026 = anchor(TABLE_2026, 2026);
const LEAD =
  'Den genauen Abfuhrtag Ihrer <strong>Grauen Tonne (Restabfalltonne)</strong> oder Ihrer <strong>Braunen Tonne (Biotonne)</strong> können Sie telefonisch erfragen unter 129-4545.';
const NOTE = '(gelten nur für die Graue Tonne und die Braune Tonne)';

/** The 2026 callout exactly as published. Every 2026 transformation is applied to this string. */
const CALLOUT_2026 = `<p class="paragraph callout secondary">${LEAD}<br/><br/>Grundsätzlich gilt für 2026:<br/><br/>${EVEN_2026}<br/>${ODD_2026}<br/>${LINK_2026}${NOTE}<br/></p>`;

const CALLOUT_2027 = `<p class="paragraph callout success">${LEAD}<br/><br/>Grundsätzlich gilt für 2027:<br/><br/><strong>in geraden Kalenderwochen: </strong>Abfuhr Grauen Tonne<br/><strong>in ungeraden Kalenderwochen:</strong> Abfuhr Braune Tonne<br/>${anchor(TABLE_2027, 2027, '3t36.jctj0')}${NOTE} </p>`;

/**
 * Everything above a callout in one annual section: divider, intro paragraph and download widget.
 *
 * The 2027 intro says "Feiertage 202" — the operator's own text, which is what was approved. A fixture
 * that silently corrected it would be a different page.
 */
const sectionHead = (year: number) =>
  `<div class="xhtmlcomponent component-sectionDivider component-sectionDivider-main"><div class="section-divider"><div class="section-divider__headline id-section-divider-headline"><h2 class="h1" id="${year}-8cd44af5">${year}</h2></div></div></div><p class="paragraph callout secondary">Bitte klicken Sie einfach Ihren Stadtteil an, um zu den Sammelterminen für<br/><strong>Altpapier - Grünschnitt - Gelbe Säcke - Weihnachtsbäume und Schadtoffe/Elektrokleinteile<br/></strong>zum Ausdrucken zu gelangen.<br/>Bitte beachten Sie, dass die Feiertage ${year === 2027 ? '202' : year} bei den unten gelisteten Wertstoff- und Schadstoffsammlungsterminen bereits berücksichtigt wurden.<br/></p><div class="xhtmlcomponent component-downloadsFilterable"><filterable-downloads download-mode="button" :initial-download-items="[{&quot;fileName&quot;:&quot;Altstadt_ ${year}.pdf&quot;,&quot;downloadHref&quot;:&quot;https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine/entsorgungstermine-${year}/altstadt-${year}.pdf?cid=3kge&quot;}]"><template v-slot:headline=""><h2 class="h2">Downloads<br/></h2></template></filterable-downloads><script>System.import("media-downloads-filterable")</script></div><p class="paragraph"><br/></p>`;

/** The page around the sections: header, breadcrumb navigation, sidebar and footer. */
const page = (...sections: readonly string[]) =>
  `<!DOCTYPE html><html lang="de"><head><title>Entsorgungstermine</title></head><body><div class="page"><header><div>Suche</div></header><nav><ol><li><a href="/abfallwirtschaft/">Abfallwirtschaft</a></li><li><a href="/abfallwirtschaft/entsorgungstermine/">Entsorgungstermine</a></li></ol></nav><div class="main"><h1>Entsorgungstermine zum Ausdrucken</h1>${sections.join('')}</div><aside><h2>Andere Darstellung unserer Termine</h2><ul><li><a href="/abfallwirtschaft/entsorgungstermine_digital/">Entsorgungstermine digital</a></li></ul></aside><footer><p>© Stadt Koblenz</p><ul><li><a href="/impressum/">Impressum</a></li></ul></footer></div></body></html>`;

/** The page as published, with one or both callouts replaced. */
const published = ({
  callout2026 = CALLOUT_2026,
  callout2027 = CALLOUT_2027,
}: {
  readonly callout2026?: string;
  readonly callout2027?: string;
} = {}) => page(sectionHead(2026) + callout2026, sectionHead(2027) + callout2027);

/** The 2026 callout with something added just inside its end, on a line of its own. */
const appendedInside = (addition: string) =>
  published({ callout2026: CALLOUT_2026.replace(/<br\/><\/p>$/u, `<br/>${addition}</p>`) });

/** The 2026 callout followed by more content before the 2027 section begins. */
const after2026 = (addition: string) => published({ callout2026: CALLOUT_2026 + addition });

/** The 2026 callout with a substring replaced, for transformations of the publication itself. */
const with2026 = (from: string, to: string) => {
  if (!CALLOUT_2026.includes(from)) {
    throw new Error(`the 2026 callout does not contain ${from}`);
  }

  return published({ callout2026: CALLOUT_2026.replaceAll(from, to) });
};

type Verdict = 'verified' | 'withheld';

/** What the page lets each pinned edition claim: verified only when its rule and its table both are. */
const verdicts = (html: string): Readonly<Record<'2026' | '2027', Verdict>> => {
  const reading = readPublications(html, KOBLENZ_EDITION_SOURCES);
  const verdictOf = (source: typeof SOURCE_2026): Verdict => {
    const page = reading.get(source.editionId) ?? null;
    const { parityRule, tableLink } = checksForEdition({ source, tableBody: null, page });

    return parityRule === 'verified' && tableLink === 'verified' ? 'verified' : 'withheld';
  };

  return { 2026: verdictOf(SOURCE_2026), 2027: verdictOf(SOURCE_2027) };
};

const BOTH = { 2026: 'verified', 2027: 'verified' } as const;
const ONLY_2027 = { 2026: 'withheld', 2027: 'verified' } as const;
const ONLY_2026 = { 2026: 'verified', 2027: 'withheld' } as const;
const NEITHER = { 2026: 'withheld', 2027: 'withheld' } as const;

const CORRECTION =
  'in geraden Kalenderwochen: Abfuhr Grauen Tonne<br>in ungeraden Kalenderwochen: Abfuhr Braune Tonne';
const REPLACEMENT_LINK = `<a href="${REPLACEMENT_2026}">Feiertagsverlegungen 2026 (aktualisiert)</a>`;

type Case = readonly [
  name: string,
  html: string,
  expected: Readonly<Record<'2026' | '2027', Verdict>>,
];

const run = (cases: readonly Case[]) => {
  it.each(cases)('%s', (_name, html, expected) => {
    expect(verdicts(html)).toEqual(expected);
  });
};

describe('the semantic regression corpus', () => {
  it('reads the page the operator publishes as two verified editions', () => {
    expect(verdicts(published())).toEqual(BOTH);
  });

  describe('transformations that preserve meaning', () => {
    run([
      [
        'annual sections reordered',
        page(sectionHead(2027) + CALLOUT_2027, sectionHead(2026) + CALLOUT_2026),
        BOTH,
      ],
      [
        'each section inside neutral wrappers',
        page(
          `<section><div class="row"><article>${sectionHead(2026)}${CALLOUT_2026}</article></div></section>`,
          `<div><div><div>${sectionHead(2027)}${CALLOUT_2027}</div></div></div>`,
        ),
        BOTH,
      ],
      [
        'the callout split into a paragraph per line',
        published({
          callout2026: `<p>${LEAD}</p><p>Grundsätzlich gilt für 2026:</p><p>${EVEN_2026}</p><p>${ODD_2026}</p><p>${LINK_2026}${NOTE}</p>`,
        }),
        BOTH,
      ],
      // v8: a comma and a space now stand between approved statements. Punctuation is part of what is
      // compared, so this is not the approved text, and a person decides whether it says the same thing.
      [
        'the statement, the rule and the link joined onto one line',
        published({
          callout2026: `<p>${LEAD}<br/>Grundsätzlich gilt für 2026: ${EVEN_2026}, ${ODD_2026} <a href="${TABLE_2026}">Feiertagsverlegungen 2026</a></p>`,
        }),
        ONLY_2027,
      ],
      // v8: "und" is a word nobody approved, inside the publication. Equivalence is for review to decide.
      [
        'the two halves joined by a conjunction',
        with2026(`${EVEN_2026}<br/>${ODD_2026}`, `${EVEN_2026} und ${ODD_2026}`),
        ONLY_2027,
      ],
      [
        'the rule restated without its link',
        after2026(`<p>Grundsätzlich gilt für 2026:<br/>${EVEN_2026}<br/>${ODD_2026}</p>`),
        BOTH,
      ],
      ['the rule in capitals', with2026(EVEN_2026, EVEN_2026.toUpperCase()), BOTH],
      [
        'the dividers removed, leaving the introductory statements',
        page(CALLOUT_2026, CALLOUT_2027),
        BOTH,
      ],
      // v8: the approved opener is required evidence. Removing it is a change to the publication.
      [
        'the introductory statement removed, leaving the divider',
        with2026('Grundsätzlich gilt für 2026:', ''),
        ONLY_2027,
      ],
      ['bold instead of strong', with2026('strong>', 'b>'), BOTH],
      [
        'emphasis around the introductory statement',
        with2026('Grundsätzlich gilt für 2026:', '<em>Grundsätzlich</em> gilt <i>für 2026</i>:'),
        BOTH,
      ],
      [
        'nested inline formatting',
        with2026(
          'Abfuhr Braune Tonne',
          '<span class="x"><em>Abfuhr <b>Braune</b></em> Tonne</span>',
        ),
        BOTH,
      ],
      [
        'an anchor without href used as formatting',
        with2026('Abfuhr der Grauen Tonne', '<a id="o">Abfuhr der Grauen Tonne</a>'),
        BOTH,
      ],
      ['formatting inside a word', with2026('in ungeraden', 'in <strong>un</strong>geraden'), BOTH],
      [
        'optional break opportunities inside a word (rev 6)',
        with2026('Kalenderwochen', 'Kalender<wbr>wochen'),
        BOTH,
      ],
      ['soft hyphens inside a word', with2026('Kalenderwochen', 'Kalender&shy;wochen'), BOTH],
      [
        'no-break spaces between words',
        with2026('Abfuhr der Grauen', 'Abfuhr&nbsp;der&nbsp;Grauen'),
        BOTH,
      ],
      [
        'character references',
        with2026('Grundsätzlich gilt für', 'Grunds&auml;tzlich gilt f&uuml;r'),
        BOTH,
      ],
      [
        'extra whitespace and line breaks in the source',
        with2026('<br/><br/>Grundsätzlich', '<br>\n\n   <br>  Grundsätzlich'),
        BOTH,
      ],
      ['the whole 2026 publication restated', after2026(CALLOUT_2026), BOTH],
      [
        'the 2026 table linked again under another fingerprint',
        after2026(`<p>${anchor(TABLE_2026, 2026, 'zzzz.0000')}</p>`),
        BOTH,
      ],
      // v8: an embedded document is a reference of another kind than the approved hyperlink, and the
      // operator publishes its tables as images: an image of a table is evidence for review to approve.
      [
        'the 2026 table also embedded as an image',
        after2026(`<p><img src="${TABLE_2026}" alt="Feiertagsverlegungen 2026"></p>`),
        ONLY_2027,
      ],
    ]);
  });

  describe('a relevant document reference, relocated', () => {
    run([
      [
        'into the following paragraph (rev 6 limitation A)',
        with2026(`${LINK_2026}${NOTE}`, `${NOTE}</p><p>${LINK_2026}`),
        BOTH,
      ],
      [
        'into an adjacent download component',
        published({
          callout2026:
            CALLOUT_2026.replace(LINK_2026, '') +
            `<div class="xhtmlcomponent"><ul class="downloads"><li><a href="${TABLE_2026}?cid=3mpm.ivdzs">Feiertagsverlegungen 2026</a></li></ul></div>`,
        }),
        BOTH,
      ],
      [
        'both years’ tables moved into one download list below both sections (rev 6 case E)',
        page(
          sectionHead(2026) + CALLOUT_2026.replace(LINK_2026, ''),
          sectionHead(2027) +
            CALLOUT_2027.replace(/<a [^>]*>.*?<\/a>/su, '') +
            `<ul><li>${anchor(TABLE_2026, 2026)}</li><li>${anchor(TABLE_2027, 2027, '3t36.jctj0')}</li></ul>`,
        ),
        BOTH,
      ],
    ]);
  });

  describe('years named without claiming anything', () => {
    run([
      [
        'a neighbouring year named in a note inside the publication',
        appendedInside('Hinweis: Für die Sperrmüllsammlung gilt für 2027 eine andere Regelung.'),
        // v9: an unapproved line inside the 2026 publication withholds 2026 whatever it names (ADR 0008,
        // revision 9); 2027, which it does not concern, stays verified.
        ONLY_2027,
      ],
      [
        'the same note introduced with a colon (rev 6)',
        appendedInside(
          'Hinweis: Für die Sperrmüllsammlung gilt für 2027: Bitte vereinbaren Sie telefonisch einen Termin.',
        ),
        // v9: an unapproved line inside the 2026 publication withholds 2026 whatever it names (ADR 0008,
        // revision 9); 2027, which it does not concern, stays verified.
        ONLY_2027,
      ],
      [
        'a sentence ending on the neighbouring year (rev 6)',
        appendedInside('Der neue Sperrmüllkalender gilt für 2027'),
        // v9: an unapproved line inside the 2026 publication withholds 2026 whatever it names (ADR 0008,
        // revision 9); 2027, which it does not concern, stays verified.
        ONLY_2027,
      ],
      [
        'the colon note in a paragraph of its own (rev 6 control)',
        after2026(
          '<p>Hinweis: Für die Sperrmüllsammlung gilt für 2027: Bitte vereinbaren Sie telefonisch einen Termin.</p>',
        ),
        BOTH,
      ],
      [
        'a historical year named inside the publication',
        appendedInside('Stand: Oktober 2025'),
        // v9: an unapproved line inside the 2026 publication withholds 2026 whatever it names (ADR 0008,
        // revision 9); 2027, which it does not concern, stays verified.
        ONLY_2027,
      ],
      [
        'a later year announced below both sections',
        page(
          sectionHead(2026) + CALLOUT_2026,
          sectionHead(2027) + CALLOUT_2027,
          '<p>Die Termine für 2028 folgen im Herbst 2027.</p>',
        ),
        BOTH,
      ],
      [
        'dates of the neighbouring year in prose between the sections',
        after2026('<p>Die Weihnachtsbaumabfuhr beginnt am 07.01.2027.</p>'),
        BOTH,
      ],
      [
        'a previous year’s table in an archive list inside the section (rev 6 case B)',
        after2026(
          `<p>Archiv: <a href="${TABLE_2026.replace('2026', '2023')}">Feiertagsverlegungen 2023</a></p>`,
        ),
        BOTH,
      ],
      [
        'a previous year’s table linked from the footer',
        page(sectionHead(2026) + CALLOUT_2026, sectionHead(2027) + CALLOUT_2027).replace(
          '</footer>',
          `<a href="${TABLE_2026.replace('2026', '2024')}">Feiertagsverlegungen 2024</a></footer>`,
        ),
        BOTH,
      ],
      [
        'a year as a navigation label between the statement and the rule',
        with2026(
          'Grundsätzlich gilt für 2026:<br/><br/>',
          'Grundsätzlich gilt für 2026:</p><nav><h3><a href="#next">2027</a></h3></nav><p>',
        ),
        BOTH,
      ],
      [
        'a copyright year in the footer',
        page(sectionHead(2026) + CALLOUT_2026, sectionHead(2027) + CALLOUT_2027).replace(
          '© Stadt Koblenz',
          '© 2027 Stadt Koblenz',
        ),
        BOTH,
      ],
    ]);
  });

  describe('metadata and hidden content that offer nothing', () => {
    run([
      [
        'a different table in a tooltip',
        // v8: the tooltip is on approved words, so the address in it is the only change. A visible
        // addition is a different case, below.
        with2026(NOTE, `<span title="${REPLACEMENT_2026}">${NOTE}</span>`),
        BOTH,
      ],
      [
        'a visible note added to the callout, whatever its tooltip holds',
        appendedInside(`<span title="${REPLACEMENT_2026}">Hinweis</span>`),
        ONLY_2027,
      ],
      [
        'a different table in a data attribute',
        after2026(`<div data-href="${REPLACEMENT_2026}" data-year="2026"></div>`),
        BOTH,
      ],
      [
        'a different table in the download widget’s configuration',
        after2026(
          `<filterable-downloads :initial-download-items="[{&quot;downloadHref&quot;:&quot;${REPLACEMENT_2026}&quot;}]"></filterable-downloads>`,
        ),
        BOTH,
      ],
      [
        'a different table in a comment, a script and a style sheet',
        after2026(
          `<!-- ${REPLACEMENT_LINK} --><script>var t = "${REPLACEMENT_2026}";</script><style>/* ${REPLACEMENT_2026} */</style>`,
        ),
        BOTH,
      ],
      [
        'a hidden replacement (rev 6 control)',
        after2026(`<p hidden><strong>Korrektur:</strong> ${REPLACEMENT_LINK}</p>`),
        BOTH,
      ],
      [
        'a hidden contradictory rule',
        after2026(`<section aria-hidden="true"><p>${CORRECTION}</p></section>`),
        BOTH,
      ],
      [
        'a contradictory rule in a template',
        after2026(`<template><p>Grundsätzlich gilt für 2026:<br>${CORRECTION}</p></template>`),
        BOTH,
      ],
      // v8: the reader cannot see what an image shows, and the operator publishes its tables as images.
      // An image added to a year’s section may be a replacement table, so the year is withheld.
      [
        'an unrelated photo embedded in the section',
        after2026('<p><img src="/bilder/abfallratgeber/biotonne.jpg" alt="Biotonne 2026"></p>'),
        ONLY_2027,
      ],
      [
        'an attribute value that only looks like a hiding marker (rev 3)',
        with2026(
          '<p class="paragraph callout secondary">',
          '<p class="paragraph callout secondary" title="previous hidden collection">',
        ),
        BOTH,
      ],
    ]);
  });

  describe('a replacement table published for 2026', () => {
    run([
      [
        'in the next paragraph (rev 6 C1)',
        after2026(
          `<p><strong>Korrektur:</strong> Die bisherige Tabelle wird ersetzt. ${REPLACEMENT_LINK}</p>`,
        ),
        ONLY_2027,
      ],
      [
        'inside the callout after a line break (rev 6 control)',
        appendedInside(REPLACEMENT_LINK),
        ONLY_2027,
      ],
      [
        'before the callout, under the 2026 divider',
        published({ callout2026: `<p>${REPLACEMENT_LINK}</p>${CALLOUT_2026}` }),
        ONLY_2027,
      ],
      [
        'in an adjacent download component',
        after2026(`<div class="xhtmlcomponent"><ul><li>${REPLACEMENT_LINK}</li></ul></div>`),
        ONLY_2027,
      ],
      [
        'below the 2027 section, still naming 2026',
        page(
          sectionHead(2026) + CALLOUT_2026,
          sectionHead(2027) + CALLOUT_2027,
          `<p>${REPLACEMENT_LINK}</p>`,
        ),
        ONLY_2027,
      ],
      [
        'by a relative address',
        after2026(
          '<p><a href="/downloads/abfallratgeber-zusatzinformationen/feiertagsverlegungen-2026-neu.jpg">Neue Tabelle</a></p>',
        ),
        ONLY_2027,
      ],
      [
        'under a file name without the table’s name, said in the link',
        after2026(
          '<p><a href="/bilder/abfallratgeber/tabelle-weihnachten.jpg">Feiertagsverlegungen 2026 (aktualisiert)</a></p>',
        ),
        ONLY_2027,
      ],
      [
        'on another host',
        after2026(
          '<p><a href="https://www.koblenz.de/feiertagsverlegungen-2026.pdf">Feiertagsverlegungen 2026</a></p>',
        ),
        ONLY_2027,
      ],
      [
        'as the same path selecting another version by query',
        after2026(`<p><a href="${TABLE_2026}?version=2">Feiertagsverlegungen 2026</a></p>`),
        ONLY_2027,
      ],
      [
        'written out in the visible words',
        after2026(`<p>Die aktuelle Tabelle finden Sie unter ${REPLACEMENT_2026}.</p>`),
        ONLY_2027,
      ],
      [
        'with the old table still linked a second time',
        after2026(`<p>${LINK_2026}</p><p>${REPLACEMENT_LINK}</p>`),
        ONLY_2027,
      ],
    ]);
  });

  describe('required evidence removed', () => {
    run([
      [
        'the link replaced by a tooltip holding its address (rev 6 C)',
        with2026(LINK_2026, `<span title="${TABLE_2026}">Feiertagsverlegungen 2026</span>`),
        ONLY_2027,
      ],
      ['the link’s href removed', with2026(`href="${TABLE_2026}?cid=3mpm.ivdzs"`, ''), ONLY_2027],
      [
        'the link moved into a data attribute',
        with2026(`href="${TABLE_2026}?cid=3mpm.ivdzs"`, `data-href="${TABLE_2026}"`),
        ONLY_2027,
      ],
      ['the link hidden (rev 6 control)', with2026('<a rel=""', '<a hidden rel=""'), ONLY_2027],
      [
        'the link replaced by its address written out',
        with2026(LINK_2026, `${TABLE_2026}<br/>`),
        ONLY_2027,
      ],
      ['the link removed', with2026(LINK_2026, ''), ONLY_2027],
      ['one half of the rule removed', with2026(`${EVEN_2026}<br/>`, ''), ONLY_2027],
      [
        '`Abfuhr` removed from a half (rev 5)',
        with2026('Abfuhr Braune Tonne', 'Braune Tonne'),
        ONLY_2027,
      ],
      ['the bin removed from a half (rev 5)', with2026('Abfuhr Braune Tonne', 'Abfuhr'), ONLY_2027],
      [
        'the rule hidden',
        with2026(
          `${EVEN_2026}<br/>${ODD_2026}`,
          `<span hidden>${EVEN_2026}<br/>${ODD_2026}</span>`,
        ),
        ONLY_2027,
      ],
      [
        'the whole callout hidden behind a quoted greater-than (rev 3)',
        with2026(
          '<p class="paragraph callout secondary">',
          '<p class="paragraph callout secondary" title="Termine > 2026" hidden>',
        ),
        ONLY_2027,
      ],
    ]);
  });

  describe('a contradictory visible claim for 2026', () => {
    run([
      ['in the next paragraph', after2026(`<p>Berichtigung: ${CORRECTION}</p>`), ONLY_2027],
      [
        'with optional break opportunities inside its words (rev 6 C1)',
        after2026(
          `<p>Berichtigung: ${CORRECTION.replaceAll('Kalenderwochen', 'Kalender<wbr>wochen')}</p>`,
        ),
        ONLY_2027,
      ],
      [
        'with formatting inside its negative prefix (rev 6 C1)',
        after2026(
          '<p>Berichtigung: in <strong>un</strong>geraden Kalenderwochen: Abfuhr Braune Tonne</p>',
        ),
        ONLY_2027,
      ],
      [
        'with the unformatted negative prefix (rev 6 control)',
        after2026('<p>Berichtigung: in ungeraden Kalenderwochen: Abfuhr Braune Tonne</p>'),
        ONLY_2027,
      ],
      [
        'with soft hyphens and no-break spaces',
        after2026(
          `<p>Berichtigung: ${CORRECTION.replaceAll('Kalenderwochen', 'Kalender&shy;wochen').replaceAll(' Tonne', '&nbsp;Tonne')}</p>`,
        ),
        ONLY_2027,
      ],
      [
        'cut inside its parity marker across two paragraphs (rev 6 C1)',
        after2026('<p>in geraden</p><p>Kalenderwochen: Abfuhr Grauen Tonne</p>'),
        ONLY_2027,
      ],
      [
        'cut after its parity marker (rev 6 control)',
        after2026('<p>in geraden Kalenderwochen:</p><p>Abfuhr Grauen Tonne</p>'),
        ONLY_2027,
      ],
      [
        'with its own statement, both halves wrapped in optional breaks, above the original (rev 6)',
        published({
          callout2026: `<p>Grundsätzlich gilt für 2026:</p><p>${CORRECTION.replaceAll('Kalenderwochen', 'Kalender<wbr>wochen')}</p>${CALLOUT_2026}`,
        }),
        ONLY_2027,
      ],
      [
        'separated from the publication by unrelated prose',
        after2026(
          `<p>Stellen Sie die Tonnen bitte vor 6 Uhr bereit.</p><p>Berichtigung: ${CORRECTION}</p>`,
        ),
        ONLY_2027,
      ],
      [
        'with its statement split from its rule (rev 5 C1)',
        after2026(`<section><p>Grundsätzlich gilt für 2026:</p><p>${CORRECTION}</p></section>`),
        ONLY_2027,
      ],
      [
        'stated in the words of a containing section (rev 4)',
        published({
          callout2026: `<section>Grundsätzlich gilt für 2026: ${CORRECTION}${CALLOUT_2026}</section>`,
        }),
        ONLY_2027,
      ],
      [
        'reworded without the parity vocabulary’s boilerplate',
        after2026('<p>in geraden Wochen: Graue Tonne</p>'),
        ONLY_2027,
      ],
      [
        'as a table of week parities',
        after2026(
          '<table><tr><th>gerade KW</th><td>Graue Tonne</td></tr><tr><th>ungerade KW</th><td>Braune Tonne</td></tr></table>',
        ),
        ONLY_2027,
      ],
      [
        'after a neutral note naming 2027 with a colon, inline formatting included',
        after2026(
          `<p>Hinweis: Für die Sperrmüllsammlung gilt für 2027: Bitte vereinbaren Sie telefonisch einen Termin.</p><p><em>in</em> geraden Kalender<wbr>wochen: Abfuhr Grauen Tonne</p>`,
        ),
        ONLY_2027,
      ],
    ]);
  });

  describe('evidence that cannot be attributed to one year', () => {
    run([
      [
        'one statement announcing two years (rev 5 C2)',
        with2026(
          'Grundsätzlich gilt für 2026:',
          'Grundsätzlich gilt für 2026: Grundsätzlich gilt für 2027:',
        ),
        NEITHER,
      ],
      // v8: the rule below "Für 2027 gilt:" is introduced for 2027 and attributed to it. It states
      // nothing new about 2026, whose own publication is intact, so only 2027 is withheld.
      [
        'a rule introduced for 2027 in words the grammar does not recognise, inside 2026',
        after2026(
          '<p>Für 2027 gilt:</p><p>in geraden Kalenderwochen: Abfuhr Braune Tonne<br>in ungeraden Kalenderwochen: Abfuhr der Grauen Tonne</p>',
        ),
        ONLY_2026,
      ],
      // v8: the line names 2027 and only 2027, so it is evidence about 2027. Nothing about 2026 changes.
      [
        'a rule line that names another year',
        after2026('<p>Ab 2027 in geraden Kalenderwochen: Abfuhr Grauen Tonne</p>'),
        ONLY_2026,
      ],
      [
        'a table whose link names 2026 and whose address names 2027',
        after2026(`<p><a href="${TABLE_2027}">Feiertagsverlegungen 2026</a></p>`),
        NEITHER,
      ],
      [
        'a rule above every publication on the page',
        page(
          `<p>${CORRECTION}</p>`,
          sectionHead(2026) + CALLOUT_2026,
          sectionHead(2027) + CALLOUT_2027,
        ),
        NEITHER,
      ],
      [
        'a table naming no year above every publication',
        page(
          `<p><a href="/downloads/feiertagsverlegungen.jpg">Feiertagsverlegungen</a></p>`,
          sectionHead(2026) + CALLOUT_2026,
          sectionHead(2027) + CALLOUT_2027,
        ),
        NEITHER,
      ],
    ]);
  });

  /**
   * A rule line states the rule and nothing else. Found in the implementer's own review of this
   * revision: a statement pattern that ignored the rest of its line read each of these as the very rule
   * it negates or extends.
   */
  describe('the published rule line itself materially changed', () => {
    run([
      [
        'negated after the bin',
        with2026('Abfuhr Braune Tonne', 'Abfuhr Braune Tonne entfällt'),
        ONLY_2027,
      ],
      [
        'negated before the statement',
        with2026(EVEN_2026, `Nicht mehr gültig: ${EVEN_2026}`),
        ONLY_2027,
      ],
      [
        'a second bin added to a half',
        with2026('Abfuhr Braune Tonne', 'Abfuhr Braune Tonne und Graue Tonne'),
        ONLY_2027,
      ],
      [
        'a parenthesis added to a half',
        with2026('Abfuhr Braune Tonne', 'Abfuhr Braune Tonne (Biotonne)'),
        ONLY_2027,
      ],
      ['a label put in front of a half', with2026(EVEN_2026, `Neu: ${EVEN_2026}`), ONLY_2027],
      // v8: the line is exactly two approved statements, in order — the help sentence and the even-week
      // half. Which line an approved statement is printed on does not change what it says.
      [
        'the lead sentence moved onto the rule’s line',
        with2026(
          `${LEAD}<br/><br/>Grundsätzlich gilt für 2026:<br/><br/>${EVEN_2026}`,
          `Grundsätzlich gilt für 2026:<br/>${LEAD} ${EVEN_2026}`,
        ),
        BOTH,
      ],
    ]);
  });

  describe('a change to one year leaves the other untouched', () => {
    run([
      [
        'a contradiction below the 2027 section',
        page(
          sectionHead(2026) + CALLOUT_2026,
          sectionHead(2027) + CALLOUT_2027,
          '<p>Berichtigung: in geraden Kalenderwochen: Abfuhr Braune Tonne</p>',
        ),
        ONLY_2026,
      ],
      [
        'the 2027 rule restated identically below its section',
        page(
          sectionHead(2026) + CALLOUT_2026,
          sectionHead(2027) + CALLOUT_2027,
          `<p>${CORRECTION}</p>`,
        ),
        BOTH,
      ],
      [
        'the 2027 rule restated below its section under a label',
        page(
          sectionHead(2026) + CALLOUT_2026,
          sectionHead(2027) + CALLOUT_2027,
          `<p>Zur Erinnerung: ${CORRECTION}</p>`,
        ),
        ONLY_2026,
      ],
      [
        'a replacement table linked inside the 2027 callout',
        published({
          callout2027: CALLOUT_2027.replace(
            ' </p>',
            `<br/><a href="${TABLE_2027.replace('.png', '-neu.png')}">Feiertagsverlegungen 2027 (neu)</a></p>`,
          ),
        }),
        ONLY_2026,
      ],
      ['the 2027 section removed', page(sectionHead(2026) + CALLOUT_2026), ONLY_2026],
      ['the 2026 section removed', page(sectionHead(2027) + CALLOUT_2027), ONLY_2027],
      [
        'the 2026 callout hidden, its divider still shown',
        with2026(
          '<p class="paragraph callout secondary">',
          '<p class="paragraph callout secondary" hidden>',
        ),
        ONLY_2027,
      ],
    ]);
  });

  describe('transformations combined', () => {
    run([
      [
        'inline formatting plus a contradictory continuation paragraph',
        with2026('in ungeraden', 'in <em>un</em>geraden').replace(
          '</p><div class="xhtmlcomponent component-sectionDivider',
          `</p><p><b>Berichtigung:</b> in <i>un</i>geraden Kalender&shy;wochen: Abfuhr Braune Tonne</p><div class="xhtmlcomponent component-sectionDivider`,
        ),
        ONLY_2027,
      ],
      [
        'a neutral year mention plus the table linked in a paragraph of its own',
        published({
          callout2026: `${CALLOUT_2026.replace(
            `${LINK_2026}${NOTE}<br/>`,
            'Hinweis: Für die Sperrmüllsammlung gilt für 2027: Bitte vereinbaren Sie einen Termin.<br/>',
          )}<p>${LINK_2026}</p>`,
        }),
        // v9: an unapproved line inside the 2026 publication withholds 2026 whatever it names (ADR 0008,
        // revision 9); 2027, which it does not concern, stays verified.
        ONLY_2027,
      ],
      [
        'neutral wrappers plus reordered sections plus split paragraphs',
        page(
          `<div><section>${sectionHead(2027)}${CALLOUT_2027}</section></div>`,
          `<article><p>Grundsätzlich gilt für 2026:</p><div><p>${EVEN_2026}</p><p>${ODD_2026}</p></div><p>${LINK_2026}</p></article>`,
        ),
        BOTH,
      ],
      [
        'hidden supporting evidence plus visible metadata standing in for it',
        with2026(
          LINK_2026,
          `<a hidden href="${TABLE_2026}">Feiertagsverlegungen 2026</a><span title="${TABLE_2026}" data-href="${TABLE_2026}">Feiertagsverlegungen 2026</span>`,
        ),
        ONLY_2027,
      ],
      [
        'a replacement in its own paragraph while the old table is still linked and served',
        after2026(`<div class="xhtmlcomponent"><p>${REPLACEMENT_LINK}</p></div>`),
        ONLY_2027,
      ],
      [
        'a replacement offered in the page’s sidebar',
        page(sectionHead(2026) + CALLOUT_2026, sectionHead(2027) + CALLOUT_2027).replace(
          '</ul></aside>',
          `<li>${REPLACEMENT_LINK}</li></ul></aside>`,
        ),
        ONLY_2027,
      ],
      [
        'a holiday table naming no year in the sidebar',
        page(sectionHead(2026) + CALLOUT_2026, sectionHead(2027) + CALLOUT_2027).replace(
          '</ul></aside>',
          '<li><a href="/downloads/feiertagsverlegungen-uebersicht.pdf">Feiertagsverlegungen</a></li></ul></aside>',
        ),
        BOTH,
      ],
      // v8: an updated 2026 holiday table offered anywhere on the page, the footer included, is the
      // document changing while the old link stays live. Only 2026 is withheld.
      [
        'a replacement in the page’s footer, where links are navigation',
        page(sectionHead(2026) + CALLOUT_2026, sectionHead(2027) + CALLOUT_2027).replace(
          '</footer>',
          `${REPLACEMENT_LINK}</footer>`,
        ),
        ONLY_2027,
      ],
      [
        'a replacement file name written out without a scheme',
        after2026('<p>Neue Tabelle: feiertagsverlegungen-2026-neu.jpg</p>'),
        ONLY_2027,
      ],
      [
        'a neutral year mention between the halves of the rule',
        with2026(`${EVEN_2026}<br/>`, `${EVEN_2026}<br/>(Stand 2025)<br/>`),
        // v9: an unapproved line inside the 2026 publication withholds 2026 whatever it names (ADR 0008,
        // revision 9); 2027, which it does not concern, stays verified.
        ONLY_2027,
      ],
      [
        'a historical archive table plus an equivalent restated link',
        after2026(
          `<ul><li><a href="${TABLE_2026.replace('2026', '2023')}">Feiertagsverlegungen 2023</a></li><li>${anchor(TABLE_2026, 2026, 'xxxx.1111')}</li></ul>`,
        ),
        BOTH,
      ],
    ]);
  });
});

/**
 * The revision 8 acceptance corpus, classified.
 *
 * Every case the independent revision 7 review ran against the operator's page — its HTML transformations
 * verbatim, applied here to the committed replica of that page — together with the situations the
 * revision 8 task names and the adversarial probes written while implementing it. Each case carries its
 * class and the finding it reproduces, if any; each expectation was written from the contract in
 * ADR 0008 before the case was run, and none was taken from a run of the code.
 *
 * Run it on its own with:
 *
 *     pnpm --filter @abfall-radar/data-providers exec vitest run src/node/koblenz/household-corpus.test.ts
 *
 * The API's `household-rules.source.test.ts` drives the same reader through the real route, and the
 * extension's reminder suites assert what a withheld edition does downstream.
 */
describe('the revision 8 acceptance corpus', () => {
  type Mark = 'V' | 'C';
  type Class =
    | 'unchanged approved publication'
    | 'semantically equivalent formatting'
    | 'unrelated surrounding content'
    | 'changed authoritative evidence'
    | 'conflicting publication'
    | 'incomplete publication'
    | 'genuinely ambiguous publication';

  const U: Class = 'unchanged approved publication';
  const EQ: Class = 'semantically equivalent formatting';
  const SUR: Class = 'unrelated surrounding content';
  const CHG: Class = 'changed authoritative evidence';
  const CON: Class = 'conflicting publication';
  const INC: Class = 'incomplete publication';
  const AMB: Class = 'genuinely ambiguous publication';

  const raw = published();
  const paragraph = CALLOUT_2026;
  const otherP = CALLOUT_2027;
  const url2026 = TABLE_2026;
  const pageUrl = 'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine/';
  const other = url2026.replace('.jpg', '-new.jpg');
  const link = (target: string, words: string) => `<a href="${target}">${words}</a>`;
  const flow = (part: string) => raw.replace(paragraph, part);
  const main = (h: string) => `<main>${h}${paragraph}${otherP}</main>`;
  const pinned = LINK_2026;
  const without = paragraph.replace(pinned, '');
  const substituted = (x: string) => paragraph.replace(pinned, x);
  const path = new URL(url2026).pathname;
  const even = 'in geraden Kalenderwochen: Abfuhr Braune Tonne';
  const odd = 'in ungeraden Kalenderwochen: Abfuhr der Grauen Tonne';
  const intro = '<p>Grundsätzlich gilt für 2026:</p>';
  const note = '<p>Stellen Sie die Tonnen bitte vor 6 Uhr bereit.</p>';
  const change =
    'in geraden Kalenderwochen: Abfuhr Grauen Tonne<br>in ungeraden Kalenderwochen: Abfuhr Braune Tonne';
  const both = `<p>${change}</p>`;
  const correction = `<p>Berichtigung: ${change}</p>`;
  const replacement = `<strong>Korrektur:</strong> Die bisherige Tabelle wird ersetzt. <a href="${other}">Feiertagsverlegungen 2026 (aktualisiert)</a>`;
  const archive = `<p>Archiv: <a href="${other.replace('2026-new', '2023')}">Feiertagsverlegungen 2023</a></p>`;
  const archive2 = `<p>Archiv: ${link('/downloads/feiertagsverlegungen-2023-2024.pdf', 'Feiertagsverlegungen 2023/2024')}</p>`;
  const colon =
    'Hinweis: Für die Sperrmüllsammlung gilt für 2027: Bitte vereinbaren Sie telefonisch einen Termin.';
  const officialNote = 'Der neue Sperrmüllkalender gilt für 2027';
  const latest = 'Feiertagsverlegungen 2026 (Korrektur)';
  const replacementPath = '/downloads/weihnachten-neu.pdf';
  const card = (words: string) => `<div class="downloads">${link(replacementPath, words)}</div>`;
  const nestedText = paragraph
    .replaceAll('Kalenderwochen', 'Ka<em>len<strong>der</strong></em>&shy;wochen')
    .replaceAll('in ungeraden', 'in&nbsp;<b>un<i>ge</i></b>raden')
    .replaceAll('für', 'f&uuml;r');
  const odd27 = `<p>${even}<br>${odd}</p>`;
  const intro27 = 'Ab 2027 gilt folgende Regelung';
  const chromeSwitch = (tag: string) =>
    paragraph.replace(
      'Abfuhr Braune Tonne<br/>',
      `Abfuhr Braune Tonne</p><${tag}><p>Gilt für 2027: Sperrmüll nur auf Anmeldung.</p></${tag}><p>`,
    );
  const cancel = (text: string) =>
    paragraph.replace('Abfuhr Braune Tonne', `Abfuhr Braune Tonne ${text}`);
  const announce = link('/presse/aenderung/', 'entfällt');
  const newURL = link(other, 'Feiertagsverlegungen 2026');
  const duplicate = link(`${url2026}?cid=abc#oben`, 'Feiertagsverlegungen 2026');
  const yearless = link('/downloads/feiertagsverlegungen-neu.pdf', 'Neue Feiertagsverlegungen');
  const dateKey = link('/downloads/feiertagsverlegungen-2026-v2.pdf', 'Feiertagsverlegungen 2026');
  const rulePieces = paragraph.replace('Abfuhr Braune Tonne<br/>', 'Abfuhr Braune Tonne</p><p>');
  const moved = (p: string) => p.replace(/(<a .*?<\/a>)/su, '</p><p>$1');
  const override = (target: string, baseURL: string) =>
    flow(substituted(link(target, 'Feiertagsverlegungen 2026'))).replace(
      '<head>',
      `<head><base href="${baseURL}">`,
    );
  const ambiguous = paragraph.replace(
    'Grundsätzlich gilt für 2026:',
    'Grundsätzlich gilt für 2026: Grundsätzlich gilt für 2027:',
  );
  const neutralCross = paragraph.replace(
    '<br/></p>',
    '<br/> Hinweis: Für die Sperrmüllsammlung gilt für 2027 eine andere Regelung.</p>',
  );
  const conflict = `<section>Grundsätzlich gilt für 2026: in geraden Kalenderwochen: Abfuhr Grauen Tonne in ungeraden Kalenderwochen: Abfuhr Braune Tonne ${link(other, 'neue Tabelle')}${paragraph}</section>`;
  const partial = `<section>Grundsätzlich gilt für 2026:<br/><strong>in geraden Kalenderwochen:</strong> Graue Tonne<br/><strong>in ungeraden Kalenderwochen:</strong> Braune Tonne<br/>${paragraph}</section>`;
  const splitHeading = `<section><p>Grundsätzlich gilt für 2026:</p><p>in geraden Kalenderwochen: Abfuhr Grauen Tonne in ungeraden Kalenderwochen: Abfuhr Braune Tonne ${link(other, 'neue Tabelle')}</p>${paragraph}</section>`;
  const missingBin = `<section>Grundsätzlich gilt für 2026:<br/><strong>in geraden Kalenderwochen:</strong> Abfuhr<br/>${paragraph}</section>`;
  const section2028 = `${sectionHead(2028)}<p class="paragraph callout">Grundsätzlich gilt für 2028:<br/>${EVEN_2026}<br/>${ODD_2026}<br/>${anchor(TABLE_2026.replace('2026', '2028'), 2028)}</p>`;

  interface Case {
    readonly label: string;
    readonly html: string;
    readonly expected: readonly [Mark, Mark];
    readonly cls: Class;
    readonly finding?: string;
  }

  const cases: Case[] = [];
  const f = (label: string, part: string, e26: Mark, e27: Mark, cls: Class, finding?: string) =>
    cases.push({
      label,
      html: flow(part),
      expected: [e26, e27],
      cls,
      ...(finding ? { finding } : {}),
    });
  const w = (label: string, html: string, e26: Mark, e27: Mark, cls: Class, finding?: string) =>
    cases.push({ label, html, expected: [e26, e27], cls, ...(finding ? { finding } : {}) });

  // The page as published, and the healthy controls every other case is measured against.
  w('the page as published', raw, 'V', 'V', U);
  f('the 2026 callout as published', paragraph, 'V', 'V', U);

  // Revision 7, C2: a cancellation of the rule, linked or continued on the next line.
  f('negatedSaturday', cancel(link('/presse/', 'entfällt am 26.12.')), 'C', 'V', CHG, 'r7 C2');
  f('negatedHref', cancel(link('/presse/', 'entfällt')), 'C', 'V', CHG, 'r7 C2');
  f('cancelLink', cancel(announce), 'C', 'V', CHG, 'r7 C2');
  f(
    'cancelLinkStrong',
    cancel(link('/presse/aenderung/', '<strong>entfällt</strong>')),
    'C',
    'V',
    CHG,
    'r7 C2',
  );
  f(
    'cancelLinkedRule',
    paragraph.replace(
      'Abfuhr Braune Tonne',
      link('/presse/aenderung/', 'Abfuhr Braune Tonne entfällt'),
    ),
    'C',
    'V',
    CHG,
    'r7 C2',
  );
  f('nextLineEmph', cancel('<br>entfällt am 26.12.'), 'C', 'V', CHG, 'r7 C2');
  f('cancelNext', cancel('<br><strong>entfällt</strong>'), 'C', 'V', CHG, 'r7 C2');

  // Revision 7, C1: a replacement table labelled across nested blocks, in local context, or in a sentence.
  f(
    'cardBlockText',
    `${paragraph}<div>${link(replacementPath, '<div>Feiertagsverlegungen 2026</div>')}</div>`,
    'C',
    'V',
    CHG,
    'r7 C1',
  );
  f('cardBlock', paragraph + card(`<div>${latest}</div>`), 'C', 'V', CHG, 'r7 C1');
  f(
    'cardHeading',
    paragraph + card('<h3>Feiertagsverlegungen <b>2026</b></h3>'),
    'C',
    'V',
    CHG,
    'r7 C1',
  );
  f(
    'wrapText',
    `${paragraph}<div>${link(replacementPath, '<div>Feiertagsverle<wbr>gungen 2026</div>')}</div>`,
    'C',
    'V',
    CHG,
    'r7 C1',
  );
  f('onlyCard', without + card(`<div>${latest}</div>`), 'C', 'V', CHG, 'r7 C1');
  f(
    'nestedFooter',
    `<article>${paragraph}<footer><p>${replacement}</p></footer></article>`,
    'C',
    'V',
    CHG,
    'r7 C1',
  );
  f(
    'nestedHeader',
    `<article><header><p>${replacement}</p></header>${paragraph}</article>`,
    'C',
    'V',
    CHG,
    'r7 C1',
  );
  f(
    'asideHeading',
    `${paragraph}<aside><h3>Feiertagsverlegungen 2026</h3><p>Die bisherige Tabelle wird ersetzt. ${yearless}</p></aside>`,
    'C',
    'V',
    CHG,
    'r7 C1',
  );
  f(
    'asideSeparate',
    `${paragraph}<aside><h3>Feiertagsverlegungen 2026</h3>${yearless}</aside>`,
    'C',
    'V',
    CHG,
    'r7 C1',
  );
  f(
    'sidebarExplicit',
    `${paragraph}<aside><h3>Korrektur 2026</h3><p>Die bisherige Tabelle wird ersetzt. ${yearless}</p></aside>`,
    'C',
    'V',
    CHG,
    'r7 C1',
  );
  f(
    'tableNext',
    `${paragraph}<p>Die bisherigen Feiertagsverlegungen 2026 werden durch diese Tabelle ersetzt: ${link(replacementPath, 'Download (PDF)')}</p>`,
    'C',
    'V',
    CHG,
    'r7 C1',
  );

  // Revision 7, C: an annual introduction in words other than the operator's standard form.
  f('unrecognized-later', `${paragraph}<h3>${intro27}</h3>${odd27}`, 'V', 'C', AMB, 'r7 C intro');
  f('noColonText-later', `${paragraph}<p>${intro27}</p>${odd27}`, 'V', 'C', AMB, 'r7 C intro');
  f(
    'yearHeading-later',
    `${paragraph}<h3>Korrektur für 2027</h3>${odd27}`,
    'V',
    'C',
    AMB,
    'r7 C intro',
  );
  w(
    'after27Correct26',
    raw.replace(otherP, `${otherP}<h3>Ab 2026 gilt folgende Regelung</h3>${both}`),
    'C',
    'V',
    AMB,
    'r7 C intro',
  );
  f(
    'extIntro',
    paragraph.replace(
      'Grundsätzlich gilt für 2026:',
      'Grundsätzlich gilt für 2026:<br>Gilt nicht mehr:',
    ),
    'C',
    'V',
    CHG,
    'r8 probe',
  );

  // Revision 7, C: the document base a relative link resolves against.
  w('baseRoot', override(path, 'https://www.koblenz.de/'), 'C', 'V', CHG, 'r7 C base');
  w('baseDeep', override(`../..${path}`, '/archiv/kalender/alt/'), 'C', 'V', CHG, 'r7 C base');
  w('baseAbsolute', override(url2026, 'https://www.koblenz.de/'), 'V', 'V', EQ);
  w('baseSameRoot', override(path, '/archiv/'), 'V', 'V', EQ);
  w('baseRelative', override(`../..${path}`, pageUrl), 'V', 'V', EQ);

  // Revision 7, C3: unrelated references and notes must not withdraw an independent publication.
  f('archiveTwo', paragraph + archive2, 'V', 'V', SUR, 'r7 C3');
  w('archiveAfter-later', raw.replace(otherP, otherP + archive2), 'V', 'V', SUR, 'r7 C3');
  w('archiveBefore-later', main(archive2), 'V', 'V', SUR, 'r7 C3');
  f('asideFlow', chromeSwitch('aside'), 'V', 'V', SUR, 'r7 C3');
  f('navFlow', chromeSwitch('nav'), 'V', 'V', SUR, 'r7 C3');
  f('headerFlow', chromeSwitch('header'), 'V', 'V', SUR, 'r7 C3');
  f('footerFlow', chromeSwitch('footer'), 'V', 'V', SUR, 'r7 C3');
  f(
    'asideBad',
    chromeSwitch('aside').replace('Sperrmüll nur auf Anmeldung.', 'Sperrmüll nur nach Anmeldung.'),
    'V',
    'V',
    SUR,
    'r7 C3',
  );
  f(
    'neutralKW-later',
    `${paragraph}<p>Der Grünschnittkalender 2027 erscheint in KW 48.</p>`,
    'V',
    'V',
    SUR,
    'r7 C3',
  );

  // Revisions 3 to 6: every earlier counterexample and its control.
  f('splitHeading', splitHeading, 'C', 'V', CON, 'r5');
  f('partial', partial, 'C', 'V', INC, 'r4');
  f('missingBin', missingBin, 'C', 'V', INC, 'r4');
  // v9: inside the 2026 publication, so 2026 is withheld; 2027 is untouched, which is what the case guards.
  f('neutralCross', neutralCross, 'C', 'V', SUR, 'r5');
  f('ambiguous', ambiguous, 'C', 'C', AMB, 'r5');
  f('conflict', conflict, 'C', 'V', CON, 'r4');
  f('A', `${intro}<p>${even}<br>${odd}</p><p>${pinned}</p>`, 'V', 'V', EQ, 'r6');
  f('B', paragraph + archive, 'V', 'V', SUR, 'r6');
  f('C', `${paragraph}<p>${replacement}</p>`, 'C', 'V', CHG, 'r6 C1');
  f('Cinline', paragraph.replace('<br/></p>', `<br/>${replacement}</p>`), 'C', 'V', CHG, 'r6');
  f('Csame', `${paragraph}<p>${pinned}</p>`, 'V', 'V', EQ, 'r6');
  f('Chidden', `${paragraph}<p hidden>${replacement}</p>`, 'V', 'V', SUR, 'r6');
  f('D', moved(paragraph), 'V', 'V', EQ, 'r6');
  f('Cbefore', `<p>${replacement}</p>${paragraph}`, 'C', 'V', CHG, 'r6');
  f(
    'halves',
    `${intro + note}<article><p>${even}</p>${note}<div><p>${odd}${pinned}</p></div></article>`,
    'C',
    'V',
    CHG,
  );
  f(
    'nav',
    `${intro}<nav><h3><a href="#next">2027</a></h3></nav><p>${even}<br>${odd}${pinned}</p>`,
    'V',
    'V',
    SUR,
  );
  f('prose', paragraph + note + correction, 'C', 'V', CON);
  f('prose2', intro + note + both + paragraph, 'C', 'V', CON);
  f('repeat', paragraph + paragraph, 'V', 'V', EQ);
  f('repeatcid', paragraph + paragraph.replace(/\?cid=[^"]+/u, '?cid=abc'), 'V', 'V', EQ);
  f('partial2', `${paragraph}<p>in ungeraden Kalenderwochen: Abfuhr</p>`, 'C', 'V', INC);
  f(
    'wrapper',
    `<section><div>${paragraph.replace('gilt für', '<em>gilt</em> für')}</div></section>`,
    'V',
    'V',
    EQ,
  );
  f('word', paragraph.replaceAll('Kalenderwochen', 'Kalender<wbr>wochen'), 'V', 'V', EQ, 'r6 C2');
  f(
    'wbr',
    paragraph + correction.replaceAll('Kalenderwochen', 'Kalender<wbr>wochen'),
    'C',
    'V',
    CON,
    'r6 C2',
  );
  f(
    'wbrFull',
    intro + both.replaceAll('Kalenderwochen', 'Kalender<wbr>wochen') + paragraph,
    'C',
    'V',
    CON,
    'r6 C2',
  );
  f(
    'emphasis',
    `${paragraph}<p>Berichtigung: in <strong>un</strong>geraden Kalenderwochen: Abfuhr Braune Tonne</p>`,
    'C',
    'V',
    CON,
    'r6 C2',
  );
  f(
    'emphControl',
    `${paragraph}<p>Berichtigung: in ungeraden Kalenderwochen: Abfuhr Braune Tonne</p>`,
    'C',
    'V',
    CON,
  );
  f('hiddenRule', `${intro}<div hidden>${paragraph}</div>`, 'C', 'V', INC, 'r3');
  f('hiddenLink', paragraph.replace('<a ', '<a hidden '), 'C', 'V', INC, 'r3');
  f(
    'hiddenContradiction',
    `${paragraph}<section aria-hidden="true">${both}</section>`,
    'V',
    'V',
    SUR,
    'r3',
  );
  // v9: inside the 2026 publication, so 2026 is withheld; 2027 is untouched, which is what the case guards.
  f('colon', paragraph.replace('<br/></p>', `<br/>${colon}</p>`), 'C', 'V', SUR, 'r6 C3');
  f('separateColon', `${paragraph}<p>${colon}</p>`, 'V', 'V', SUR);
  // v9: inside the 2026 publication, so 2026 is withheld; 2027 is untouched, which is what the case guards.
  f('plain', paragraph.replace('<br/></p>', `<br/>${officialNote}</p>`), 'C', 'V', SUR, 'r6 C3');
  f(
    'splitHalf',
    `${paragraph}<p>in geraden</p><p>Kalenderwochen: Abfuhr Grauen Tonne</p>`,
    'C',
    'V',
    CON,
    'r6 C2',
  );
  f(
    'halfEnd',
    `${paragraph}<p>in geraden Kalenderwochen:</p><p>Abfuhr Grauen Tonne</p>`,
    'C',
    'V',
    CON,
  );
  f(
    'inlineAttr',
    paragraph.replace(pinned, `<span title="${url2026}">Feiertagsverlegungen 2026</span>`),
    'C',
    'V',
    INC,
    'r6 C4',
  );
  f('plainCorrection', paragraph + correction, 'C', 'V', CON);
  f('plainFull', intro + both + paragraph, 'C', 'V', CON);
  f('multiGood', `${nestedText + note}<aside>${duplicate}</aside>${archive}`, 'C', 'V', CHG);
  f(
    'multiBad',
    `${nestedText + note}<aside>${duplicate}${newURL}</aside>${archive}`,
    'C',
    'V',
    CHG,
  );
  f('cardPlain', paragraph + card(latest), 'C', 'V', CHG);
  f('cardSpan', paragraph + card(`<span>${latest}</span>`), 'C', 'V', CHG);
  f(
    'cardBlockHidden',
    `${paragraph}<div hidden>${card(`<div>${latest}</div>`)}</div>`,
    'V',
    'V',
    SUR,
  );
  f(
    'cardPinned',
    `${without}<div>${link(path, '<div>Feiertagsverlegungen 2026</div>')}</div>`,
    'V',
    'V',
    EQ,
  );
  f('footerArchive', `${paragraph}<footer>${archive}</footer>`, 'V', 'V', SUR);
  f('navArchive', `${paragraph}<nav><h3>2027</h3>${archive}</nav>`, 'V', 'V', SUR);
  f('sidebar', `${paragraph}<aside>${dateKey}</aside>`, 'C', 'V', CHG);
  f('sidebarYearless', `${paragraph}<aside>${yearless}</aside>`, 'V', 'V', SUR);
  f('yearlessFlow', `${paragraph}<div>${yearless}</div>`, 'C', 'V', CHG);
  f('dupQuery', `${paragraph}<p>${duplicate}</p>`, 'V', 'V', EQ);
  f(
    'versionQuery',
    `${paragraph}<p>${link(`${url2026}?cid=current&amp;version=2`, 'Feiertagsverlegungen 2026')}</p>`,
    'C',
    'V',
    CHG,
  );
  f(
    'onlyVersion',
    substituted(link(`${url2026}?version=2`, 'Feiertagsverlegungen 2026')),
    'C',
    'V',
    CHG,
  );
  f(
    'bareWritten',
    `${paragraph}<p>Ab sofort: feiertagsverlegungen-2026-neu.jpg</p>`,
    'C',
    'V',
    CHG,
  );
  f('addressOnly', substituted(`<strong>${url2026}</strong>`), 'C', 'V', INC, 'r6 C4');
  f(
    'dataOnly',
    substituted(`<a title="${url2026}" data-href="${url2026}">Feiertagsverlegungen 2026</a>`),
    'C',
    'V',
    INC,
    'r6 C4',
  );
  f(
    'widgetOnly',
    `${without}<div data-configuration="${url2026}">${link(url2026, 'Tabelle').replace('<a ', '<a hidden ')}</div>`,
    'C',
    'V',
    INC,
    'r6 C4',
  );
  f('embedImg', substituted(`<img src="${path}">`), 'C', 'V', CHG);
  f('embedIframe', substituted(`<iframe src="${url2026}"></iframe>`), 'C', 'V', CHG);
  f('embedObject', substituted(`<object data="${url2026}"></object>`), 'C', 'V', CHG);
  f('embedEmbed', substituted(`<embed src="${url2026}">`), 'C', 'V', CHG);
  f('imageConflict', `${paragraph}<figure><img src="${other}"></figure>`, 'C', 'V', CHG);
  f('cancelPlain', cancel('entfällt'), 'C', 'V', CHG);
  f('cancelBold', cancel('<strong>entfällt</strong>'), 'C', 'V', CHG);
  f('cancelNoLink', cancel('<a>entfällt</a>'), 'C', 'V', CHG);
  f('harmless', cancel('(Biotonne)'), 'C', 'V', CHG);
  f('incomplete', paragraph.replace('Abfuhr Braune Tonne', 'Abfuhr'), 'C', 'V', INC);
  f('split', paragraph.replace('Abfuhr Braune Tonne', 'Abfuhr<br>Braune Tonne'), 'C', 'V', CHG);
  f(
    'splitConflict',
    `${nestedText}<p>in <b>ge<em>ra</em>den</b> Kalender<wbr>wochen:<br/>Abfuhr Grauen Tonne</p>`,
    'C',
    'V',
    CON,
  );
  f(
    'splitRestate',
    `${paragraph}<p>in geraden Kalenderwochen: Abfuhr</p><p>Braune Tonne</p>`,
    'C',
    'V',
    CHG,
  );
  f('unrecognizedColon-later', `${paragraph}<h3>${intro27}:</h3>${odd27}`, 'V', 'C', AMB);
  f('known-later', `${paragraph}<p>Grundsätzlich gilt für 2027:</p>${odd27}`, 'V', 'C', CON);
  f('yearHeadingSame-later', `${paragraph}<h3>Korrektur für 2027</h3>${both}`, 'C', 'C', AMB);
  f(
    'neutralCombo-later',
    `${nestedText.replace('Abfuhr Braune Tonne', `Abfuhr Braune Tonne<br>${colon}`)}<section>${archive}${duplicate}</section>`,
    // v9: the note sits inside the 2026 publication: 2026 withheld, 2027 untouched.
    'C',
    'V',
    SUR,
  );
  w('preRule', main(both), 'C', 'C', AMB);
  w('preYearless', main(yearless), 'C', 'C', AMB);
  w('preNamed', main(dateKey), 'C', 'V', CHG);
  w('preArchive', main(archive2), 'V', 'V', SUR);
  w('preNote', main(`<p>${officialNote}</p>`), 'V', 'V', SUR);
  w('preNav', main(`<nav>${archive}</nav>`), 'V', 'V', SUR);
  w('after27', raw.replace(otherP, `${otherP}<p>${newURL}</p>`), 'C', 'V', CHG);
  w(
    'reverseCombined',
    `<main><article>${otherP}</article><section>${nestedText}${archive}${duplicate}</section></main>`,
    'V',
    'V',
    EQ,
  );
  w(
    'reverseBad',
    `<main><article>${otherP}</article><section>${nestedText}${archive}${duplicate}${newURL}</section></main>`,
    'C',
    'V',
    CHG,
  );
  w('archiveSingle', main(archive), 'V', 'V', SUR);
  w('archiveNav', `<main><nav>${archive2}</nav>${paragraph}${otherP}</main>`, 'V', 'V', SUR);
  w('archiveBetween-later', flow(paragraph + archive2), 'V', 'V', SUR);
  w(
    'archiveRealYears',
    `<main>${paragraph}${link('/downloads/feiertagsverlegungen-2026-2027.pdf', 'Feiertagsverlegungen 2026/2027')}${otherP}</main>`,
    'C',
    'C',
    AMB,
  );
  f('rulePieces', rulePieces, 'V', 'V', EQ);
  f(
    'asideMention-later',
    chromeSwitch('aside').replace('Gilt für 2027:', 'Hinweis für 2027:'),
    'V',
    'V',
    SUR,
  );
  f(
    'asideHeadingLink',
    `${paragraph}<aside><h3>Feiertagsverlegungen 2026</h3><p>Die bisherige Tabelle wird ersetzt. ${link('/downloads/feiertagsverlegungen-neu.pdf', 'Neue Feiertagsverlegungen 2026')}</p></aside>`,
    'C',
    'V',
    CHG,
  );
  f('introAsideCtrl-later', `${paragraph}<aside><p>${intro27}</p></aside>${odd27}`, 'V', 'V', SUR);
  f('introColHeading-later', `${paragraph}<h3>Korrektur für 2027:</h3>${odd27}`, 'V', 'C', AMB);
  f('noColon26', `${paragraph}<h3>Ab 2026 gilt folgende Regelung</h3>${both}`, 'C', 'V', CON);
  f('archiveCurrent', `${paragraph}<p>Abfallratgeber 2027 (Sperrmüll)</p>`, 'V', 'V', SUR);
  f(
    'underArticle',
    `<article>${paragraph}<div><p>${replacement}</p></div></article>`,
    'C',
    'V',
    CHG,
  );
  f('negatedInline', cancel('<em>entfällt</em>'), 'C', 'V', CHG);
  f('sameRule', `${paragraph}<p>${even}</p>`, 'V', 'V', EQ);
  f('noAnchor', without, 'C', 'V', INC);
  f(
    'hiddenMeta',
    substituted(`<span title="${url2026}"><a hidden href="${url2026}">Tabelle</a></span>`),
    'C',
    'V',
    INC,
  );
  f('altArchive', `${paragraph}<p>Hinweis zu 2027: Ratgeber im Rathaus</p>`, 'V', 'V', SUR);
  f('nestedRuleValid', nestedText, 'V', 'V', EQ);
  f(
    'bodyTable',
    `${paragraph}<aside>${link('/downloads/feiertagsverlegungen-neu.pdf', 'Neue Feiertagsverlegungen 2026')}</aside>`,
    'C',
    'V',
    CHG,
  );
  f('articleChrome', `${paragraph}<nav><a href="/hilfe/">Hilfe</a>${archive}</nav>`, 'V', 'V', SUR);
  f(
    'spacedAnchor',
    `${paragraph}<p>Neu: ${link(replacementPath, '<span>Feiertagsverle<wbr>gungen</span> 2026')}</p>`,
    'C',
    'V',
    CHG,
  );
  f('otherFile', paragraph + card('Aktualisierter Abfuhrplan 2026'), 'C', 'V', CHG);
  f('datePlain', cancel('entfällt am 26.12.'), 'C', 'V', CHG);
  f('dateBold', cancel('<strong>entfällt am 26.12.</strong>'), 'C', 'V', CHG);
  f('dateNeutral', cancel('<a href="/presse/">Hinweis</a>'), 'C', 'V', CHG);
  f(
    'tableInside',
    `${paragraph}<p>Die bisherigen ${link(replacementPath, 'Feiertagsverlegungen 2026')} werden durch diese Tabelle ersetzt.</p>`,
    'C',
    'V',
    CHG,
  );
  f(
    'calendarOther',
    `${paragraph}<p>${link(replacementPath, 'Abfuhrplan für Sperrmüll 2026')}</p>`,
    'V',
    'V',
    SUR,
  );
  f(
    'cardSpanText',
    `${paragraph}<div>${link(replacementPath, '<span>Feiertagsverlegungen 2026</span>')}</div>`,
    'C',
    'V',
    CHG,
  );
  f(
    'noLinkSole',
    substituted(`<a data-url="${url2026}">Feiertagsverlegungen 2026</a>`),
    'C',
    'V',
    INC,
  );
  f(
    'areaLink',
    substituted(
      `<map name="termine"><area shape="default" href="${url2026}"></map><img usemap="#termine" src="plan.jpg">`,
    ),
    'C',
    'V',
    CHG,
  );
  f(
    'linkedGood',
    paragraph.replace('Abfuhr Braune Tonne', link('/presse/', 'Abfuhr Braune Tonne')),
    'C',
    'V',
    CHG,
  );

  // The situations the revision 8 task names, and the probes written while implementing it.
  f(
    'a rule corrected in place',
    paragraph.replace('Abfuhr Braune Tonne', 'Abfuhr Grauen Tonne'),
    'C',
    'V',
    CHG,
    'r8 situation',
  );
  w(
    'a 2028 section published below both',
    raw.replace(otherP, otherP + section2028),
    'V',
    'V',
    SUR,
    'r8 situation',
  );
  w(
    'only volatile identifiers changed',
    raw
      .replaceAll('?cid=3mpm.ivdzs', '?cid=zzzz.0000')
      .replaceAll('?cid=3t36.jctj0', '?cid=yyyy.1111')
      .replaceAll('8cd44af5', '00000000'),
    'V',
    'V',
    EQ,
    'r8 situation',
  );
  w(
    'only attributes changed',
    raw
      .replaceAll(
        'class="paragraph callout secondary"',
        'class="paragraph callout primary" data-v="2"',
      )
      .replaceAll('data-file-type="image/jpeg"', 'data-file-type="image/png"'),
    'V',
    'V',
    EQ,
    'r8 situation',
  );
  f(
    'the rule in capitals',
    paragraph.replace('Abfuhr Braune Tonne', 'ABFUHR BRAUNE TONNE'),
    'V',
    'V',
    EQ,
    'r8 probe',
  );
  // The link keeps its own markup: a paragraph closed inside an anchor makes the parser split the link.
  f(
    'every line break a paragraph of its own',
    paragraph.replace(pinned, '@@').replaceAll('<br/>', '</p><p>').replace('@@', pinned),
    'V',
    'V',
    EQ,
    'r8 situation',
  );
  f(
    'empty paragraphs and spaces around it',
    `<p><br/></p>${paragraph}<p>&nbsp;</p><p><br/><br/></p>`,
    'V',
    'V',
    EQ,
    'r8 situation',
  );
  f(
    'the link label cancelled',
    paragraph.replace('Feiertagsverlegungen 2026 </a>', 'Feiertagsverlegungen 2026 – entfällt</a>'),
    'C',
    'V',
    CHG,
    'r8 probe',
  );
  f(
    'a correction in a details element',
    `${paragraph}<details><summary>Hinweis</summary><p>in geraden Kalenderwochen: Abfuhr Grauen Tonne</p></details>`,
    'C',
    'V',
    CON,
    'r8 probe',
  );
  f(
    'a look-alike letter in the rule',
    paragraph.replace('Abfuhr Braune Tonne', 'Abfuhr Braune T\u043enne'),
    'C',
    'V',
    CHG,
    'r8 probe',
  );
  f(
    'the help number changed',
    paragraph.replace('129-4545', '129-9999'),
    'C',
    'V',
    CHG,
    'r8 probe',
  );
  f(
    'the scope note narrowed',
    paragraph.replace(NOTE, '(gelten nur für die Graue Tonne)'),
    'C',
    'V',
    CHG,
    'r8 probe',
  );
  f(
    'an undated reversal before the callout',
    `<p>Achtung: ab sofort gilt die umgekehrte Reihenfolge.</p>${paragraph}`,
    'C',
    'V',
    CHG,
    'r8 probe',
  );
  f(
    'an undated reversal after the callout',
    `${paragraph}<p>Achtung: ab sofort gilt die umgekehrte Reihenfolge.</p>`,
    'C',
    'V',
    CHG,
    'r8 probe',
  );
  f(
    'a dated change of rhythm',
    `${paragraph}<p>Der Leerungsrhythmus 2026 wurde angepasst.</p>`,
    'C',
    'V',
    CHG,
    'r8 probe',
  );
  f(
    'a calendar-week table after the callout',
    `${paragraph}<table><tr><td>gerade KW</td><td>Graue Tonne</td></tr></table>`,
    'C',
    'V',
    CON,
    'r8 probe',
  );
  w(
    'a calendar-week table in the 2027 section',
    raw.replace(otherP, `${otherP}<table><tr><td>KW 1</td><td>Biotonne</td></tr></table>`),
    'V',
    'C',
    CON,
    'r8 probe',
  );
  w(
    'the 2027 typo corrected in its intro',
    raw.replace('Feiertage 202 bei', 'Feiertage 2027 bei'),
    'V',
    'V',
    SUR,
    'r8 probe',
  );
  w(
    'the sections in the opposite order',
    page(sectionHead(2027) + CALLOUT_2027, sectionHead(2026) + CALLOUT_2026),
    'V',
    'V',
    EQ,
    'r8 probe',
  );
  w(
    'a correction for 2026 published under 2027',
    raw.replace(
      otherP,
      `${otherP}<p>Berichtigung 2026: in geraden Kalenderwochen: Abfuhr Grauen Tonne</p>`,
    ),
    'C',
    'V',
    CON,
    'r8 probe',
  );
  f(
    'formatting, an archive and a restated link combined',
    paragraph.replaceAll('Kalenderwochen', 'Kalender<wbr>wo<em>chen</em>') +
      `<p>Archiv: ${link('/downloads/feiertagsverlegungen-2024.pdf', 'Feiertagsverlegungen 2024')}</p><p>${link(`${url2026}?cid=x#top`, 'Feiertagsverlegungen 2026')}</p>`,
    'V',
    'V',
    EQ,
    'r8 probe',
  );

  const mark = (verdict: Verdict): Mark => (verdict === 'verified' ? 'V' : 'C');

  it.each(
    cases.map((entry) => [
      `[${entry.cls}] ${entry.label}${entry.finding ? ` (${entry.finding})` : ''}`,
      entry,
    ]),
  )('%s', (_name, entry) => {
    const { 2026: v2026, 2027: v2027 } = verdicts((entry as Case).html);

    expect([mark(v2026), mark(v2027)]).toEqual((entry as Case).expected);
  });

  it('covers every class of the acceptance corpus', () => {
    expect(new Set(cases.map((entry) => entry.cls))).toEqual(
      new Set([U, EQ, SUR, CHG, CON, INC, AMB]),
    );
  });
});

/**
 * The revision 9 acceptance corpus: publication identity, boundaries and evidence ownership.
 *
 * The independent revision 8 review showed four ways the year-wide reading could still be wrong, each on
 * the operator's real page and each reaching both reminder clients:
 *
 * 1. an applicable cancellation inside the publication was discarded because it also named another year,
 *    a dated directory, or its own full date;
 * 2. a link kept only in an explicitly retired archive supplied the current table;
 * 3. two separately opened, incomplete publications for one year were combined into a complete one;
 * 4. an unrelated note naming the other year reassigned an approved line to that year.
 *
 * Each group below holds the reviewer's exact transformations (marked `r8 review`), applied to the
 * committed replica of the page, the controls that must keep verifying, and the invariants the revision
 * 9 task names (A to I). Expectations are written from the contract in ADR 0008 before any run.
 */
describe('the revision 9 acceptance corpus', () => {
  type Mark = 'V' | 'C';

  const raw = published();
  const run9 = (cases: readonly (readonly [string, string, Mark, Mark])[]) => {
    it.each(cases)('%s', (_name, html, e2026, e2027) => {
      const { 2026: v2026, 2027: v2027 } = verdicts(html);

      expect([v2026 === 'verified' ? 'V' : 'C', v2027 === 'verified' ? 'V' : 'C']).toEqual([
        e2026,
        e2027,
      ]);
    });
  };

  const EVEN_2027 = '<strong>in geraden Kalenderwochen: </strong>Abfuhr Grauen Tonne';
  /** The 2026 callout with a line inserted directly between the even and odd statements. */
  const betweenHalves = (line: string) =>
    published({
      callout2026: CALLOUT_2026.replace(`${EVEN_2026}<br/>`, `${EVEN_2026}<br/>${line}`),
    });
  /** The page with content added to the site footer, immediately before `</footer>`. */
  const inFooter = (html: string, addition: string) =>
    html.replace('</footer>', `${addition}</footer>`);
  /** The 2026 callout without its table link. */
  const UNLINKED_2026 = CALLOUT_2026.replace(LINK_2026, '');
  const ROOT_TABLE_2026 = new URL(TABLE_2026).pathname;
  const retired = (heading: string, target: string) =>
    `<section><h3>${heading}</h3><p><a href="${target}">Feiertagsverlegungen 2026</a></p></section>`;
  /** One callout per call, opened by its own introduction, holding exactly the parts given. */
  const callout = (...parts: readonly string[]) =>
    `<p class="paragraph callout secondary">${['Grundsätzlich gilt für 2026:', ...parts].join('<br/>')}</p>`;

  describe('1. an applicable cancellation is never discarded before comparison', () => {
    run9([
      // Reproduction A: a comparison year inside the publication.
      [
        'r8 review A: "Anders als 2025" between the halves',
        betweenHalves('Anders als 2025 entfällt die Leerung am 26.12.<br>'),
        'C',
        'V',
      ],
      [
        'r8 review A: the same sentence as a paragraph of its own between the halves',
        published({
          callout2026: CALLOUT_2026.replace(
            `${EVEN_2026}<br/>`,
            `${EVEN_2026}</p><p class="paragraph">Anders als 2025 entfällt die Leerung am 26.12.</p><p class="paragraph callout secondary">`,
          ),
        }),
        'C',
        'V',
      ],
      [
        'r8 review A: the comparison year emphasised',
        betweenHalves('Anders als <em>2025</em> entfällt die Leerung am 26.12.<br>'),
        'C',
        'V',
      ],
      [
        'r8 review A control: without the comparison year',
        betweenHalves('Entfällt die Leerung am 26.12.<br>'),
        'C',
        'V',
      ],
      [
        'r8 review A control: "wie schon im Vorjahr"',
        betweenHalves('Wie schon im Vorjahr entfällt die Leerung am 26.12.<br>'),
        'C',
        'V',
      ],
      // Reproduction B: a replacement whose address names another year.
      [
        'r8 review B: a replacement in a dated upload directory',
        betweenHalves(
          'Die bisherige Tabelle wird ersetzt: <a href="/downloads/2025/feiertagsverlegungen-neu.pdf">Neue Feiertagsverlegungen</a><br>',
        ),
        'C',
        'V',
      ],
      [
        'r8 review B control: the same replacement without the directory year',
        betweenHalves(
          'Die bisherige Tabelle wird ersetzt: <a href="/downloads/feiertagsverlegungen-neu.pdf">Neue Feiertagsverlegungen</a><br>',
        ),
        'C',
        'V',
      ],
      // Reproduction C: the applicable date written in full, in the publication's own paragraph.
      [
        'r8 review C: "Am 26.12.2026 fällt die Abholung aus." before the closing tag',
        appendedInside('Am 26.12.2026 fällt die Abholung aus.'),
        'C',
        'V',
      ],
      [
        'r8 review C control: the same without the year',
        appendedInside('Am 26.12. fällt die Abholung aus.'),
        'C',
        'V',
      ],
      [
        'r8 review C control: the full date between the halves',
        betweenHalves('Am 26.12.2026 fällt die Abholung aus.<br>'),
        'C',
        'V',
      ],
      [
        'r8 review C: "Am 04.01.2027 fällt die Abholung aus." inside the 2027 callout',
        published({
          callout2027: CALLOUT_2027.replace(
            / <\/p>$/u,
            ' <br/>Am 04.01.2027 fällt die Abholung aus.</p>',
          ),
        }),
        'V',
        'C',
      ],
      [
        'a cancellation naming the other edition year, inside the 2026 publication',
        betweenHalves('Anders als 2027 entfällt die Leerung am 26.12.<br>'),
        'C',
        'C',
      ],
      // The distinctions the task names, outside the publication.
      [
        'an unrelated stream cancelled, after the publication',
        after2026('<p class="paragraph">Am 26.12.2026 entfällt die Sperrmüllsammlung.</p>'),
        'V',
        'V',
      ],
      [
        'a historical cancellation, after the publication',
        after2026('<p class="paragraph">Am 26.12.2025 entfiel die Leerung.</p>'),
        'V',
        'V',
      ],
      [
        'an independent announcement, after the publication',
        after2026('<p class="paragraph">Das Kundenbüro bleibt am 24.12.2026 geschlossen.</p>'),
        'V',
        'V',
      ],
      [
        'a correction for both years, after both publications',
        published({
          callout2027: `${CALLOUT_2027}<p class="paragraph">Achtung: Für 2026 und 2027 gelten geänderte Abfuhrtage.</p>`,
        }),
        'C',
        'C',
      ],
      [
        'an applicable dated cancellation in a paragraph of its own, after the publication',
        after2026('<p class="paragraph">Am 26.12.2026 entfällt die Leerung der Biotonne.</p>'),
        'C',
        'V',
      ],
      [
        'an unrelated stream mentioned inside the publication is still an unapproved insertion',
        betweenHalves('Sperrmüll nur nach Anmeldung.<br>'),
        'C',
        'V',
      ],
    ]);
  });

  describe('2. only current publication authority establishes the table', () => {
    const footerArchive = inFooter(
      published({ callout2026: UNLINKED_2026 }),
      retired('Archiv – nicht mehr gültig', ROOT_TABLE_2026),
    );

    run9([
      [
        'r8 review: the only copy kept under "Archiv – nicht mehr gültig" in the footer',
        footerArchive,
        'C',
        'V',
      ],
      [
        'r8 review: the same with the original absolute anchor',
        inFooter(
          published({ callout2026: UNLINKED_2026 }),
          `<section><h3>Archiv – nicht mehr gültig</h3><p>${LINK_2026}</p></section>`,
        ),
        'C',
        'V',
      ],
      [
        'r8 review: the same under "Archiv (außer Kraft)"',
        inFooter(
          published({ callout2026: UNLINKED_2026 }),
          retired('Archiv (außer Kraft)', ROOT_TABLE_2026),
        ),
        'C',
        'V',
      ],
      [
        'r8 review control: the anchor removed and nowhere else',
        published({ callout2026: UNLINKED_2026 }),
        'C',
        'V',
      ],
      [
        'r8 review control: the only copy in an ordinary shared downloads list',
        inFooter(published({ callout2026: UNLINKED_2026 }), retired('Downloads', ROOT_TABLE_2026)),
        'V',
        'V',
      ],
      [
        'r8 review: a retired 2026 file labelled "Archiv:" beside the current publication',
        inFooter(
          raw,
          '<p>Archiv: <a href="/downloads/feiertagsverlegungen-2026-alt.pdf">Feiertagsverlegungen 2026</a> (nicht mehr gültig)</p>',
        ),
        'V',
        'V',
      ],
      [
        'r8 review: a retired 2026 file under the retirement heading beside the current publication',
        inFooter(
          raw,
          retired('Archiv – nicht mehr gültig', '/downloads/feiertagsverlegungen-2026-alt.pdf'),
        ),
        'V',
        'V',
      ],
      [
        'r8 review control: a 2023 file in the footer archive',
        inFooter(
          raw,
          '<p>Archiv: <a href="/downloads/feiertagsverlegungen-2023.pdf">Feiertagsverlegungen 2023</a> (nicht mehr gültig)</p>',
        ),
        'V',
        'V',
      ],
      [
        'an unqualified competing 2026 file in the footer still withholds',
        inFooter(
          raw,
          '<p><a href="/downloads/feiertagsverlegungen-2026-alt.pdf">Feiertagsverlegungen 2026</a></p>',
        ),
        'C',
        'V',
      ],
      [
        'the approved file also kept in an archive beside the current publication',
        inFooter(raw, retired('Archiv', ROOT_TABLE_2026)),
        'V',
        'V',
      ],
      [
        'a historical and a current document for the same year in the section',
        after2026(
          '<h3>Archiv</h3><p class="paragraph"><a href="/downloads/feiertagsverlegungen-2026-erste-fassung.pdf">Feiertagsverlegungen 2026 (erste Fassung)</a></p>',
        ),
        'V',
        'V',
      ],
      [
        'an explicitly superseded document listed as archive',
        after2026(
          '<p class="paragraph">Archiv: <a href="/downloads/feiertagsverlegungen-2026-v1.pdf">Feiertagsverlegungen 2026 (ersetzt)</a></p>',
        ),
        'V',
        'V',
      ],
      [
        'equivalent duplicated current references',
        after2026(`<p class="paragraph">${anchor(TABLE_2026, 2026, 'zz.1')}</p>`),
        'V',
        'V',
      ],
      [
        'conflicting current references',
        after2026(
          '<p class="paragraph"><a href="/downloads/feiertagsverlegungen-2026-v2.pdf">Feiertagsverlegungen 2026</a></p>',
        ),
        'C',
        'V',
      ],
      [
        'an "Archiv:" line inside the publication still counts',
        appendedInside(
          'Archiv: <a href="/downloads/feiertagsverlegungen-2026-alt.pdf">Feiertagsverlegungen 2026</a>',
        ),
        'C',
        'V',
      ],
      [
        'an archive heading never retires the next year’s publication',
        published({
          callout2026: `${CALLOUT_2026}<h3>Archiv</h3><p class="paragraph"><a href="/downloads/feiertagsverlegungen-2024.pdf">Feiertagsverlegungen 2024</a></p>`,
        }),
        'V',
        'V',
      ],
      [
        'combined: a cancellation inside, and the approved link only in an archive',
        inFooter(
          published({
            callout2026: UNLINKED_2026.replace(
              `${EVEN_2026}<br/>`,
              `${EVEN_2026}<br/>Am 26.12. entfällt die Leerung.<br/>`,
            ),
          }),
          retired('Archiv', ROOT_TABLE_2026),
        ),
        'C',
        'V',
      ],
      [
        'combined: an incomplete current publication and a complete archived one',
        inFooter(
          published({ callout2026: CALLOUT_2026.replace(`${ODD_2026}<br/>`, '') }),
          `<section><h3>Archiv</h3>${CALLOUT_2026}</section>`,
        ),
        'C',
        'V',
      ],
      [
        'E: the only current link removed while an archive in the section keeps it',
        published({
          callout2026: `${UNLINKED_2026}<h3>Archiv</h3><p class="paragraph">${LINK_2026}</p>`,
        }),
        'C',
        'V',
      ],
    ]);
  });

  describe('3. a publication is complete on its own, or not at all', () => {
    run9([
      [
        'r8 review: two callouts, one half each, each with the table',
        published({ callout2026: callout(EVEN_2026, LINK_2026) + callout(ODD_2026, LINK_2026) }),
        'C',
        'V',
      ],
      [
        'B: the same in reversed order',
        published({ callout2026: callout(ODD_2026, LINK_2026) + callout(EVEN_2026, LINK_2026) }),
        'C',
        'V',
      ],
      [
        'the rule in one callout, the table in another',
        published({ callout2026: callout(EVEN_2026, ODD_2026) + callout(LINK_2026) }),
        'C',
        'V',
      ],
      [
        'the table in one callout, the rule in another',
        published({ callout2026: callout(LINK_2026) + callout(EVEN_2026, ODD_2026) }),
        'C',
        'V',
      ],
      [
        'one half each, the table in a shared list below',
        published({
          callout2026: `${callout(EVEN_2026)}${callout(ODD_2026)}<p class="paragraph">${LINK_2026}</p>`,
        }),
        'C',
        'V',
      ],
      [
        'r8 review: a complete callout, then a reopened partial one',
        published({ callout2026: CALLOUT_2026 + callout(EVEN_2026, LINK_2026) }),
        'C',
        'V',
      ],
      [
        'a reopened partial callout, then a complete one',
        published({ callout2026: callout(ODD_2026, LINK_2026) + CALLOUT_2026 }),
        'C',
        'V',
      ],
      [
        'r8 review control: two complete copies',
        published({ callout2026: CALLOUT_2026 + callout(EVEN_2026, ODD_2026, LINK_2026) }),
        'V',
        'V',
      ],
      [
        'r8 review control (G): one opener and ordinary continuation paragraphs',
        published({
          callout2026: `<p class="paragraph callout secondary">${LEAD}<br/><br/>Grundsätzlich gilt für 2026:</p><p class="paragraph">${EVEN_2026}</p><p class="paragraph">${ODD_2026}</p><p class="paragraph">${LINK_2026}${NOTE}</p>`,
        }),
        'V',
        'V',
      ],
      [
        'G and H: continuation paragraphs with nested formatting',
        published({
          callout2026: `<div class="callout"><p>Grundsätzlich <em>gilt</em> für 2026:</p><div><p><b>${EVEN_2026}</b></p><p>${ODD_2026.replace('Grauen', 'Gr<wbr>auen')}</p></div><p>${LINK_2026}</p></div>`,
        }),
        'V',
        'V',
      ],
      [
        'a complete publication and an unrelated archive',
        after2026(
          '<h3>Archiv</h3><p class="paragraph"><a href="/downloads/feiertagsverlegungen-2023.pdf">Feiertagsverlegungen 2023</a></p>',
        ),
        'V',
        'V',
      ],
      [
        'a complete publication and an applicable conflicting correction',
        after2026(
          '<p class="paragraph">Berichtigung: in geraden Kalenderwochen: Abfuhr Grauen Tonne</p>',
        ),
        'C',
        'V',
      ],
      [
        'the revision 7 assertion restored: one half each, no table in either',
        published({ callout2026: callout(EVEN_2026) + callout(ODD_2026) }),
        'C',
        'V',
      ],
      [
        'F: two partial 2026 callouts with the sections reordered and reformatted',
        page(
          sectionHead(2027) + CALLOUT_2027,
          sectionHead(2026) +
            callout(`<em>${ODD_2026}</em>`, LINK_2026) +
            callout(EVEN_2026.replace('Kalenderwochen', 'Kalender&shy;wochen'), LINK_2026),
        ),
        'C',
        'V',
      ],
      [
        'F: two complete copies with the sections reordered and reformatted',
        page(
          sectionHead(2027) + CALLOUT_2027,
          sectionHead(2026) + callout(EVEN_2026, `<em>${ODD_2026}</em>`, LINK_2026) + CALLOUT_2026,
        ),
        'V',
        'V',
      ],
      [
        'a partial 2027 callout does not borrow from the complete 2026 one',
        published({ callout2027: CALLOUT_2027.replace(`${EVEN_2027}<br/>`, '') }),
        'V',
        'C',
      ],
    ]);
  });

  describe('4. a year mention alone changes no attribution', () => {
    run9([
      [
        'r8 review: "Der neue Sperrmüllkalender gilt für 2027" between the 2026 halves',
        betweenHalves('Der neue Sperrmüllkalender gilt für 2027<br>'),
        'C',
        'V',
      ],
      [
        'r8 review: a bulky-waste link naming 2027 between the 2026 halves as paragraphs',
        published({
          callout2026: CALLOUT_2026.replace(
            `${EVEN_2026}<br/>`,
            `${EVEN_2026}</p><p><a href="/downloads/sperrmuell-2027.pdf">Sperrmüll 2027</a></p><p class="paragraph callout secondary">`,
          ),
        }),
        'C',
        'V',
      ],
      [
        'r8 review control: the note after the complete publication',
        after2026('<p class="paragraph">Der neue Sperrmüllkalender gilt für 2027</p>'),
        'V',
        'V',
      ],
      [
        'r8 review control: the link in an aside',
        raw.replace(
          '</ul></aside>',
          '<li><a href="/downloads/sperrmuell-2027.pdf">Sperrmüll 2027</a></li></ul></aside>',
        ),
        'V',
        'V',
      ],
      [
        'D: a historical explanation after the publication',
        after2026('<p class="paragraph">Seit 2025 gilt dieser Rhythmus</p>'),
        'V',
        'V',
      ],
      [
        'D: an unrelated date in the 2027 section',
        published({
          callout2027: `${CALLOUT_2027}<p class="paragraph">Die Wertstoffhöfe sind am 31.12.2026 geschlossen</p>`,
        }),
        'V',
        'V',
      ],
      [
        'D: navigation naming both years',
        raw.replace(
          '</ol></nav>',
          '<li><a href="/2026/">Termine 2026</a></li><li><a href="/2027/">Termine 2027</a></li></ol></nav>',
        ),
        'V',
        'V',
      ],
      [
        'D: explanatory prose naming 2027 between the sections',
        after2026('<p class="paragraph">Die Abfuhrpläne für 2027 finden Sie weiter unten</p>'),
        'V',
        'V',
      ],
      [
        'combined: an unrelated mention, then a legitimate correction for 2027',
        published({
          callout2027: `${CALLOUT_2027}<p class="paragraph">Der neue Sperrmüllkalender gilt für 2027</p><p class="paragraph">Korrektur für 2027: in geraden Kalenderwochen: Abfuhr Braune Tonne</p>`,
        }),
        'V',
        'C',
      ],
      [
        'a correction introduced by a line naming 2027 still reaches 2027',
        after2026(
          '<p class="paragraph">Korrektur für 2027<br/>in geraden Kalenderwochen: Abfuhr Braune Tonne</p>',
        ),
        'V',
        'C',
      ],
      [
        'I: a 2027 cancellation inside its callout leaves 2026 alone',
        published({
          callout2027: CALLOUT_2027.replace(
            `${EVEN_2027}<br/>`,
            `${EVEN_2027}<br/>Diese Regel entfällt.<br/>`,
          ),
        }),
        'V',
        'C',
      ],
    ]);
  });

  describe('5. the implementation self-check: variations of the four causes', () => {
    run9([
      [
        'a rule printed before a bare introduction does not verify',
        published({
          callout2026: `<p class="paragraph">${EVEN_2026}<br/>${ODD_2026}<br/>${LINK_2026}</p><p class="paragraph">Grundsätzlich gilt für 2026:</p>`,
        }),
        'C',
        'V',
      ],
      [
        'the only copy under a retirement heading without the word Archiv',
        published({
          callout2026: `${UNLINKED_2026}<h3>Frühere Fassungen</h3><p class="paragraph">${LINK_2026}</p>`,
        }),
        'C',
        'V',
      ],
      [
        'the only copy marked "(nicht mehr gültig)" in a current list',
        inFooter(
          published({ callout2026: UNLINKED_2026 }),
          `<p>${LINK_2026} (nicht mehr gültig)</p>`,
        ),
        'C',
        'V',
      ],
      [
        'a cancellation in an aside between the halves',
        published({
          callout2026: CALLOUT_2026.replace(
            `${EVEN_2026}<br/>`,
            `${EVEN_2026}</p><aside><p>Am 26.12. entfällt die Leerung.</p></aside><p class="paragraph callout secondary">`,
          ),
        }),
        'C',
        'V',
      ],
      [
        'a second, complete publication stating the opposite rule',
        published({
          callout2026:
            CALLOUT_2026 +
            callout(
              '<strong>in geraden Kalenderwochen: </strong>Abfuhr Grauen Tonne',
              '<strong>in ungeraden Kalenderwochen:</strong> Abfuhr der Braunen Tonne',
              LINK_2026,
            ),
        }),
        'C',
        'V',
      ],
      ['"Ab 2027:" between the 2026 halves', betweenHalves('Ab 2027:<br/>'), 'C', 'C'],
      [
        'an introduction cannot close the governing archive heading (revision 10)',
        published({
          callout2026: `<h3>Archiv</h3><p class="paragraph"><a href="/downloads/feiertagsverlegungen-2024.pdf">Feiertagsverlegungen 2024</a></p>${CALLOUT_2026}`,
        }),
        'C',
        'V',
      ],
      [
        'an older 2026 publication kept in the footer archive',
        inFooter(
          raw,
          `<section><h3>Archiv</h3>${CALLOUT_2026.replace('Abfuhr Braune Tonne', 'Abfuhr Grauen Tonne')}</section>`,
        ),
        'V',
        'V',
      ],
      [
        'a historical copy cannot contradict a current publication (revision 10)',
        after2026(
          `<h3>Archiv</h3>${CALLOUT_2026.replace('Abfuhr Braune Tonne', 'Abfuhr Grauen Tonne')}`,
        ),
        'V',
        'V',
      ],
      [
        'a correction under an archive heading is not read as current',
        after2026(
          '<h3>Archiv</h3><p class="paragraph">Korrektur 2024: in geraden Kalenderwochen: Abfuhr Grauen Tonne</p>',
        ),
        'V',
        'V',
      ],
      [
        'an incomplete restatement is withheld even when a lead-in wraps the complete one',
        published({
          callout2026: `<section><p>Grundsätzlich gilt für 2026:</p>${CALLOUT_2026}${callout(EVEN_2026)}</section>`,
        }),
        'C',
        'V',
      ],
      [
        'a lead-in above the complete publication is not a second one',
        published({
          callout2026: `<section><p>Grundsätzlich gilt für 2026:</p>${CALLOUT_2026}</section>`,
        }),
        'V',
        'V',
      ],
      [
        // The table is the year's evidence: listed once under its own label, it serves its year.
        'the 2027 table, labelled 2027, listed after the 2026 publication serves 2027',
        published({
          callout2026: CALLOUT_2026.replace(
            `${NOTE}<br/></p>`,
            `${NOTE}<br/></p><p class="paragraph">${anchor(TABLE_2027, 2027, 'a.b')}</p>`,
          ),
          callout2027: CALLOUT_2027.replace(/<a [^>]*>.*?<\/a>/su, ''),
        }),
        'V',
        'V',
      ],
    ]);
  });
});

/**
 * The page answered nothing, or the approval itself was edited: the two ways a verdict is reached without
 * reading a publication at all.
 */
describe('evidence that is unavailable or no longer the approved evidence', () => {
  it('reports an edition unverified, not changed, when there is no page to read', () => {
    expect(checksForEdition({ source: SOURCE_2026, tableBody: null, page: null })).toEqual({
      table: 'unverified',
      parityRule: 'unverified',
      tableLink: 'unverified',
    });
  });

  it('tells two readings apart that differ only in a competing document’s address', () => {
    // The independent revision 8 review's follow-up: the observed digest a future refresh compares must
    // carry each unaccounted reference's identity, not only the words of its line.
    const observed = (version: string) =>
      readPublications(
        after2026(
          `<p><a href="/downloads/feiertagsverlegungen-2026.pdf?v=${version}">Feiertagsverlegungen 2026</a></p>`,
        ),
        KOBLENZ_EDITION_SOURCES,
      ).get(SOURCE_2026.editionId)?.observedDigest;

    expect(observed('3')).not.toBe(observed('4'));
  });

  it('withholds an edition whose approved text was edited without its pinned digest', () => {
    const edited = {
      ...SOURCE_2026,
      publication: {
        ...SOURCE_2026.publication,
        oddWeeks: 'in ungeraden Kalenderwochen: Abfuhr Braune Tonne',
      },
    };
    const reading =
      readPublications(published(), [edited, SOURCE_2027]).get(edited.editionId) ?? null;

    expect(checksForEdition({ source: edited, tableBody: null, page: reading })).toMatchObject({
      parityRule: 'changed',
      tableLink: 'changed',
    });
  });
});

describe('publication ownership through CMS changes (revision 10)', () => {
  const opening = SOURCE_2026.publication.opener;
  const table = `<a href="${new URL(TABLE_2026).pathname}">Feiertagsverlegungen 2026</a>`;
  const callout = (body: string, separator = '<br>') =>
    `<p class="paragraph callout">${opening}${separator}${body}<br>${table}</p>`;
  const full = callout(`${EVEN_2026}<br>${ODD_2026}`);
  const archived = (body: string) =>
    `<section><h3>Archiv – nicht mehr gültig</h3>${body}</section>`;
  const withdrawn = 'Die oben genannten Termine sind hinfällig.';
  const office = 'Siehe <a href="/info/2027">Öffnungszeiten des Kundenbüros</a>';
  const beforeOdd = (text: string) => with2026(ODD_2026, `${text}<br>${ODD_2026}`);

  it('counts the cancellation below the January paragraph against January alone', () => {
    const html = published({
      callout2027: `${CALLOUT_2027}<p>Am 04.01.2027 fällt die Abholung aus.</p>`,
    });
    expect(verdicts(html)).toEqual(ONLY_2026);
    expect(
      readPublications(html, KOBLENZ_EDITION_SOURCES).get(SOURCE_2027.editionId),
    ).toMatchObject({
      missing: [],
      unaccounted: [{ years: [2027], checks: ['parityRule'] }],
    });
  });

  it.each([
    withdrawn,
    'Die oben genannten Termine sind hinfällig. Am 26.12.2026 fällt die Abholung aus.',
    'Anders als 2025 entfällt die Leerung am 26.12.',
    'Die bisherige Tabelle wird ersetzt: <a href="/downloads/2025/feiertagsverlegungen-neu.pdf">Neue Feiertagsverlegungen</a>',
    'Die oben verlinkte Fassung ist hinfällig. Es gilt nur noch <a href="/neu.pdf">dieser Plan</a>.',
    'Die Angaben oben wurden zurückgezogen.',
  ])('accounts for attached text across block boundaries: %s', (notice) => {
    for (const body of [
      `${full}<p>${notice}</p>`,
      `<article>${full}<p class="callout alert"><strong>${notice}</strong></p></article>`,
      `<div class="callout"><p>${opening}</p><p>${EVEN_2026}</p><p>${ODD_2026}</p><p>${table}</p><div>${notice}</div></div>`,
      `<article>${full}<footer><p>${notice}</p></footer></article>`,
    ]) {
      expect(verdicts(published({ callout2026: body })), body).toEqual(ONLY_2027);
    }
  });

  it('keeps an intervening notice even in an aside', () => {
    expect(
      verdicts(
        published({
          callout2026: `<p>${opening}<br>${EVEN_2026}</p><aside><p>${withdrawn}</p></aside><p>${ODD_2026}<br>${table}</p>`,
        }),
      ),
    ).toEqual(ONLY_2027);
  });

  it.each([
    archived(full),
    archived(`<h4>2026</h4>${full}`),
    archived(`<section><h4>2026</h4><div>${full}</div></section>`),
    `<section><h3>Frühere Fassungen</h3>${full}</section>`,
    `<section><h3>Archiv</h3><section><h4>Sammlung</h4></section>${full}</section>`,
  ])('never reads the sole historical publication as current (%#)', (copy) => {
    expect(verdicts(published({ callout2026: copy }))).toEqual(ONLY_2027);
    const unlinked = CALLOUT_2026.replace(LINK_2026, '');
    for (const pair of [copy + unlinked, unlinked + copy]) {
      const reading = readPublications(published({ callout2026: pair }), KOBLENZ_EDITION_SOURCES);
      expect(reading.get(SOURCE_2026.editionId)?.missing).toContain('table');
    }
  });

  it.each([
    '<p><strong>Archiv – nicht mehr gültig</strong><br>TABLE</p>',
    '<p>TABLE<br><em>nicht mehr gültig</em></p>',
    '<ul><li><p>Archiv</p><p>TABLE</p></li></ul>',
    '<ul><li><div>TABLE</div><div>außer Kraft</div></li></ul>',
    '<table><tr><td>TABLE</td><td>abgelaufen</td></tr></table>',
  ])('keeps the retirement qualifier with its whole entry (%#)', (entry) => {
    const footer = `<section>${entry.replace('TABLE', table)}</section></footer>`;
    const html = published({ callout2026: CALLOUT_2026.replace(LINK_2026, '') }).replace(
      '</footer>',
      footer,
    );
    expect(verdicts(html)).toEqual(ONLY_2027);
  });

  it('isolates both orders of archived conflict and current publication', () => {
    const old = archived(callout(CORRECTION));
    for (const body of [
      old + full,
      full + old,
      `<h3>Archiv</h3>${callout(CORRECTION)}<h3>Aktuell</h3>${full}`,
    ]) {
      expect(verdicts(published({ callout2026: body }))).toEqual(BOTH);
    }
    expect(verdicts(published({ callout2026: callout(EVEN_2026) + archived(full) }))).toEqual(
      ONLY_2027,
    );
    expect(verdicts(published({ callout2026: `${old + full}<p>${withdrawn}</p>` }))).toEqual(
      ONLY_2027,
    );
  });

  it.each([' ', '&nbsp;', '  \n ', '<br>', '</p><p>', '<br><span></span>'])(
    'separates every introduction from the preceding publication (%#)',
    (gap) => {
      for (const [first, second] of [
        [EVEN_2026, ODD_2026],
        [ODD_2026, EVEN_2026],
      ] as const) {
        const partial = callout(second, gap);
        const pair = callout(first) + partial;
        const wrapped = partial.replace(opening, `<strong>${opening}</strong>`);
        for (const body of [
          pair,
          `${pair.replaceAll(table, '')}<p>${table}</p>`,
          full + wrapped,
          wrapped + full,
        ]) {
          expect(verdicts(published({ callout2026: body })), body).toEqual(ONLY_2027);
        }
        expect(
          verdicts(published({ callout2026: full + callout(`${first}<br>${second}`, gap) })),
        ).toEqual(BOTH);
      }
    },
  );

  it('cannot merge two introductions and their halves on a single line', () => {
    const body = callout(`${EVEN_2026} ${opening} ${ODD_2026}`, ' ');
    expect(verdicts(published({ callout2026: body }))).toEqual(ONLY_2027);
  });

  it.each([
    office,
    office.replace('/2027', ''),
    `${office}.`,
    'Öffnungszeiten des Kundenbüros 2027',
    'Unser Stadtfest 2027',
  ])('keeps the approved continuation local after %s', (note) => {
    const html = beforeOdd(note);
    expect(verdicts(html)).toEqual(ONLY_2027);
    const reading = readPublications(html, KOBLENZ_EDITION_SOURCES);
    expect(reading.get(SOURCE_2026.editionId)?.missing).toEqual([]);
    expect(reading.get(SOURCE_2027.editionId)?.unaccounted).toEqual([]);
  });

  it('leaves a restated half with its own year after an unrelated link', () => {
    expect(verdicts(after2026(`<p>${office}</p><p>${EVEN_2026}</p>`))).toEqual(BOTH);
  });
  it.each([
    '<p>Die oben genannten Termine sind ungültig.</p>',
    '<p>Der bisherige Plan ist nicht mehr gültig. <a href="/aktuell">Ersatz</a></p>',
    '<p>Anders als 2027 entfällt die Leerung am 26.12.</p>',
    '<p>Die oben genannten Termine sind hinfällig. Sperrmüll bleibt unverändert.</p>',
    '<p>Öffnungszeiten im Kundenbüro siehe unten. Die oben genannten Termine sind hinfällig.</p>',
    '<p>Die oben genannten Termine sind hinfällig. <a href="/info/2025">Ratgeber 2025</a></p>',
    '<p>Die oben genannten Termine sind hinfällig. <a href="/downloads/2025/plan.pdf">Download</a></p>',
  ])('does not exempt a mixed or retiring notice as a separate entry (%#)', (notice) => {
    expect(verdicts(after2026(notice))['2026']).toBe('withheld');
  });

  it('distinguishes an independent office section and a schedule notice in the main content', () => {
    const separate =
      '<section><h3>Öffnungszeiten</h3><p>Ab sofort gelten neue Termine</p></section>';
    expect(verdicts(after2026(separate))).toEqual(BOTH);
    expect(verdicts(after2026(`${separate}<p>Ab sofort gelten neue Termine</p>`))).toEqual(
      ONLY_2027,
    );
    expect(verdicts(after2026('<p>Ab sofort gelten neue Termine</p>'))).toEqual(ONLY_2027);
    expect(verdicts(`<main>${published()}</main><div>Anmeldung</div>`)).toEqual(BOTH);
  });

  it('distinguishes an archive heading from a current sibling without using opener order', () => {
    const old =
      '<h3>Archiv</h3><p><a href="/downloads/feiertagsverlegungen-2024.pdf">Feiertagsverlegungen 2024</a></p>';
    for (const boundary of ['<h3>Aktuell</h3>', '<h2>2026</h2>']) {
      expect(verdicts(published({ callout2026: old + boundary + full }))).toEqual(BOTH);
    }
    expect(
      verdicts(published({ callout2026: archived(`<section><h2>2026</h2>${full}</section>`) })),
    ).toEqual(ONLY_2027);
  });

  it('keeps reversed annual dividers independent with an archived copy and a current correction', () => {
    const html = page(
      `${sectionHead(2027) + CALLOUT_2027}<p>${withdrawn}</p>`,
      sectionHead(2026) + archived(callout(CORRECTION)) + full,
    );
    expect(verdicts(html)).toEqual(ONLY_2026);
  });
  it.each([
    '<section><h3>Downloads (nicht mehr gültig)</h3>DOC</section>',
    '<section><h3>Archiv<br>Vorjahr</h3>DOC</section>',
    '<section><p><strong>Archiv</strong></p>DOC</section>',
    '<section><h3>2026 – Archiv</h3>DOC</section>',
    '<div>Archiv<br>DOC</div>',
  ])('does not lose an archive label when the CMS reflows it (%#)', (markup) => {
    const html = published({ callout2026: CALLOUT_2026.replace(LINK_2026, '') }).replace(
      '</footer>',
      `${markup.replace('DOC', table)}</footer>`,
    );
    expect(verdicts(html)).toEqual(ONLY_2027);
  });

  it.each([
    '<p>Nicht mehr gültig.</p>',
    '<div>Ungültig</div>',
    '<aside><p>Die oben genannten Termine sind hinfällig.</p></aside>',
  ])('accounts for a withdrawal attached to the rule in its article (%#)', (notice) => {
    expect(verdicts(published({ callout2026: `<article>${full}${notice}</article>` }))).toEqual(
      ONLY_2027,
    );
  });
  it('uses the year of a dated notice, even after the other complete edition', () => {
    const january = '<p>Am <strong>04.01.2027</strong> fällt die Abholung aus.</p>';
    expect(verdicts(after2026(january))).toEqual(ONLY_2026);
    expect(verdicts(after2026(january.replace('Abholung', 'Sperrmüllsammlung')))).toEqual(BOTH);
    expect(verdicts(after2026('<p>Am 04.01.2027 bleibt das Kundenbüro geschlossen.</p>'))).toEqual(
      BOTH,
    );
    expect(
      verdicts(
        after2026(
          '<p>Die oben genannten Termine sind hinfällig. Am 04.01.2027 fällt die Abholung aus.</p>',
        ),
      ),
    ).toEqual(NEITHER);
  });
});

describe('download authority and adjacent statements (revision 11)', () => {
  const table = `<a href="${new URL(TABLE_2026).pathname}">Feiertagsverlegungen 2026</a>`;
  const replacement = table.replace('.jpg', '-neu.jpg').replace('</a>', ' – neue Fassung</a>');
  const older = table.replace('.jpg', '-alt.jpg');
  const archive = `Archiv: ${table.replaceAll('2026', '2025')}`;
  const cancellation = 'Am 26.12. entfällt die Abfuhr der Braunen Tonne.';
  const reading = (html: string) => {
    const result = readPublications(html, KOBLENZ_EDITION_SOURCES);
    expect(result.get(SOURCE_2027.editionId)).toMatchObject({ missing: [], unaccounted: [] });
    return result.get(SOURCE_2026.editionId);
  };

  it.each(['p', 'li', 'aside', 'footer', 'div'])(
    'attributes retirement to the actual document in %s',
    (tag) => {
      const entry = (body: string) =>
        after2026(tag === 'li' ? `<ul><li>${body}</li></ul>` : `<${tag}>${body}</${tag}>`);
      for (const suffix of [
        ' (ersetzt)',
        ' – nicht mehr gültig',
        ': überholt',
        ' [veraltet]',
        ' <em>(er<strong>setzt</strong>)</em>',
      ]) {
        const retired = table + suffix;
        const html = entry(retired);
        expect(reading(html), html).toMatchObject({
          missing: [],
          unaccounted: [
            { years: [2026], checks: ['tableLink'], references: [`hyperlink ${TABLE_2026}`] },
          ],
        });
        expect(verdicts(html)).toEqual(ONLY_2027);
        expect(verdicts(entry(older + suffix)), suffix).toEqual(BOTH);
        for (const doc of [retired, older + suffix]) {
          for (const pair of [`${doc}<br>${replacement}`, `${replacement}<br>${doc}`]) {
            const evidence = reading(entry(pair))?.unaccounted.flatMap((item) => item.references);
            expect(evidence, pair).toContain(`hyperlink ${TABLE_2026.replace('.jpg', '-neu.jpg')}`);
            expect(verdicts(entry(pair))).toEqual(ONLY_2027);
          }
        }
      }
    },
  );

  it.each([
    `${table}<br>(ersetzt)`,
    `<strong>Archiv:</strong> ${table}`,
    table.replace('</a>', ' <em>(ersetzt)</em></a>'),
    `${table.replace('.jpg', '.jpg?cid=volatile#alt')} (veraltet)`,
    `${table.replace('Feiertagsverlegungen 2026', 'Datei')} (ersetzt)`,
    `<ul><li><p>${table}</p><p>(ersetzt)</p></li></ul>`,
    `<table><tr><td>${table}</td><td>außer Kraft</td></tr></table>`,
  ])('does not allow a repeated current link to undo withdrawal (%#)', (notice) => {
    for (const html of [
      after2026(`<div>${notice}</div>`),
      published({ callout2026: `<div>${notice}</div>${CALLOUT_2026}` }),
    ]) {
      expect(verdicts(html)).toEqual(ONLY_2027);
      expect(reading(html)?.unaccounted).toEqual(
        expect.arrayContaining([expect.objectContaining({ checks: ['tableLink'], years: [2026] })]),
      );
    }
  });

  it.each(['div', 'li', 'aside', 'footer'])(
    'preserves a nested notice beside an archive label in %s',
    (tag) => {
      for (const content of [
        `${archive}<p>${cancellation}</p>`,
        `<p>${cancellation}</p>${archive}`,
      ]) {
        const html = after2026(`<${tag}>${content}</${tag}>`);
        expect(reading(html)).toMatchObject({
          missing: [],
          unaccounted: [{ checks: ['parityRule'], years: [2026] }],
        });
        expect(verdicts(html)).toEqual(ONLY_2027);
      }
    },
  );

  it('distinguishes a current withdrawal from a historical copy and a competing download', () => {
    const historical = `<section><h3>Archiv</h3><p>${table} (ersetzt)</p>${CALLOUT_2026}</section>`;
    expect(verdicts(after2026(historical))).toEqual(BOTH);
    expect(verdicts(published({ callout2026: historical }))).toEqual(ONLY_2027);
    expect(verdicts(after2026(`<p>${archive}<br>${replacement}</p>`))).toEqual(ONLY_2027);
    expect(verdicts(after2026(`<p>${archive}<br>${table}</p>`))).toEqual(BOTH);
    expect(verdicts(after2026(`<li>${older} (ersetzt) ${replacement}</li>`))).toEqual(ONLY_2027);
    expect(
      verdicts(after2026(`<p>${table.replace('.jpg', '.jpg?version=old')} (ersetzt)</p>`)),
    ).toEqual(BOTH);
  });

  it.each([
    'Am 26.12.2026 werden Altpapier und Biomüll nicht abgeholt.',
    'Am 26.12.2026 entfällt die Abholung der Gelben Säcke und des Biomülls.',
    'Am 26.12.2026 entfällt die Sammlung von Altpapier und Bioabfällen.',
    'Altpapier und Biomüll werden am Samstag nach Weihnachten nicht abgeholt.',
    'Am 19.12.2026 werden Altpapier und Restmüll nicht abgeholt.',
    'Am 19.12.2026 werden <strong>Restmüll</strong> sowie Altpapier verschoben.',
    'Am 26.12.2026: Biomüll, Altpapier und Sperrmüll erst nächste Woche.',
    'Altpapier / Hausmüll jetzt nur auf Abruf.',
    'Das Kundenbüro ist am 24.12. geschlossen. Die oben genannten Termine sind hinfällig.',
  ])('requires an independently scoped subject for %s', (notice) => {
    for (const text of [notice, notice.replace('.2026', '.')]) {
      const html = after2026(`<p>${text}</p>`);
      expect(reading(html), text).toMatchObject({
        missing: [],
        unaccounted: [{ years: [2026], checks: ['parityRule'] }],
      });
      expect(verdicts(html)).toEqual(ONLY_2027);
      expect(verdicts(appendedInside(text))).toEqual(ONLY_2027);
    }
  });

  it.each([
    'Am 26.12. entfällt die Altpapiersammlung.',
    'Die Sperrmüllabfuhr findet am 28.12. statt.',
    'Das Kundenbüro ist am 24.12. geschlossen.',
    'Die Altpapiersammlung findet am 26.12. statt.',
  ])('treats a yearless date like its full form in %s', (notice) => {
    for (const text of [notice, notice.replace('.12.', '.12.2026')]) {
      expect(reading(after2026(`<p>${text}</p>`))).toMatchObject({ missing: [], unaccounted: [] });
    }
  });
  it.each([
    'Altpapier und Hausmüll',
    'Hausmüll und Altpapier',
    'Neue Termine für Restmüll sowie Altpapier',
    'Am 19.12.2026 entfällt die Altpapiersammlung und die Abholung aller Behälter.',
    'Am 19.12.2026 entfällt die Abholung aller Behälter und der Altpapiersammlung.',
    'Altpapier und Restmüll finden am 19.12.2026 nicht statt.',
    'Am 19.12. entfällt die Altpapiersammlung. Die übrigen Termine sind hinfällig.',
  ])(
    'does not exempt an unresolved announcement because a stream occurs at either edge (%#)',
    (notice) => {
      expect(verdicts(after2026(`<p>${notice}</p>`))).toEqual(ONLY_2027);
    },
  );

  it('keeps archive titles separate from single download labels', () => {
    const titled = (body: string) => `<section><p><strong>Archiv</strong></p>${body}</section>`;
    expect(verdicts(published({ callout2026: titled(CALLOUT_2026) }))).toEqual(ONLY_2027);
    expect(verdicts(after2026(titled(CALLOUT_2026.replace(EVEN_2026, CORRECTION))))).toEqual(BOTH);
    expect(
      verdicts(after2026(`<section><p>${archive}</p><p>${cancellation}</p></section>`)),
    ).toEqual(ONLY_2027);
  });

  it('does not apply withdrawal to a different edition printed in the same list', () => {
    const html = published({
      callout2027: `${CALLOUT_2027}<ul><li>${table} (ersetzt)<br>${anchor(TABLE_2027, 2027)}</li></ul>`,
    });
    expect(verdicts(html)).toEqual(ONLY_2027);
  });

  it('does not hide current prose inside a qualified link or a mixed heading', () => {
    expect(verdicts(after2026(`<h3>${table} (ersetzt)</h3>`))).toEqual(ONLY_2027);
    expect(verdicts(after2026(older.replace('</a>', ` (ersetzt): ${cancellation}</a>`)))).toEqual(
      ONLY_2027,
    );
  });
  it('does not scope a second clause with a yearless date to a foreign introduction', () => {
    for (const separator of [',', ';', '.']) {
      const text = `Ab 2027 gilt ein neuer Abfuhrrhythmus${separator} bereits am 12.12. entfällt die Leerung der Biotonne.`;
      expect(verdicts(after2026(`<p>${text}</p>`))).toEqual(NEITHER);
    }
  });

  it('keeps a document caption inside its entry even at the start of a section', () => {
    for (const body of [`<p>Archiv<br>${older}</p>`, `<li><p>Archiv</p><p>${older}</p></li>`]) {
      expect(verdicts(after2026(`<section>${body}<p>${cancellation}</p></section>`))).toEqual(
        ONLY_2027,
      );
    }
  });

  it('keeps a retired current link accountable if the notice is first in a section', () => {
    const notice = `<section><p>Archiv<br>${table}</p></section>`;
    expect(verdicts(after2026(notice))).toEqual(ONLY_2027);
  });
  it('distinguishes a current named withdrawal from an explicitly historical heading', () => {
    for (const tag of ['p', 'h3', 'li']) {
      const statement = `<${tag}>Feiertagsverlegungen 2026 – nicht mehr gültig</${tag}>`;
      expect(verdicts(after2026(statement))).toEqual(ONLY_2027);
      expect(verdicts(after2026(`<section><h2>Archiv</h2>${statement}</section>`))).toEqual(BOTH);
    }
  });

  it('keeps the previous and current document separate when labels move across cells', () => {
    for (const link of [table, older]) {
      for (const row of [
        `<td>${link}</td><td>(veraltet)</td><td>${replacement}</td>`,
        `<td>${replacement}</td><td>${link}</td><td>– veraltet</td>`,
      ]) {
        const html = after2026(`<table><tr>${row}</tr></table>`);
        expect(verdicts(html)).toEqual(ONLY_2027);
        expect(reading(html)?.unaccounted.flatMap((item) => item.references)).toContain(
          `hyperlink ${TABLE_2026.replace('.jpg', '-neu.jpg')}`,
        );
      }
    }
  });
});
