import { type DefaultTreeAdapterTypes, parse } from 'parse5';

/**
 * Reading an HTML document the way a browser would: structure, real attributes, and what a reader is
 * actually shown.
 *
 * Nothing here knows anything about any municipality, year or kind of waste. It answers two questions a
 * source check asks of any page — *what does this element say about itself*, and *what, in order, does
 * this document state* — and leaves what any of it means to the provider that asked. In particular it has
 * no notion of a claim: an earlier version did, and that is precisely what had to go.
 *
 * ## Why a declared parser rather than patterns
 *
 * This module replaces a hand-written tokenizer that matched opening tags with `<tag[^>]*>`. That
 * bound is wrong in ordinary valid HTML: `[^>]` stops at the first `>`, including one **inside a quoted
 * attribute value**, so `<p title="Termine > 2026" hidden>` ended at the `>` in the title and the
 * `hidden` that follows was never read. A withdrawn section was therefore reported as a published one —
 * the exact failure a source check exists to prevent. The mirror-image fault came from testing the raw
 * attribute text: `title="previous hidden collection"` contains the word `hidden`, and matching it
 * withdrew a section the operator was still publishing.
 *
 * Both faults are the same mistake, and neither is fixable by a better pattern: deciding where an
 * attribute ends *is* parsing, and every regular expression that tries is one quoting shape away from
 * the next counterexample. `parse5` is the WHATWG tokenizer the HTML specification defines, so quoting,
 * entity decoding, raw-text elements, templates and comments stop being cases to enumerate.
 *
 * It is a deliberate, narrow production dependency of this package: MIT, pure TypeScript with one
 * dependency of its own (`entities`), no native build, no network, no execution of anything it reads.
 * Parsing is a pure function from a string to a tree. It stays on the Node/provider side — the package
 * root export is browser-resolved and `src/browser-boundary.test.ts` asserts the parser cannot reach it.
 *
 * ## What is deliberately not here
 *
 * No cascade, no stylesheets, no classes, no layout, no computed visibility. Those need a rendering
 * engine, and a backend guessing at them would fail open on everything it missed. The boundary is the
 * document's own statements about itself, which is exactly what a parser can establish.
 */

type HtmlNode = DefaultTreeAdapterTypes.Node;
type HtmlParentNode = DefaultTreeAdapterTypes.ParentNode;

export type HtmlDocument = DefaultTreeAdapterTypes.Document;
export type HtmlElement = DefaultTreeAdapterTypes.Element;

/** The document tree, by the WHATWG parsing algorithm. Never executes or fetches anything it reads. */
export const parseHtmlDocument = (html: string): HtmlDocument => parse(html);

const isElement = (node: HtmlNode): node is HtmlElement =>
  'tagName' in node && Array.isArray((node as HtmlElement).attrs);

const isTextNode = (node: HtmlNode): node is DefaultTreeAdapterTypes.TextNode =>
  node.nodeName === '#text';

const childrenOf = (node: HtmlNode): readonly HtmlNode[] =>
  'childNodes' in node ? ((node as HtmlParentNode).childNodes as readonly HtmlNode[]) : [];

/** One attribute's value, by its real parsed name. `null` when the element does not carry it. */
export const attributeOf = (element: HtmlElement, name: string): string | null =>
  element.attrs.find((attribute) => attribute.name === name)?.value ?? null;

/**
 * Elements whose children are text of another type rather than prose a reader is shown.
 *
 * A template string inside a script and a declaration block inside a style sheet are not statements the
 * page makes to anybody. The parser already treats their contents as raw text, so this is only about
 * whether that text counts as something read.
 *
 * `noscript` is here for the same reason and on the same footing: the parser runs with scripting
 * enabled, which is what an ordinary visitor has, and in that state a browser parses its content as raw
 * text and renders none of it. A claim reachable only with scripting off is not one a reader is being
 * shown, and treating it as unread fails the affected year closed rather than open.
 */
const RAW_TEXT_ELEMENTS = new Set(['script', 'style', 'noscript']);

/**
 * CSS comments removed, so a declaration split by one is still the declaration it is.
 *
 * A comment between a property and its value is ordinary CSS and changes nothing: a `display` whose
 * value is preceded by a commented-out note still resolves to `none` in every browser. An unterminated
 * comment runs to the end of the value, which is what the open alternative covers.
 */
const withoutCssComments = (declarations: string): string =>
  declarations.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, ' ');

/**
 * An inline declaration that takes the element out of the page, read from its own `style` attribute.
 *
 * An element's own `style` attribute is the one place a hiding declaration is established without the
 * cascade: no selector outranks it but another `!important`, which here only strengthens it. A
 * stylesheet rule, a class or a zero-height ancestor stay outside this policy and are documented as
 * such.
 */
const hiddenByInlineStyle = (declarations: string): boolean =>
  withoutCssComments(declarations)
    .split(';')
    .some((declaration) => {
      const [property, ...rest] = declaration.split(':');

      if (property === undefined || rest.length === 0) {
        return false;
      }

      const value = rest
        .join(':')
        .replace(/!\s*important/i, '')
        .trim()
        .toLowerCase();

      switch (property.trim().toLowerCase()) {
        case 'display':
          return value === 'none';
        case 'visibility':
          return value === 'hidden' || value === 'collapse';
        case 'content-visibility':
          return value === 'hidden';
        default:
          return false;
      }
    });

/**
 * Whether an element takes itself and everything under it out of what a reader is shown.
 *
 * Named markers and the element's own inline declaration — what a document says about itself without
 * being rendered:
 *
 * | Marker | Why it is not a published claim |
 * | --- | --- |
 * | `<template>` | Inert by specification; its content is never rendered anywhere. |
 * | `hidden` | The HTML standard's own "not yet, or no longer, relevant". |
 * | `aria-hidden="true"` | Removed from the accessibility tree on purpose. |
 * | `display:none`, `visibility:hidden|collapse`, `content-visibility:hidden` | Inline, so no cascade is needed. |
 *
 * `hidden` is an *enumerated* attribute, not a boolean one: every value but `until-found` puts the
 * element in the hidden state — the empty string, the word `hidden`, and `hidden="false"`, which hides
 * it because the string is a value and not a negation. `until-found` is excluded because a browser
 * reveals that content when somebody searches the page for it.
 *
 * The keyword is matched ASCII case-insensitively and **not** trimmed, which is what the enumeration
 * says and what browsers do: `hidden="Until-Found"` is the reveal-on-search state, while
 * `hidden=" until-found "` is not that keyword at all, so it falls to the invalid-value default and
 * hides the element. Chromium 1187 reports `hidden === true` and `display: none` for the padded value.
 * Trimming it first read a hidden section as a published one, which is the direction this check must
 * never fail in.
 */
export const isHiddenElement = (element: HtmlElement): boolean => {
  if (element.nodeName === 'template') {
    return true;
  }

  const hidden = attributeOf(element, 'hidden');

  if (hidden !== null && hidden.toLowerCase() !== 'until-found') {
    return true;
  }

  if (attributeOf(element, 'aria-hidden')?.trim().toLowerCase() === 'true') {
    return true;
  }

  const style = attributeOf(element, 'style');

  return style !== null && hiddenByInlineStyle(style);
};

/** Whether this node's subtree is shown to a reader at all. */
const isShown = (node: HtmlNode): boolean =>
  !(isElement(node) && (isHiddenElement(node) || RAW_TEXT_ELEMENTS.has(node.nodeName)));

/**
 * The elements HTML lays out as blocks: each starts a new line of flow content.
 *
 * This is the rendering section of the HTML standard's own list — the elements whose default `display`
 * is `block`, `list-item` or a table part — and not a guess about any operator's markup. What it decides
 * is where one line ends and the next begins, which is where a browser starts one.
 */
const BLOCK_ELEMENTS: readonly string[] = [
  'address',
  'article',
  'aside',
  'blockquote',
  'body',
  'caption',
  'center',
  'dd',
  'details',
  'dialog',
  'dir',
  'div',
  'dl',
  'dt',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hgroup',
  'hr',
  'legend',
  'li',
  'listing',
  'main',
  'menu',
  'nav',
  'ol',
  'p',
  'plaintext',
  'pre',
  'search',
  'section',
  'summary',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'ul',
  'xmp',
];

/**
 * Elements that occupy a box inside a line rather than contributing words to it.
 *
 * An image or a form control between two words keeps them apart on screen, so it keeps them apart
 * here. Ordinary inline formatting — `strong`, `em`, `span`, `a` and the like — does not: it changes how
 * a word looks, never where it ends, and `Kalender<em>wochen</em>` is one word.
 */
const REPLACED_ELEMENTS = new Set([
  'audio',
  'button',
  'canvas',
  'embed',
  'iframe',
  'img',
  'input',
  'meter',
  'object',
  'progress',
  'select',
  'svg',
  'textarea',
  'video',
]);

/**
 * Characters that are present in the markup and absent from what a reader sees.
 *
 * A soft hyphen and a zero-width space are break opportunities, exactly like `<wbr>`: they appear only
 * if the line is broken there, and the word either side is one word. A word joiner and a byte-order mark
 * render as nothing. The zero-width joiner and non-joiner are deliberately *not* here: they change how
 * letters are shaped in some scripts, so removing them could merge two distinct words into one.
 */
const INVISIBLE = /[\u00ad\u200b\u2060\ufeff]/g;

/**
 * Where a document points a reader at another document, and how.
 *
 * Only the two ways HTML itself offers one:
 *
 * | Kind | Elements | What it means |
 * | --- | --- | --- |
 * | `hyperlink` | `a[href]`, `area[href]` | The reader is offered the target to follow |
 * | `embedded` | `img[src]`, `iframe[src]`, `embed[src]`, `object[data]` | The target is shown inside the page |
 *
 * Nothing else is a reference. A `title`, a `data-*` value, a URL inside a custom element's
 * configuration, a `<link>` in the body, an anchor without `href`: each may *contain* an address, and
 * none of them offers anybody the document at it. A URL written out in the visible words is not a
 * reference either; it is text.
 */
export interface DocumentReference {
  readonly kind: 'hyperlink' | 'embedded';
  /** The element's own target attribute, exactly as parsed. */
  readonly target: string;
  /**
   * The target resolved against the **document's base URL**, as a browser resolves it; `null` when it
   * is not a valid URL.
   *
   * The base is the first `<base href>` in the document, if there is one, and the document's own address
   * otherwise. Resolving against the document's address alone is wrong whenever a page declares a base:
   * `/downloads/table.jpg` under `<base href="https://other.example/">` points at the other host.
   */
  readonly url: string | null;
  /**
   * Every word the reference's element shows, as one line: the label a reader sees, whatever blocks or
   * line breaks it contains. Empty for an image, which has no words of its own.
   */
  readonly label: string;
}

const REFERENCE_ATTRIBUTES: Readonly<Record<string, readonly [DocumentReference['kind'], string]>> =
  {
    a: ['hyperlink', 'href'],
    area: ['hyperlink', 'href'],
    img: ['embedded', 'src'],
    iframe: ['embedded', 'src'],
    embed: ['embedded', 'src'],
    object: ['embedded', 'data'],
  };

/**
 * One line of what a reader is shown, in document order.
 *
 * A line ends at every `<br>` and at every block boundary, which is where a browser starts a new line.
 * Whether that boundary was a `<br>` or a new paragraph is not recorded: both put the following words on
 * a line of their own, and neither changes what the words say.
 */
export interface DocumentLine {
  /**
   * The words of the line, as a reader sees them.
   *
   * - Text nodes are joined **exactly as written**: inline elements add nothing, so formatting inside a
   *   word leaves it one word, and formatting between words leaves the space the author wrote.
   * - Any run of whitespace — including a no-break space — is one space; a line has no leading or
   *   trailing space.
   * - `<wbr>`, soft hyphens and zero-width spaces disappear; replaced elements such as images are a space.
   * - Character references are decoded by the parser, so `&uuml;` is `ü`.
   */
  readonly text: string;
  /**
   * The references offering content on this line: each one whose label has a visible character on it,
   * and each label-less one (an image) placed on it. A reference whose label spans several lines appears
   * on each of them, as the same object, with its complete label.
   */
  readonly references: readonly DocumentReference[];
  /** The block element whose content this line is. */
  readonly element: HtmlElement;
  /**
   * Every element enclosing the line, outermost first, ending with `element`.
   *
   * Enough structure for a caller to tell where in a page a line sits — inside a `nav`, an `article`'s
   * `footer`, a column — and which lines share a container, without this module deciding what any of
   * that means.
   */
  readonly ancestors: readonly HtmlElement[];
}

const ancestorsOf = (element: HtmlElement): readonly HtmlElement[] => {
  const chain: HtmlElement[] = [];

  for (let node: HtmlNode | null = element; node !== null && isElement(node); ) {
    chain.unshift(node);
    node = (node.parentNode as HtmlNode | null) ?? null;
  }

  return chain;
};

/** The first element of `tagName` with the given attribute, in tree order. */
const firstElementWith = (
  node: HtmlNode,
  tagName: string,
  attribute: string,
): HtmlElement | null => {
  for (const child of childrenOf(node)) {
    if (!isElement(child)) {
      continue;
    }

    if (child.nodeName === tagName && attributeOf(child, attribute) !== null) {
      return child;
    }

    const found = firstElementWith(child, tagName, attribute);

    if (found !== null) {
      return found;
    }
  }

  return null;
};

/**
 * The URL relative references in `document` resolve against, by the HTML standard's rule.
 *
 * The first `<base>` element with an `href`, in tree order, sets it: its `href` is itself resolved
 * against the document's address, and an `href` that is not a valid URL leaves the document's address in
 * force. Only the first one counts, wherever it sits.
 */
export const documentBaseUrl = (document: HtmlDocument, documentUrl: string): string => {
  const base = firstElementWith(document, 'base', 'href');

  if (base === null) {
    return documentUrl;
  }

  try {
    return new URL(attributeOf(base, 'href') ?? '', documentUrl).href;
  } catch {
    return documentUrl;
  }
};

/** Words written as a reader sees them: whitespace held back until a visible character follows. */
const wordsBuilder = () => {
  let text = '';
  let pendingSpace = false;

  return {
    /** Writes a text node's characters; returns whether any visible character was written. */
    words(value: string): boolean {
      let wrote = false;

      for (const character of value.replace(INVISIBLE, '')) {
        if (/\s/u.test(character)) {
          pendingSpace = text !== '';

          continue;
        }

        if (pendingSpace) {
          text += ' ';
          pendingSpace = false;
        }

        text += character;
        wrote = true;
      }

      return wrote;
    },
    space(): void {
      pendingSpace = text !== '';
    },
    text(): string {
      return text;
    },
  };
};

interface OpenReference {
  readonly reference: {
    kind: DocumentReference['kind'];
    target: string;
    url: string | null;
    label: string;
  };
  readonly label: ReturnType<typeof wordsBuilder>;
  placed: boolean;
}

/**
 * Every line a reader is shown in `document`, in document order, with the references on each.
 *
 * ## Why lines, and why nothing more
 *
 * A source check needs to compare what a page *says* with what was approved, and to know where on the
 * page each statement sits. Lines give it both without this module deciding what any of it means: no
 * notion of a claim, a heading, a publication or a year, which all belong to the provider that knows
 * what the words mean. What this guarantees is that the sequence is faithful — document order, eligible
 * content only, words exactly as a reader sees them, a new line wherever a browser starts one, and each
 * reference with its complete label, its resolved target and the lines it occupies.
 *
 * ## Why a reference is tracked by element and not by the line it starts on
 *
 * An earlier version positioned each reference inside the run it started in and closed it when that run
 * ended. A link whose label sits in a nested block — `<a href="…"><div>New table 2026</div></a>`, the
 * shape of many download components — therefore started in one run, was closed there with no words, and
 * left its label as plain text of the next run with no link. The link's own words were lost from it, and
 * so was the fact that it named a year. Tracking each reference for as long as its element is open, and
 * collecting its label from every line it spans, is what keeps a label and its target together.
 */
export const documentLines = (
  document: HtmlDocument,
  documentUrl: string,
): readonly DocumentLine[] => {
  const base = documentBaseUrl(document, documentUrl);
  const blocks = new Set(BLOCK_ELEMENTS);
  const lines: DocumentLine[] = [];
  const open: OpenReference[] = [];

  let line = wordsBuilder();
  let lineReferences: DocumentReference[] = [];
  let lineElement: HtmlElement | null = null;

  const endLine = (): void => {
    const text = line.text();

    if (lineElement !== null && (text !== '' || lineReferences.length > 0)) {
      lines.push({
        text,
        references: lineReferences,
        element: lineElement,
        ancestors: ancestorsOf(lineElement),
      });
    }

    line = wordsBuilder();
    lineReferences = [];
    lineElement = null;
  };

  const place = (entry: OpenReference, block: HtmlElement): void => {
    lineElement ??= block;

    if (!lineReferences.includes(entry.reference)) {
      lineReferences.push(entry.reference);
    }

    entry.placed = true;
  };

  const walk = (node: HtmlNode, block: HtmlElement): void => {
    for (const child of childrenOf(node)) {
      if (!isShown(child)) {
        continue;
      }

      if (isTextNode(child)) {
        for (const entry of open) {
          entry.label.words(child.value);
        }

        if (line.words(child.value)) {
          lineElement ??= block;

          for (const entry of open) {
            place(entry, block);
          }
        }

        continue;
      }

      if (!isElement(child)) {
        continue;
      }

      if (child.nodeName === 'br') {
        for (const entry of open) {
          entry.label.space();
        }

        endLine();

        continue;
      }

      if (child.nodeName === 'wbr') {
        continue;
      }

      const spec = REFERENCE_ATTRIBUTES[child.nodeName];
      const target = spec === undefined ? null : attributeOf(child, spec[1]);
      let entry: OpenReference | null = null;

      if (spec !== undefined && target !== null) {
        let url: string | null;

        try {
          url = new URL(target, base).href;
        } catch {
          url = null;
        }

        entry = {
          reference: { kind: spec[0], target, url, label: '' },
          label: wordsBuilder(),
          placed: false,
        };
        open.push(entry);
      }

      const isBlock = blocks.has(child.nodeName);

      if (isBlock) {
        // A nested block ends the line before it and starts its own, so words either side stay apart.
        for (const other of open) {
          other.label.space();
        }

        endLine();
        walk(child, child);

        for (const other of open) {
          other.label.space();
        }

        endLine();
      } else if (REPLACED_ELEMENTS.has(child.nodeName)) {
        line.space();

        for (const other of open) {
          other.label.space();
        }

        walk(child, block);
        line.space();

        for (const other of open) {
          other.label.space();
        }
      } else {
        walk(child, block);
      }

      if (entry !== null) {
        open.splice(open.indexOf(entry), 1);
        entry.reference.label = entry.label.text();

        // A reference with no words of its own — an image — is still offered, on the line it sits on.
        if (!entry.placed) {
          place(entry, block);
        }
      }
    }
  };

  const body = bodyOf(document);

  if (isElement(body) && isShown(body)) {
    walk(body, body);
  }

  endLine();

  return lines;
};

/** The `body` element of a parsed document, or the document itself if the parse produced none. */
const bodyOf = (document: HtmlDocument): HtmlNode => {
  const findBody = (node: HtmlNode): HtmlElement | null => {
    for (const child of childrenOf(node)) {
      if (!isElement(child)) {
        continue;
      }

      if (child.nodeName === 'body') {
        return child;
      }

      const found = findBody(child);

      if (found !== null) {
        return found;
      }
    }

    return null;
  };

  return findBody(document) ?? document;
};
