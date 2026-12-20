import { describe, expect, it } from 'vitest';
import {
  attributeOf,
  documentBaseUrl,
  documentLines,
  isHiddenElement,
  parseHtmlDocument,
} from './document';

/**
 * The document reader, on its own.
 *
 * These assertions are about HTML and nothing else — no municipality, no schedule, no verification
 * policy. They exist because the thing that kept failing was never the policy: it was *where an
 * attribute ends*, which is a question about the language.
 */

const PAGE = 'https://example.test/abfall/termine/';

const linesOf = (html: string, url = PAGE) => documentLines(parseHtmlDocument(html), url);

/** The words a reader sees in the whole document, one line per line. */
const shownTextOf = (html: string) =>
  linesOf(html)
    .map((line) => line.text)
    .join('\n');

/** Every distinct reference the shown document offers, in the order they are first shown. */
const referencesOf = (html: string, url = PAGE) => [
  ...new Set(linesOf(html, url).flatMap((line) => line.references)),
];

/** Parsed with the tag text intact, so the element can be asked about itself even when hidden. */
const firstElementNamed = (html: string, tagName: string) => {
  const walk = (node: { childNodes?: readonly unknown[] }): unknown => {
    for (const child of node.childNodes ?? []) {
      const candidate = child as { nodeName: string; childNodes?: readonly unknown[] };

      if (candidate.nodeName === tagName) {
        return candidate;
      }

      const deeper = walk(candidate);

      if (deeper !== undefined) {
        return deeper;
      }
    }

    return undefined;
  };

  const element = walk(parseHtmlDocument(html) as never);

  if (element === undefined) {
    throw new Error(`no <${tagName}> in ${html}`);
  }

  return element as Parameters<typeof isHiddenElement>[0];
};

describe('where an attribute ends', () => {
  /**
   * The counterexample the whole rewrite exists for.
   *
   * `<p title="… > …" hidden>` is ordinary valid HTML. A bound of `[^>]*` stops at the `>` inside the
   * quoted title, so everything after it — including the `hidden` that withdraws the element — was
   * never read at all.
   */
  it('reads an attribute that follows a quoted value containing a greater-than sign', () => {
    const element = firstElementNamed(
      '<p class="callout" title="Entsorgungstermine > 2026" hidden>text</p>',
      'p',
    );

    expect(attributeOf(element, 'title')).toBe('Entsorgungstermine > 2026');
    expect(attributeOf(element, 'hidden')).toBe('');
    expect(isHiddenElement(element)).toBe(true);
  });

  it('reads a style declaration that follows a quoted value containing a greater-than sign', () => {
    const element = firstElementNamed(
      '<p title="Entsorgungstermine > 2026" style="display:none">text</p>',
      'p',
    );

    expect(isHiddenElement(element)).toBe(true);
  });

  it('reads an attribute that follows a quoted value containing a less-than sign', () => {
    const element = firstElementNamed('<p title="Termine < 2027" aria-hidden="true">x</p>', 'p');

    expect(attributeOf(element, 'title')).toBe('Termine < 2027');
    expect(isHiddenElement(element)).toBe(true);
  });

  it('reads an attribute that follows a quoted value holding apparent markup', () => {
    const element = firstElementNamed(
      '<p data-template="<div hidden>&lt;/div&gt;" title=\'ok\' hidden>x</p>',
      'p',
    );

    expect(isHiddenElement(element)).toBe(true);
  });

  it('treats single-quoted and double-quoted values alike', () => {
    expect(isHiddenElement(firstElementNamed(`<p style='display:none'>x</p>`, 'p'))).toBe(true);
    expect(isHiddenElement(firstElementNamed(`<p style="display:none">x</p>`, 'p'))).toBe(true);
    expect(isHiddenElement(firstElementNamed(`<p aria-hidden='true'>x</p>`, 'p'))).toBe(true);
  });

  it('treats an unquoted value as the value it is', () => {
    expect(isHiddenElement(firstElementNamed('<p hidden=false>x</p>', 'p'))).toBe(true);
    expect(isHiddenElement(firstElementNamed('<p aria-hidden=true>x</p>', 'p'))).toBe(true);
  });

  /**
   * The mirror-image fault, and the one that withdrew a schedule the operator was still publishing.
   *
   * A tooltip is prose. Testing the raw attribute text for the word `hidden` found it inside one and
   * reported a visible section as withdrawn — a published schedule disappearing because of a word in a
   * title.
   */
  it('does not read a hiding marker out of the text of an unrelated value', () => {
    for (const html of [
      '<p title="previous hidden collection">x</p>',
      '<p data-note="aria-hidden=&quot;true&quot; was removed">x</p>',
      '<p class="not-hidden">x</p>',
      '<p alt="display:none is not set here">x</p>',
      '<p data-css="visibility:hidden">x</p>',
    ]) {
      expect({ html, hidden: isHiddenElement(firstElementNamed(html, 'p')) }).toEqual({
        html,
        hidden: false,
      });
    }
  });
});

describe('what the document says about hiding itself', () => {
  it('hides on every state of the enumerated hidden attribute but until-found', () => {
    for (const value of ['', '""', '"hidden"', '"false"', '"HIDDEN"', '"0"']) {
      const html = `<p ${value === '' ? 'hidden' : `hidden=${value}`}>x</p>`;

      expect({ html, hidden: isHiddenElement(firstElementNamed(html, 'p')) }).toEqual({
        html,
        hidden: true,
      });
    }
  });

  /**
   * The enumerated keyword, matched the way the enumeration defines it.
   *
   * Case is ignored, whitespace is not: a padded value is not the keyword, so it falls to the
   * invalid-value default, which is the hidden state. Chromium 1187 agrees on every row below —
   * `hidden === true` and `display: none` for each padded form, `until-found` and `display: block`
   * for the two exact ones.
   */
  it('leaves only the exact until-found keyword shown, whatever its case', () => {
    for (const value of ['until-found', 'Until-Found', 'UNTIL-FOUND']) {
      const html = `<p hidden="${value}">x</p>`;

      expect({ html, hidden: isHiddenElement(firstElementNamed(html, 'p')) }).toEqual({
        html,
        hidden: false,
      });
    }

    for (const value of [' until-found ', ' Until-Found ', 'until-found ', '\tuntil-found']) {
      const html = `<p hidden="${value}">x</p>`;

      expect({ html, hidden: isHiddenElement(firstElementNamed(html, 'p')) }).toEqual({
        html,
        hidden: true,
      });
    }
  });

  it('hides only on aria-hidden true', () => {
    expect(isHiddenElement(firstElementNamed('<p aria-hidden=" TRUE ">x</p>', 'p'))).toBe(true);
    expect(isHiddenElement(firstElementNamed('<p aria-hidden="false">x</p>', 'p'))).toBe(false);
  });

  it('reads an inline hiding declaration through comments, case and !important', () => {
    for (const style of [
      'display:none',
      'DISPLAY : NONE',
      'display: /* withdrawn */ none',
      '/* note */display:none',
      'display:/* a */ none /* b */',
      'color:#333;display:none !important;margin:0',
      'visibility:hidden',
      'visibility:collapse',
      'content-visibility:hidden',
      'display: none /* unterminated',
    ]) {
      const html = `<p style="${style}">x</p>`;

      expect({ style, hidden: isHiddenElement(firstElementNamed(html, 'p')) }).toEqual({
        style,
        hidden: true,
      });
    }
  });

  it('leaves an inline declaration that shows the element alone', () => {
    for (const style of [
      'display:block',
      'visibility:visible',
      'content-visibility:auto',
      'background:none',
      'display:none-ish',
      'border:none',
    ]) {
      const html = `<p style="${style}">x</p>`;

      expect({ style, hidden: isHiddenElement(firstElementNamed(html, 'p')) }).toEqual({
        style,
        hidden: false,
      });
    }
  });

  it('never shows the content of a template, however deeply it is nested', () => {
    expect(shownTextOf('<div><template><template><p>Entwurf</p></template></template></div>')).toBe(
      '',
    );
  });

  it('never shows a comment, a script, a style or a noscript', () => {
    expect(
      shownTextOf(
        '<p>gezeigt</p><!-- versteckt --><script>var versteckt=1</script><style>.versteckt{}</style><noscript>versteckt</noscript>',
      ),
    ).toBe('gezeigt');
  });

  it('does not descend into a hidden ancestor, however many levels up it is', () => {
    expect(
      shownTextOf('<section hidden><div><article><p>weg</p></article></div></section><p>da</p>'),
    ).toBe('da');
  });

  it('shows a visible subtree inside a visible wrapper beside a hidden sibling', () => {
    expect(shownTextOf('<div><div hidden><p>weg</p></div><div><p>da</p></div></div>')).toBe('da');
  });
});

describe('the words a reader sees', () => {
  it('keeps a line break as a line break, so a line is not mistaken for a sentence', () => {
    expect(shownTextOf('<p>Montag<br/>Dienstag</p>')).toBe('Montag\nDienstag');
  });

  /**
   * The revision 6 review: a space at both edges of every inline element turned `Kalender<wbr>wochen`
   * and `in <strong>un</strong>geraden` into two words each, so a statement written with ordinary
   * formatting was read as saying nothing. Each case is paired with the same words unformatted.
   */
  it.each([
    ['an optional break inside a word', 'Kalender<wbr>wochen', 'Kalenderwochen'],
    ['emphasis on part of a word', 'in <strong>un</strong>geraden', 'in ungeraden'],
    [
      'bold, italic and spans nested inside a word',
      'Ka<b>len<i>der</i></b><span>wochen</span>',
      'Kalenderwochen',
    ],
    ['an anchor used as formatting', 'Abfuhr <a>Braune</a> Tonne', 'Abfuhr Braune Tonne'],
    ['a soft hyphen', 'Kalender&shy;wochen', 'Kalenderwochen'],
    ['a zero-width space', 'Kalender\u200bwochen', 'Kalenderwochen'],
    ['a word joiner', 'Kalender\u2060wochen', 'Kalenderwochen'],
  ])('reads %s as the words it shows', (_label, formatted, plain) => {
    expect(shownTextOf(`<p>${formatted}</p>`)).toBe(shownTextOf(`<p>${plain}</p>`));
    expect(shownTextOf(`<p>${formatted}</p>`)).toBe(plain);
  });

  it('keeps the space an author wrote between formatted words', () => {
    expect(shownTextOf('<p><strong>in geraden Kalenderwochen: </strong>Abfuhr</p>')).toBe(
      'in geraden Kalenderwochen: Abfuhr',
    );
    expect(shownTextOf('<p><em>eins</em> <em>zwei</em></p>')).toBe('eins zwei');
  });

  it('does not invent a space the author did not write', () => {
    expect(shownTextOf('<p><em>eins</em><em>zwei</em></p>')).toBe('einszwei');
  });

  it('keeps an image or a control between two words apart', () => {
    expect(shownTextOf('<p>eins<img src="x.png">zwei</p>')).toBe('eins zwei');
    expect(shownTextOf('<p>eins<input>zwei</p>')).toBe('eins zwei');
  });

  it('reads a no-break space as the space it shows', () => {
    expect(shownTextOf('<p>Abfuhr&nbsp;Braune&#160;Tonne</p>')).toBe('Abfuhr Braune Tonne');
  });

  it('drops the spaces either side of a line break, which a reader never sees', () => {
    expect(shownTextOf('<p>eins <br/> zwei</p>')).toBe('eins\nzwei');
  });

  it('decodes character references, so an encoded umlaut is the umlaut', () => {
    expect(shownTextOf('<p>gilt f&uuml;r&nbsp;2026 &amp; 2027</p>')).toBe('gilt für 2026 & 2027');
  });

  it('collapses runs of whitespace the way a browser lays them out', () => {
    expect(shownTextOf('<p>  a \n\t b   </p>')).toBe('a b');
  });

  /**
   * Punctuation, negation and case are words a reader sees. Nothing here is normalised away beyond
   * whitespace, so "nicht" or a comma between two clauses survives into what a caller compares.
   */
  it('keeps punctuation, negation and case exactly as shown', () => {
    expect(shownTextOf('<p>Abfuhr <em>nicht</em> am Samstag, sondern Montag!</p>')).toBe(
      'Abfuhr nicht am Samstag, sondern Montag!',
    );
  });
});

describe('the lines a document states', () => {
  it('reports lines in document order', () => {
    expect(shownTextOf('<h2>2026</h2><p>eins</p><div><p>zwei</p></div><p>drei</p>')).toBe(
      '2026\neins\nzwei\ndrei',
    );
  });

  it('never joins words across a block boundary into one line', () => {
    expect(shownTextOf('<div>eins<p>zwei</p>drei</div>')).toBe('eins\nzwei\ndrei');
    expect(shownTextOf('<li>eins</li><li>zwei</li>')).toBe('eins\nzwei');
  });

  it('reads a block and a line break alike, as a new line, whichever the author used', () => {
    expect(shownTextOf('<p>eins<br>zwei</p>')).toBe(shownTextOf('<p>eins</p><p>zwei</p>'));
  });

  it('drops a line that shows nothing', () => {
    expect(shownTextOf('<p>eins<br/><br/>&nbsp;<br/>zwei</p><p> </p>')).toBe('eins\nzwei');
  });

  it('keeps a line that shows only an image, because it offers a document', () => {
    const lines = linesOf('<p>eins</p><p><img src="/t.jpg"></p>');

    expect(lines.map((line) => [line.text, line.references.length])).toEqual([
      ['eins', 0],
      ['', 1],
    ]);
  });

  it('names the block each line is the content of, and every element around it', () => {
    const [heading, paragraph] = linesOf(
      '<main><article><h2>2026</h2><section><p>Abfuhr <em>Braune</em> Tonne</p></section></article></main>',
    );

    expect(heading?.element.nodeName).toBe('h2');
    expect(paragraph?.element.nodeName).toBe('p');
    expect(paragraph?.ancestors.map((element) => element.nodeName)).toEqual([
      'html',
      'body',
      'main',
      'article',
      'section',
      'p',
    ]);
  });

  it('gives each line of one block the same element', () => {
    const lines = linesOf('<p>eins<br/>zwei</p>');

    expect(lines[0]?.element).toBe(lines[1]?.element);
  });

  it('cuts lines at HTML’s own block elements and treats an unknown tag as inline', () => {
    expect(shownTextOf('<p>eins<x-box>zwei</x-box>drei</p>')).toBe('einszweidrei');
    expect(shownTextOf('<p>eins</p><figure>zwei</figure><p>drei</p>')).toBe('eins\nzwei\ndrei');
  });
});

describe('the references a document offers', () => {
  /**
   * The revision 6 review: every attribute value was reported as one untyped list, so a tooltip holding
   * a document's address counted as a link to it. Only HTML's own ways of offering a document are
   * references, each reported with its kind.
   */
  it('reports a hyperlink and an embedded document, each with its kind', () => {
    expect(
      referencesOf(
        '<p><a href="/t.jpg">Tabelle</a><map><area href="/m.jpg"></map><img src="/i.jpg"><iframe src="/f.html"></iframe><embed src="/e.pdf"><object data="/o.pdf"></object></p>',
      ).map(({ kind, target }) => [kind, target]),
    ).toEqual([
      ['hyperlink', '/t.jpg'],
      ['hyperlink', '/m.jpg'],
      ['embedded', '/i.jpg'],
      ['embedded', '/f.html'],
      ['embedded', '/e.pdf'],
      ['embedded', '/o.pdf'],
    ]);
  });

  it.each([
    ['a title', '<span title="https://example.test/t.jpg">Tabelle</span>'],
    ['a data attribute', '<div data-href="https://example.test/t.jpg">Tabelle</div>'],
    ['an anchor without href', '<a name="https://example.test/t.jpg">Tabelle</a>'],
    [
      'a custom element’s configuration',
      '<x-downloads items="[&quot;https://example.test/t.jpg&quot;]"></x-downloads>',
    ],
    ['a link element in the body', '<link rel="preload" href="https://example.test/t.jpg">'],
    ['an address written out in the words', '<p>https://example.test/t.jpg</p>'],
    ['a comment', '<!-- <a href="https://example.test/t.jpg">T</a> -->'],
    [
      'a script and a style sheet',
      '<script>"https://example.test/t.jpg"</script><style>/* https://example.test/t.jpg */</style>',
    ],
  ])('reports nothing for an address in %s', (_label, html) => {
    expect(referencesOf(`<p>davor</p>${html}`)).toEqual([]);
  });

  it('offers nothing from a hidden subtree, on the same rule the text follows', () => {
    const targets = referencesOf(
      '<p><a href="https://example.test/shown.jpg">a</a><span hidden><a href="https://example.test/gone.jpg">b</a></span><a hidden href="https://example.test/also-gone.jpg">c</a></p>',
    ).map(({ target }) => target);

    expect(targets).toEqual(['https://example.test/shown.jpg']);
  });

  it('puts each reference on the line its words are shown on, with its complete label', () => {
    const lines = linesOf(
      '<p>Grundsätzlich gilt für 2031:<br/><a href="/a.jpg">Tabelle <em>2031</em></a> (Hinweis)<br/>gilt für 2032: <a href="/b.jpg">B</a></p>',
    );

    expect(
      lines.map((line) => [line.text, line.references.map((r) => [r.target, r.label])]),
    ).toEqual([
      ['Grundsätzlich gilt für 2031:', []],
      ['Tabelle 2031 (Hinweis)', [['/a.jpg', 'Tabelle 2031']]],
      ['gilt für 2032: B', [['/b.jpg', 'B']]],
    ]);
  });

  /**
   * The revision 7 review: a reference was closed in the run it started in, so a link wrapping a nested
   * block — the shape of many download components — kept none of its words, and the year in them was
   * read as plain text with no link.
   */
  it('keeps a label and its target together when the link wraps a nested block', () => {
    const lines = linesOf('<div><a href="/t.jpg"><div>Neue Tabelle 2026</div></a></div>');

    expect(
      lines.map((line) => [line.text, line.references.map((r) => [r.target, r.label])]),
    ).toEqual([['Neue Tabelle 2026', [['/t.jpg', 'Neue Tabelle 2026']]]]);
  });

  it('shows one reference spanning several lines on each of them, as one reference', () => {
    const lines = linesOf('<p><a href="/t.jpg">Tabelle<br/>2026</a></p>');
    const [first, second] = lines;

    expect(lines.map((line) => line.text)).toEqual(['Tabelle', '2026']);
    expect(first?.references[0]).toBe(second?.references[0]);
    expect(first?.references[0]?.label).toBe('Tabelle 2026');
  });

  it('places an image on the line it is shown in', () => {
    expect(
      linesOf('<p>eins<br/>Tabelle <img src="/t.jpg"> zwei</p>').map((line) => [
        line.text,
        line.references.map((r) => r.target),
      ]),
    ).toEqual([
      ['eins', []],
      ['Tabelle zwei', ['/t.jpg']],
    ]);
  });
});

/**
 * The revision 7 review: a relative link was resolved against the page's own address even when the page
 * declared a `<base>`, so a link to another host's file was read as the operator's own table.
 */
describe('where a reference points', () => {
  it('resolves a relative target against the document’s address when it declares no base', () => {
    expect(referencesOf('<p><a href="../t.jpg">T</a></p>')[0]?.url).toBe(
      'https://example.test/abfall/t.jpg',
    );
  });

  it('resolves it against the first base with an href, wherever that base sits', () => {
    for (const html of [
      '<head><base href="https://other.test/x/"></head><p><a href="t.jpg">T</a></p>',
      '<p><base href="https://other.test/x/"><a href="t.jpg">T</a></p>',
      '<head><base target="_blank"><base href="https://other.test/x/"><base href="https://third.test/"></head><p><a href="t.jpg">T</a></p>',
    ]) {
      expect(referencesOf(html)[0]?.url).toBe('https://other.test/x/t.jpg');
    }
  });

  it('resolves a relative base against the document’s address', () => {
    expect(documentBaseUrl(parseHtmlDocument('<head><base href="/elsewhere/"></head>'), PAGE)).toBe(
      'https://example.test/elsewhere/',
    );
  });

  it('keeps the document’s address when the base is not a valid URL', () => {
    expect(documentBaseUrl(parseHtmlDocument('<base href="https://[bad">'), PAGE)).toBe(PAGE);
  });

  it('reports a target that is not a valid URL with no resolved address, and keeps its words', () => {
    const [reference] = referencesOf('<p><a href="https://[bad">Tabelle</a></p>');

    expect(reference).toMatchObject({ target: 'https://[bad', url: null, label: 'Tabelle' });
  });
});
