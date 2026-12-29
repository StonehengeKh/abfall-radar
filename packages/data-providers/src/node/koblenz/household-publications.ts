import { createHash } from 'node:crypto';
import { type DocumentLine, documentLines, parseHtmlDocument } from '../html/document';
import { KOBLENZ_SCHEDULE_PAGE_URL, type KoblenzEditionSource } from './household-rules';

/**
 * Koblenz household publication contract (ADR 0008). The HTML reader supplies visible
 * lines. Resolve historical scope first, then assign evidence in current document order.
 * Only approved units can supply roles. Nearby unapproved text is evidence against an
 * edition even when we do not recognise the wording of a change.
 */
const YEAR_TOKEN = /^(?:19|20)\d{2}$/;
const YEAR_IN_PATH = /(?<!\d)(?:19|20)\d{2}(?!\d)/g;
const SUBJECT =
  /tonne|restabfall|bioabfall|(?<!\p{L})abfuhr(?!\p{L})|leerung|(?<!\p{L})(?:un)?gerade|kalenderwoche|(?<!\p{L})woche/u;
const AMENDMENT =
  /korrektur|berichtig|ersetz|entf[aä]ll|änder|ungültig|verschieb|verschob|ausfall|fällt aus|(?<!\p{L})(?:nicht|kein\p{L}*|erst|falsch|irrtum)(?!\p{L})|anstatt|stattdessen|anstelle|(?<!\p{L})statt(?! *[.!?]*$)(?!\p{L})|widerruf|aufgehoben|aktualisier|umgekehrt|reihenfolge|rhythmus|tausch/u;
const OTHER_STREAM =
  /(?<!\p{L})(?:sperrmüll|grünschnitt|altpapier|wertstoff|schadstoff|elektro|weihnachtsb|gelbe(?:n|r)? s[aä]ck)\p{L}*/u;
/** The holiday table, by the word stems the operator uses in its addresses and labels. */
const TABLE_WORDS = /feiertag|verleg|tabelle/u;
/**
 * A document's identity, for comparing what a page offers with what was approved.
 *
 * Only the operator's `cid` fingerprint and the fragment are dropped: `cid` identifies one revision of
 * one file, and a fragment never selects a different document. Every other query parameter is kept,
 * because it can select a different document.
 */
const documentIdentity = (url: URL): string => {
  const copy = new URL(url.href);

  copy.hash = '';
  copy.searchParams.delete('cid');

  return copy.href;
};

const identityOf = (url: string | null, target: string): string => {
  if (url === null) {
    return target;
  }

  try {
    return documentIdentity(new URL(url));
  } catch {
    return url;
  }
};

/** Canonical tokens: case-folded words and numbers, and each punctuation character on its own. */
const canonicalTokens = (text: string): readonly string[] =>
  text.toLocaleLowerCase('de-DE').match(/[\p{L}\p{N}]+|[^\s\p{L}\p{N}]/gu) ?? [];

interface CanonicalReference {
  readonly kind: string;
  readonly identity: string;
  readonly label: string;
}

/** A line as compared: its tokens, and its references by kind, identity and label. */
interface CanonicalLine {
  readonly tokens: readonly string[];
  readonly text: string;
  readonly references: readonly CanonicalReference[];
  /** Each reference's decoded, lower-cased path, where its document names years and subjects. */
  readonly referencePaths: readonly string[];
  readonly source: DocumentLine;
}

const pathOf = (url: string | null, target: string): string => {
  try {
    return decodeURIComponent(new URL(url ?? target).pathname).toLowerCase();
  } catch {
    return target.toLowerCase();
  }
};

const canonicalLine = (line: DocumentLine): CanonicalLine => {
  const tokens = canonicalTokens(line.text);

  return {
    tokens,
    text: tokens.join(' '),
    references: line.references.map((reference) => ({
      kind: reference.kind,
      identity: identityOf(reference.url, reference.target),
      label: canonicalTokens(reference.label).join(' '),
    })),
    referencePaths: line.references.map((reference) => pathOf(reference.url, reference.target)),
    source: line,
  };
};

// ---------------------------------------------------------------------------------------------------
// Approved evidence
// ---------------------------------------------------------------------------------------------------

type Role = 'opener' | 'even' | 'odd' | 'table' | 'supplementary';

/** One piece of approved publication text: a line or part of one, with the reference it carries. */
interface ApprovedUnit {
  readonly role: Role;
  readonly tokens: readonly string[];
  readonly reference: CanonicalReference | null;
}

/**
 * What a person approved for one edition, as comparable units.
 *
 * Required: the line introducing the year, both halves of the rule, and the holiday table linked under
 * its label. Supplementary sentences published beside them may be absent, but never altered: an altered
 * one is simply not approved text.
 */
const approvedUnits = (source: KoblenzEditionSource): readonly ApprovedUnit[] => {
  const { publication } = source;
  const tableLabel = canonicalTokens(publication.tableLabel);

  return [
    { role: 'opener', tokens: canonicalTokens(publication.opener), reference: null },
    { role: 'even', tokens: canonicalTokens(publication.evenWeeks), reference: null },
    { role: 'odd', tokens: canonicalTokens(publication.oddWeeks), reference: null },
    {
      role: 'table',
      tokens: tableLabel,
      reference: {
        kind: 'hyperlink',
        identity: identityOf(source.tableUrl, source.tableUrl),
        label: tableLabel.join(' '),
      },
    },
    ...publication.supplementary.map((text) => ({
      role: 'supplementary' as const,
      tokens: canonicalTokens(text),
      reference: null,
    })),
  ];
};

const REQUIRED_ROLES = ['opener', 'even', 'odd', 'table'] as const;

/**
 * The approved publication as one canonical string: what its pinned digest covers.
 *
 * It covers the edition year, the introducing line, both rule halves, the table's label and document
 * identity, and each supplementary sentence, in that order, as canonical tokens. It does not cover the
 * table's bytes (pinned separately as `tableDigest`), markup, formatting, or anything outside the
 * publication.
 */
export const canonicalPublication = (source: KoblenzEditionSource): string =>
  [
    `edition:${source.parityClaim.year}`,
    ...approvedUnits(source).map(
      (unit) =>
        `${unit.role}:${unit.tokens.join(' ')}${
          unit.reference === null ? '' : ` -> ${unit.reference.kind} ${unit.reference.identity}`
        }`,
    ),
  ].join('\n');

const sha256 = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

/** The approved publication's digest, as pinned beside the transcription in `publicationDigest`. */
export const approvedPublicationDigest = (source: KoblenzEditionSource): string =>
  sha256(canonicalPublication(source));

const sameReference = (a: CanonicalReference, b: CanonicalReference): boolean =>
  a.kind === b.kind && a.identity === b.identity && a.label === b.label;

/**
 * The approved units a line consists of, or `null` when it is not approved text.
 *
 * A line is approved when its tokens are a concatenation of approved units — the two rule halves on one
 * line, or the table link on a line of its own apart from the sentence that follows it, say the same —
 * and its references are exactly the ones those units carry. A line with an extra word, a missing word,
 * or a link the approval does not contain is not approved text.
 */
const unitsOf = (line: CanonicalLine, units: readonly ApprovedUnit[]): ApprovedUnit[] | null => {
  if (line.tokens.length === 0) {
    return null;
  }

  // Keep the last unit at each reachable token boundary. Copying whole prefixes here
  // would take quadratic space on a page that repeats approved text on one line.
  const ends = new Map<number, ApprovedUnit>();
  for (let position = 0; position < line.tokens.length; position++) {
    if (position && !ends.has(position)) continue;
    for (const unit of units) {
      const after = position + unit.tokens.length;
      if (
        unit.tokens.length &&
        !ends.has(after) &&
        unit.tokens.every((token, offset) => line.tokens[position + offset] === token)
      ) {
        ends.set(after, unit);
      }
    }
  }

  const covered: ApprovedUnit[] = [];
  for (let end = line.tokens.length; end > 0; ) {
    const unit = ends.get(end);
    if (!unit) return null;
    covered.push(unit);
    end -= unit.tokens.length;
  }
  covered.reverse();
  // Each edition has just one approved reference. Multiplicity and kind still matter.
  let index = 0;
  for (const unit of covered) {
    if (!unit.reference) continue;
    const actual = line.references[index++];
    if (!actual || !sameReference(actual, unit.reference)) return null;
  }
  return index === line.references.length ? covered : null;
};

// ---------------------------------------------------------------------------------------------------
// Publication identification
// ---------------------------------------------------------------------------------------------------

type Placement = 'flow' | 'aside' | 'chrome';
type Element = DocumentLine['element'];

const SECTIONING = new Set(['article', 'aside', 'nav', 'section']);

/**
 * Where on the page a line sits, by HTML's own elements.
 *
 * `chrome` is the site around the page: a `nav`, or a `header` or `footer` belonging to the page rather
 * than to an article or section inside it. A `footer` inside an `article` is that article's own
 * content, as the HTML standard defines it, so a correction published there is not site chrome. An
 * `aside` is content beside the page's flow.
 */
const placementOf = (line: DocumentLine): Placement => {
  const { ancestors } = line;

  for (let index = 0; index < ancestors.length; index++) {
    const name = ancestors[index]?.nodeName;

    if (name === 'nav') {
      return 'chrome';
    }

    if (
      (name === 'header' || name === 'footer') &&
      !ancestors.slice(0, index).some((outer) => SECTIONING.has(outer.nodeName))
    ) {
      return 'chrome';
    }
  }

  return ancestors.some((element) => element.nodeName === 'aside') ? 'aside' : 'flow';
};

const HEADING = /^h[1-6]$/;

const INTRODUCTION = /^(?:grundsätzlich )?gilt für ((?:19|20)\d{2})(?= |$)/u;
// An explicit historical heading governs a region. A qualifier beside a download
// governs one reference. Keep those decisions separate even when the CMS reuses a block.
const HISTORICAL =
  /(?:^| [–:-] )(?:archiv\p{L}*|frühere\p{L}*|historische\p{L}*|ehemalige\p{L}*)(?: |$)/u;
const HEADING_SCOPES = new Set([...SECTIONING, 'header', 'footer', 'main', 'body']);
const RETIRED = new Set([
  'nicht mehr gültig',
  'ungültig',
  'außer kraft',
  'veraltet',
  'abgelaufen',
  'überholt',
  'ersetzt',
]);
const words = (text: string) => text.match(/[\p{L}\p{N}]+/gu)?.join(' ') ?? '';
const qualifier = (text: string) => {
  const value = words(text);
  return value === 'archiv' || RETIRED.has(value.replace(/^archiv /u, ''));
};

const qualifierParts = (text: string) => text.split(/ [–—:([-] /u);

const entryOf = ({ source: { ancestors, element } }: CanonicalLine) =>
  ancestors.findLast((node) => node.nodeName === 'li' || node.nodeName === 'tr') ?? element;

/** Headings may span lines. Only an actual heading or a dedicated section title
 * can govern descendants. A caption within a list or download is never a title. */
const historicalLines = (lines: readonly CanonicalLine[]) => {
  const headings = new Set<Element>();
  const seen = new Set<Element>();
  for (const [index, line] of lines.entries()) {
    const { element, ancestors } = line.source;
    const section = ancestors.findLast((node) => HEADING_SCOPES.has(node.nodeName));
    const next = lines[index + 1];
    const first = section && !seen.has(section);
    if (section) seen.add(section);
    if (line.references.length) continue;
    if (HEADING.test(element.nodeName)) {
      // A heading announcing withdrawal of the annual table is current evidence.
      // A heading labelling a collection of historical downloads has regional scope.
      if (
        HISTORICAL.test(line.text) ||
        (!TABLE_WORDS.test(line.text) && qualifierParts(line.text).some(qualifier))
      )
        headings.add(element);
      continue;
    }
    if (!first || !['section', 'article'].includes(section.nodeName)) continue;
    if (element.nodeName !== 'p' || entryOf(line) !== element || words(line.text) !== 'archiv')
      continue;
    if (
      next &&
      next.source.element !== element &&
      next.source.ancestors.includes(section) &&
      !next.references.length
    )
      headings.add(element);
  }

  const historical = new Set<CanonicalLine>();
  let open: { scope: Element | undefined; rank: number }[] = [];
  for (const line of lines) {
    const { element, ancestors } = line.source;
    open = open.filter((h) => !h.scope || ancestors.includes(h.scope));
    if (HEADING.test(element.nodeName) || headings.has(element)) {
      const scope = ancestors.findLast((node) => HEADING_SCOPES.has(node.nodeName));
      const rank = Number(element.nodeName.slice(1)) || 1;
      open = open.filter((h) => h.scope !== scope || h.rank < rank);
      if (headings.has(element)) open.push({ scope, rank });
    }
    if (open.length) historical.add(line);
  }
  return historical;
};

/** A qualifier must account for the entire text beside a single download. A mixed
 * line stays current and is judged with all its references and prose intact. */
const qualifiedDownload = (line: CanonicalLine) => {
  const ref = line.references[0];
  if (line.references.length !== 1 || ref?.kind !== 'hyperlink' || !ref.label) return false;
  const at = line.text.indexOf(ref.label);
  if (at < 0) return false;
  const before = line.text.slice(0, at).trim();
  const after = line.text.slice(at + ref.label.length).trim();
  if (before || after) return (!before || qualifier(before)) && (!after || qualifier(after));
  const parts = qualifierParts(ref.label);
  return qualifier(parts.at(-1) ?? '') || (parts.length === 2 && qualifier(parts[0] ?? ''));
};

/** A caption on a separate line can bind only to a neighbouring download in
 * the same entry. It cannot consume a second document or a nested statement. */
const documentNotices = (lines: readonly CanonicalLine[], history: ReadonlySet<CanonicalLine>) => {
  const retired = new Set<CanonicalLine>();
  const captions = new Set<CanonicalLine>();
  for (const [index, line] of lines.entries()) {
    if (history.has(line)) continue;
    if (qualifiedDownload(line)) retired.add(line);
    if (line.references.length || !qualifier(line.text)) continue;
    const before = lines[index - 1];
    const after = lines[index + 1];
    const neighbours = HISTORICAL.test(line.text) ? [after, before] : [before, after];
    for (const doc of neighbours) {
      if (
        !doc ||
        history.has(doc) ||
        doc.references.length !== 1 ||
        doc.references[0]?.kind !== 'hyperlink' ||
        !downloadEntry(doc)
      )
        continue;
      const entry = entryOf(line);
      const target = entryOf(doc);
      const shared =
        entry === target ||
        doc.source.ancestors.includes(entry) ||
        line.source.ancestors.includes(target);
      // A detached title in a dedicated section may label the following download.
      const section = line.source.ancestors.at(-2);
      const title =
        section?.nodeName === 'section' &&
        HISTORICAL.test(line.text) &&
        doc === after &&
        doc.source.ancestors.includes(section);
      if (!shared && !title) continue;
      retired.add(doc);
      captions.add(line);
      break;
    }
  }
  return { retired, captions };
};

/** Evidence the approval does not account for, attributed to the edition years it can concern. */
export interface UnaccountedEvidence {
  /** The line, in canonical form. */
  readonly line: string;
  /** The documents the line refers to, each as its kind and resolved identity. */
  readonly references: readonly string[];
  /** Every edition year the evidence is attributed to. */
  readonly years: readonly number[];
  /** Which existing check it bears on: the parity rule, the table link, or both. */
  readonly checks: readonly ('parityRule' | 'tableLink')[];
  readonly reason:
    | 'not approved text inside the publication'
    | 'unapproved content in the year’s section'
    | 'relevant content naming the year'
    | 'relevant content introduced by a line naming the year'
    | 'current withdrawal of a table'
    | 'relevant content outside every section';
}

/** What the page shows for one approved edition. */
export interface EditionReading {
  readonly year: number;
  /** Required approved evidence not found in the year's section. */
  readonly missing: readonly Role[];
  /** Evidence attributed to the year that the approval does not account for. */
  readonly unaccounted: readonly UnaccountedEvidence[];
  /** The parity claim stated by the approved rule lines, when both were found on the page. */
  readonly parityClaim: {
    readonly year: number;
    readonly even: string;
    readonly odd: string;
  } | null;
  /**
   * A digest of what was observed for this year — which required evidence was found, and every line
   * left unaccounted for, in canonical form — for a future refresh to compare between readings.
   *
   * It changes whenever the page's evidence for the year changes, and approves nothing: it is not a
   * verification criterion, and nothing in the runtime adopts a reading because its digest is new. It
   * stays the same across volatile identifiers (`cid`, session tokens), markup, and the removal of an
   * approved supplementary sentence, none of which changes the evidence.
   */
  readonly observedDigest: string;
}

/** One reading of the page, per edition id. */
export type PageReading = ReadonlyMap<string, EditionReading>;

const RULE = /^in (geraden|ungeraden) kalenderwochen : abfuhr (?:der )?(\p{L}+) tonne$/u;
const checksFor = (line: CanonicalLine): UnaccountedEvidence['checks'] => {
  const table =
    line.references.length > 0 ||
    TABLE_WORDS.test(line.text) ||
    line.referencePaths.some((path) => TABLE_WORDS.test(path));
  const parity = SUBJECT.test(line.text) || !table;

  return [...(parity ? (['parityRule'] as const) : []), ...(table ? (['tableLink'] as const) : [])];
};

/** A year in a document name identifies only that download. Directories never assign prose. */
const visibleYears = (line: CanonicalLine) =>
  line.tokens.filter((token) => YEAR_TOKEN.test(token)).map(Number);

const namedYears = (line: CanonicalLine): number[] => {
  const years = new Set(visibleYears(line));
  for (const path of line.referencePaths) {
    const file = path.slice(path.lastIndexOf('/') + 1);
    if (TABLE_WORDS.test(file)) {
      for (const match of file.matchAll(YEAR_IN_PATH)) years.add(Number(match[0]));
    }
  }
  return [...years];
};

// A year in a date can qualify this notice only. Sentence breaks inside a German
// date, including one printed without its year, cannot change its subject.
const DATE = /(?<!\d)\d{1,2} \. \d{1,2} \.(?: ((?:19|20)\d{2})(?!\d))?/gu;
const statementText = (text: string) => text.replace(DATE, '@').replace(/ \.$/u, '');
const singleStatement = (text: string) => !/[.!?;] /u.test(statementText(text));
const ANNOUNCEMENT =
  /^(?:(?:korrektur|berichtigung|neu|änderung)(?: für)?|ab|für) (?:19|20)\d{2}(?:$| :| gilt| gelten)/u;
const OFFICE = /^(?:öffnungszeiten|kundenbüro)(?: |$)/u;
const SERVICE_INFO =
  /(?:kundenbüro|öffnungszeiten|ratgeber|abfuhrpläne| findet [^.]* statt|termine für \d{4} folgen )/u;

// An exemption for a dated event needs a complete, single-stream subject.
// No arbitrary remainder can be ignored before or after it.
const separateStream = (text: string, stream: RegExpExecArray) => {
  const left = text.slice(0, stream.index).trim();
  const right = text.slice(stream.index + stream[0].length).trim();
  if (left === 'am @ entfällt die') return !right;
  if (left === 'am @ fällt die') return right === 'aus';
  if (text.includes('@'))
    return (
      left === 'die' &&
      ['findet am @ statt', 'beginnt am @', 'sind am @ geschlossen'].includes(right)
    );

  // Undated, non-amending information about registrations, guides and other
  // calendars. A list of subjects cannot establish exclusivity.
  if (AMENDMENT.test(text) || /(?:^| )(?:und|sowie|oder|,|\/|&|\+)(?: |$)/u.test(text))
    return false;
  return (
    (!left && !right) ||
    right.startsWith('gilt für ') ||
    /kalender|anmeldung|ratgeber|abfuhrplan/u.test(text)
  );
};

type Scope = 'independent' | 'schedule' | 'unresolved' | 'retired';
const scopeOf = (line: CanonicalLine, attached: boolean): Scope => {
  const text = statementText(line.text);
  const single = singleStatement(line.text);
  if (SUBJECT.test(text) || line.referencePaths.some((path) => TABLE_WORDS.test(path)))
    return 'schedule';
  const stream = OTHER_STREAM.exec(text);
  if (stream && single && (!attached || separateStream(text, stream))) return 'independent';
  if (TABLE_WORDS.test(text) || AMENDMENT.test(text)) return 'schedule';
  if (single && !stream && SERVICE_INFO.test(text)) return 'independent';
  return 'unresolved';
};

const downloadEntry = (line: CanonicalLine) =>
  line.references.length > 0 &&
  line.text === line.references.map((reference) => reference.label).join(' ');

/** A separate historical entry must describe itself, not just mention an old year. */
const separateYear = (line: CanonicalLine) =>
  downloadEntry(line) ||
  (singleStatement(line.text) &&
    /^(?:seit \d{4} gilt |am \d+ \. \d+ \. \d{4} entfiel |im jahr \d{4} war )/u.test(line.text));

interface Publication {
  readonly year: number;
  readonly found: Set<Role>;
  readonly blocks: Set<Element>;
  readonly article: Element | undefined;
  last: number;
}

interface Observation {
  readonly line: CanonicalLine;
  readonly position: number;
  readonly placement: Placement;
  readonly publication: Publication | undefined;
  readonly year: number | undefined;
  readonly named: number[];
  readonly introduced: readonly number[];
  readonly scope: Scope;
}

/**
 * An insertion always affects the interrupted rule. Adjacent material stays local unless
 * it has a separate subject or an affirmative target. An incidental comparison year must
 * never subtract the surrounding publication from the set of possible owners.
 */
const interrupts = ({ publication, position, line }: Observation) =>
  publication && (position <= publication.last || publication.blocks.has(line.source.element));

const reasonOf = (item: Observation): UnaccountedEvidence['reason'] => {
  if (item.scope === 'retired') return 'current withdrawal of a table';
  if (interrupts(item)) return 'not approved text inside the publication';
  if (item.named.length) return 'relevant content naming the year';
  if (item.introduced.length) return 'relevant content introduced by a line naming the year';
  return item.year === undefined
    ? 'relevant content outside every section'
    : 'unapproved content in the year’s section';
};

const ownersOf = (
  item: Observation,
  editions: ReadonlyMap<number, readonly ApprovedUnit[]>,
): number[] => {
  const { line, placement, publication, year, named, introduced } = item;
  const owners = new Set<number>();
  const flow = placement === 'flow';
  const pertains = item.scope === 'schedule';
  if (
    publication &&
    interrupts(item) &&
    (flow || pertains || (placement === 'aside' && item.scope !== 'independent'))
  ) {
    owners.add(publication.year);
  }
  if (item.scope === 'independent') return [...owners];
  if (item.scope === 'retired') {
    for (const owner of named) owners.add(owner);
    return [...owners].sort();
  }
  const targeted = flow && (INTRODUCTION.test(line.text) || ANNOUNCEMENT.test(line.text));
  const target = named.filter((owner) => editions.has(owner));
  if (pertains || targeted) {
    for (const owner of target) owners.add(owner);
    for (const owner of introduced) owners.add(owner);
  }
  if (
    publication &&
    !flow &&
    !named.length &&
    SUBJECT.test(line.text) &&
    AMENDMENT.test(line.text)
  ) {
    owners.add(publication.year);
  }
  const attached =
    placement === 'aside' &&
    publication?.article &&
    line.source.ancestors.includes(publication.article);
  if (flow || attached) {
    // A visible full date can qualify this notice. It cannot change who owns the
    // next line, and only a single, explicitly scoped statement can displace the local year.
    if (publication) {
      for (const date of line.text.matchAll(DATE)) if (date[1]) owners.add(Number(date[1]));
    }
    const otherYear = named.length > 0 && target.length === 0 && separateYear(line);
    const scoped =
      target.some((owner) => owners.has(owner)) &&
      singleStatement(line.text) &&
      !line.tokens.includes(',') &&
      (targeted || /^(?:ab |für |am \d+ \. \d+ \. )\d{4}/u.test(line.text) || downloadEntry(line));
    const embedded = line.references.some((reference) => reference.kind === 'embedded');
    if (year !== undefined && !otherYear && !scoped && (publication || pertains || embedded))
      owners.add(year);
    if (year === undefined && !named.length && pertains)
      for (const owner of editions.keys()) owners.add(owner);
  }
  return [...owners].filter((owner) => editions.has(owner)).sort();
};

/**
 * Read current flow in document order. Every approved opener creates a distinct publication,
 * even when a CMS joins several units on one line. Only annual table references are shared.
 * Defer judging insertions until we know which ones interrupt the printed rule. The last
 * rule line distinguishes insertions from adjacent notices, never ends ownership.
 */
export const readPublications = (
  html: string,
  sources: readonly KoblenzEditionSource[],
  pageUrl: string = KOBLENZ_SCHEDULE_PAGE_URL,
): PageReading => {
  const lines = documentLines(parseHtmlDocument(html), pageUrl).map(canonicalLine);
  const history = historicalLines(lines);
  const { retired, captions } = documentNotices(lines, history);
  // A withdrawal concerns the identified annual document even if the CMS
  // changed the link caption, moved it, or repeated an apparently current copy.
  const tableOwners = new Map(
    sources.map(({ tableUrl, parityClaim }) => [identityOf(tableUrl, tableUrl), parityClaim.year]),
  );
  const unitsByYear = new Map(
    sources.map((source) => [source.parityClaim.year, approvedUnits(source)] as const),
  );
  const supplementary = [...unitsByYear.values()].flatMap((units) =>
    units.filter((unit) => unit.role === 'supplementary'),
  );
  const publications: Publication[] = [];
  const tableOffered = new Set<number>();
  const unknown: Observation[] = [];
  let office: Element | undefined;
  let main: Element | undefined;
  let year: number | undefined;
  let publication: Publication | undefined;
  let introduced: readonly number[] = [];
  const start = (owner: number, position: number, line: CanonicalLine) => {
    year = owner;
    introduced = [];
    publication = {
      year: owner,
      found: new Set(),
      blocks: new Set(),
      article: line.source.ancestors.findLast((node) => node.nodeName === 'article'),
      last: position,
    };
    publications.push(publication);
  };
  for (const [position, line] of lines.entries()) {
    if (history.has(line) || captions.has(line)) continue;
    if (main && !line.source.ancestors.includes(main)) {
      year = undefined;
      publication = undefined;
      introduced = [];
    }
    main = line.source.ancestors.find((node) => node.nodeName === 'main');
    if (office && !line.source.ancestors.includes(office)) office = undefined;
    if (HEADING.test(line.source.element.nodeName)) {
      office = OFFICE.test(line.text)
        ? line.source.ancestors.findLast((node) => node.nodeName === 'section')
        : undefined;
    }
    const scope = retired.has(line) ? 'retired' : scopeOf(line, publication !== undefined);
    const placement =
      office && scope !== 'schedule' && !INTRODUCTION.test(line.text)
        ? 'aside'
        : placementOf(line.source);
    const flow = placement === 'flow';
    const { element } = line.source;
    if (
      flow &&
      HEADING.test(element.nodeName) &&
      line.tokens.length === 1 &&
      YEAR_TOKEN.test(line.text)
    ) {
      year = Number(line.text);
      publication = undefined;
      introduced = [];
      continue;
    }
    if (scope === 'retired') {
      const owner = tableOwners.get(line.references[0]?.identity ?? '');
      unknown.push({
        scope,
        position,
        line,
        placement,
        publication,
        year,
        named: owner === undefined ? [] : [owner],
        introduced: [],
      });
      continue;
    }
    const named = namedYears(line);
    const opening = flow && INTRODUCTION.exec(line.text);
    const owner = opening ? Number(opening[1]) : year;
    const units = unitsOf(
      line,
      owner === undefined ? supplementary : (unitsByYear.get(owner) ?? supplementary),
    );
    if (units) {
      // The cover is also the segmentation. No approved opener can be consumed
      // as part of the preceding rule, even in the middle of a line.
      for (const unit of units) {
        if (unit.role === 'supplementary') continue;
        if (unit.role === 'opener' && flow && owner !== undefined) start(owner, position, line);
        if (unit.role === 'table' && owner !== undefined) tableOffered.add(owner);
        // A foreign introduction is already evidence against its stated year.
        // Do not borrow the continuation even if it matches our own approved rule.
        if (
          (unit.role === 'even' || unit.role === 'odd') &&
          introduced.some((target) => target !== year)
        )
          continue;
        if (flow && publication && !publication.found.has(unit.role)) {
          publication.found.add(unit.role);
          publication.blocks.add(element);
          publication.last = position;
        }
      }
      continue;
    }
    // Even an edited introduction remains a boundary, but supplies no approved role.
    if (opening && owner !== undefined) start(owner, position, line);

    // A standalone approved annual download may be printed once, anywhere current.
    const download = named.find((owner) => {
      const roles = unitsOf(line, unitsByYear.get(owner) ?? []);
      return (
        roles?.some((unit) => unit.role === 'table') &&
        roles.every((unit) => unit.role === 'table' || unit.role === 'supplementary')
      );
    });
    if (download !== undefined) {
      tableOffered.add(download);
      continue;
    }

    if (flow && named.length) {
      const introduces =
        scope !== 'independent' &&
        (ANNOUNCEMENT.test(line.text) || (HEADING.test(element.nodeName) && scope === 'schedule'));
      introduced = introduces ? visibleYears(line) : [];
    }
    unknown.push({ scope, position, line, placement, publication, year, named, introduced });
  }

  const unaccounted = new Map<number, UnaccountedEvidence[]>(
    sources.map((source) => [source.parityClaim.year, []]),
  );
  for (const item of unknown) {
    const { line } = item;
    const years = ownersOf(item, unitsByYear);
    for (const owner of years) {
      unaccounted.get(owner)?.push({
        line: line.text,
        references: line.references.map((reference) => `${reference.kind} ${reference.identity}`),
        years,
        checks: checksFor(line),
        reason: reasonOf(item),
      });
    }
  }
  return new Map(
    sources.map((source) => {
      const { year } = source.parityClaim;
      // An empty lead-in supplies nothing. A single half or even a table makes
      // a publication substantive and obliges it to state the complete rule.
      const own = publications.filter(
        (candidate) =>
          candidate.year === year && [...candidate.found].some((role) => role !== 'opener'),
      );
      const missing = new Set<Role>(tableOffered.has(year) ? [] : ['table']);
      for (const role of ['opener', 'even', 'odd'] as const) {
        if (!own.length || own.some((candidate) => !candidate.found.has(role))) missing.add(role);
      }
      const units = unitsByYear.get(year) ?? [];
      const ruleOf = (role: 'even' | 'odd') =>
        missing.has(role)
          ? null
          : RULE.exec(units.find((unit) => unit.role === role)?.tokens.join(' ') ?? '');
      const even = ruleOf('even');
      const odd = ruleOf('odd');
      const evidence = unaccounted.get(year) ?? [];
      const reported = REQUIRED_ROLES.filter((role) => missing.has(role));

      return [
        source.editionId,
        {
          year,
          missing: reported,
          unaccounted: evidence,
          parityClaim:
            even?.[1] === 'geraden' && odd?.[1] === 'ungeraden' && even[2] && odd[2]
              ? { year, even: even[2], odd: odd[2] }
              : null,
          observedDigest: sha256(
            JSON.stringify({
              year,
              publications: own.length,
              missing: reported,
              unaccounted: evidence
                .map((entry) => `${entry.line} ${entry.references.join(' ')}`)
                .sort(),
            }),
          ),
        },
      ] as const;
    }),
  );
};
