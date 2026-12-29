import { sync } from 'node-ical';
import { type CollectionSourceManifest, SourceFailureError } from '../source';

/**
 * RFC 5545 parsing and calendar-level attestation.
 *
 * Only `node-ical`'s string-parsing API is used. Its URL-fetching helpers are deliberately avoided,
 * because retrieval has to stay inside the bounded, allowlisted boundary in `./retrieval`.
 *
 * The parse result is narrowed with explicit runtime guards rather than trusted through the library's
 * type declarations: it is untrusted third-party output describing untrusted third-party input.
 */

/** One upstream `VEVENT`, reduced to the members normalization is allowed to see. */
export interface CalendarEntry {
  readonly summary: string;
  readonly location: string | undefined;
  /** `true` for a `VALUE=DATE` entry. This is the timing-form discriminator. */
  readonly isDateOnly: boolean;
  /**
   * Read from the property text itself, never from the parser's `Date` and never from the host zone.
   *
   * A date-time is only ever an explicit UTC instant (`…Z`), so `start` is exactly that instant. A date is the
   * calendar date as written, held at local midnight because that is how every reader of an all-day `Date`
   * here takes its date back out; no instant is ever derived from it.
   */
  readonly start: Date;
  /**
   * The attested `DTEND`, in the same value type as `DTSTART`, or `undefined` when the entry has none. Only an
   * all-day entry may omit it: a timed entry without an attested end is refused while parsing.
   */
  readonly end: Date | undefined;
  /**
   * Never an identity input and never leaves the adapter. It scopes revision evidence: `SEQUENCE` and
   * `LAST-MODIFIED` only order two versions of the **same** upstream entry.
   */
  readonly uid: string;
  /**
   * `cancelled` is the operator stating, inside its own file, that this collection does not happen. Absent
   * means confirmed, as RFC 5545 reads a `VEVENT` without `STATUS`.
   */
  readonly status: 'confirmed' | 'cancelled';
  /** RFC 5545 `SEQUENCE`, `0` when absent. */
  readonly sequence: number;
  /** RFC 5545 `LAST-MODIFIED`, when the source states one. */
  readonly lastModified: Date | undefined;
}

export interface ParsedCalendar {
  /** The zone the calendar itself attested, already checked against the manifest. */
  readonly timeZone: string;
  readonly entries: readonly CalendarEntry[];
}

const ZONE_DECLARATION = /^X-WR-TIMEZONE[;:]/i;

const VEVENT_BEGIN = /^BEGIN:VEVENT\s*$/i;

const VEVENT_END = /^END:VEVENT\s*$/i;

const VCALENDAR_BEGIN = /^BEGIN:VCALENDAR\s*$/i;

const VCALENDAR_END = /^END:VCALENDAR\s*$/i;

const SEQUENCE_VALUE = /^\d{1,9}$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * A `TextDecoder` already strips a byte-order mark, but a calendar handed over as a string can still
 * carry one as a literal character, which would make the first property name unrecognizable.
 */
const stripBom = (body: string): string => (body.startsWith('﻿') ? body.slice(1) : body);

/**
 * Joins RFC 5545 folded continuation lines, which begin with a space or a tab. Needed so a property
 * split across lines is counted once and recognized at all.
 */
const unfold = (body: string): string[] => {
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  const unfolded: string[] = [];

  for (const line of lines) {
    const previous = unfolded.at(-1);

    if ((line.startsWith(' ') || line.startsWith('\t')) && previous !== undefined) {
      unfolded[unfolded.length - 1] = previous + line.slice(1);
      continue;
    }

    unfolded.push(line);
  }

  return unfolded;
};

const countMatches = (lines: readonly string[], pattern: RegExp): number =>
  lines.filter((line) => pattern.test(line)).length;

/** `SUMMARY`/`LOCATION` arrive as a plain string, or as `{ params, val }` when parameters are present. */
const unwrapText = (value: unknown): string | undefined => {
  if (typeof value === 'string') {
    return value;
  }

  if (isRecord(value) && typeof value.val === 'string') {
    return value.val;
  }

  return undefined;
};

const isUsableDate = (value: unknown): value is Date =>
  value instanceof Date && Number.isFinite(value.getTime());

const readDeclaredZone = (parsed: Record<string, unknown>): string | undefined => {
  const calendar = parsed.vcalendar;

  if (!isRecord(calendar)) {
    return undefined;
  }

  return unwrapText(calendar['WR-TIMEZONE'])?.trim();
};

/** One content line of a `VEVENT`, split into its name, its parameters, and its raw value. */
interface RawProperty {
  readonly params: ReadonlyMap<string, string>;
  readonly value: string;
}

/** The properties a `VEVENT` itself carries, by upper-case name. Nested components are not included. */
type RawEvent = ReadonlyMap<string, readonly RawProperty[]>;

/** Splits `NAME;PARAM=x;PARAM="y:z":value` at the first colon that is not inside a quoted parameter. */
const splitContentLine = (line: string): { name: string; property: RawProperty } | undefined => {
  let quoted = false;

  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];

    if (character === '"') {
      quoted = !quoted;
    } else if (character === ':' && !quoted) {
      const [rawName = '', ...rawParams] = line.slice(0, index).split(';');
      const params = new Map<string, string>();

      for (const param of rawParams) {
        const separator = param.indexOf('=');

        if (separator > 0) {
          params.set(param.slice(0, separator).toUpperCase(), param.slice(separator + 1));
        }
      }

      return { name: rawName.toUpperCase(), property: { params, value: line.slice(index + 1) } };
    }
  }

  return undefined;
};

/** RFC 5545 TEXT unescaping, so a raw `UID` can be matched against the parser's unescaped one. */
const unescapeText = (value: string): string =>
  value.replace(/\\([\\;,nN])/g, (_match, escaped: string) =>
    escaped === 'n' || escaped === 'N' ? '\n' : escaped,
  );

/**
 * Every `VEVENT`'s own properties, read from the unfolded text and keyed by its `UID`.
 *
 * The parsed object reduces each value to a `Date`, and how it builds that `Date` depends on the value type,
 * on `Z`, on `TZID`, and — for a floating value — on the zone the process happens to run in. What a value
 * *is* can only be read from the text, so that is where it is read. Properties of a nested component such as
 * `VALARM` belong to that component and are skipped.
 */
const readRawEvents = (lines: readonly string[]): ReadonlyMap<string, RawEvent> => {
  const events = new Map<string, RawEvent>();
  let current: Map<string, RawProperty[]> | undefined;
  let nested = 0;

  for (const line of lines) {
    if (VEVENT_BEGIN.test(line)) {
      current = new Map();
      nested = 0;
      continue;
    }

    if (current === undefined) {
      continue;
    }

    if (VEVENT_END.test(line)) {
      const uid = current.get('UID')?.[0]?.value;

      // Two blocks under one `UID` would let one block's values be checked in place of the other's.
      if (uid === undefined || events.has(unescapeText(uid))) {
        throw new SourceFailureError('parse-failed');
      }

      events.set(unescapeText(uid), current);
      current = undefined;
      continue;
    }

    if (/^BEGIN:/i.test(line)) {
      nested += 1;
      continue;
    }

    if (/^END:/i.test(line)) {
      nested -= 1;
      continue;
    }

    const split = nested === 0 ? splitContentLine(line) : undefined;

    if (split !== undefined) {
      current.set(split.name, [...(current.get(split.name) ?? []), split.property]);
    }
  }

  return events;
};

/** The only recurrence-bearing properties RFC 5545 defines. None is supported, so any one refuses the entry. */
const RECURRENCE_PROPERTIES = ['RRULE', 'RDATE', 'EXDATE', 'RECURRENCE-ID'] as const;

const DATE_VALUE = /^(\d{4})(\d{2})(\d{2})$/;

const UTC_DATE_TIME_VALUE = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/;

/**
 * One `DTSTART` or `DTEND`, read from its text.
 *
 * A date is accepted as written. A date-time is accepted **only** as an explicit UTC instant: a floating value
 * has no instant at all and the parser reads it in the host zone, and a `TZID` value would depend on how the
 * parser resolves that zone. Every timed value the operator publishes is `…Z`, so anything else is a change in
 * the source that has to fail loudly rather than be read differently on different servers.
 */
const readTemporal = (
  property: RawProperty,
): { readonly kind: 'date' | 'date-time'; readonly value: Date } => {
  const valueType = property.params.get('VALUE')?.toUpperCase();
  const date = DATE_VALUE.exec(property.value);

  if (date !== null && (valueType === undefined || valueType === 'DATE')) {
    const [, year, month, day] = date;
    const value = new Date(Number(year), Number(month) - 1, Number(day));

    // The local constructor rolls an impossible day over too, so the date is read back the same way.
    if (
      value.getFullYear() !== Number(year) ||
      value.getMonth() !== Number(month) - 1 ||
      value.getDate() !== Number(day)
    ) {
      throw new SourceFailureError('event-invalid');
    }

    return { kind: 'date', value };
  }

  const instant = UTC_DATE_TIME_VALUE.exec(property.value);

  if (
    instant !== null &&
    (valueType === undefined || valueType === 'DATE-TIME') &&
    !property.params.has('TZID')
  ) {
    const [, year, month, day, hour, minute, second] = instant;
    const value = new Date(
      Date.UTC(
        Number(year),
        Number(month) - 1,
        Number(day),
        Number(hour),
        Number(minute),
        Number(second),
      ),
    );

    // `Date.UTC` silently rolls an impossible field over into the next one, so the value is read back.
    if (value.toISOString().slice(0, 19).replace(/[-:]/g, '') !== property.value.slice(0, 15)) {
      throw new SourceFailureError('event-invalid');
    }

    return { kind: 'date-time', value };
  }

  throw new SourceFailureError('event-invalid');
};

/**
 * The attested start and end of one entry, from its own text.
 *
 * Exactly one `DTSTART`, at most one `DTEND` of the same value type, and no `DURATION`: the verified source
 * states every window by its two ends, and a duration is a second way to say the same thing that this ingestion
 * would otherwise have to resolve. A timed entry must state its end.
 */
const readSpan = (
  raw: RawEvent,
  parsedKind: 'date' | 'date-time',
): { readonly start: Date; readonly end: Date | undefined } => {
  const starts = raw.get('DTSTART') ?? [];
  const ends = raw.get('DTEND') ?? [];
  const [startProperty] = starts;

  if (
    startProperty === undefined ||
    starts.length !== 1 ||
    ends.length > 1 ||
    raw.has('DURATION')
  ) {
    throw new SourceFailureError('event-invalid');
  }

  const start = readTemporal(startProperty);
  const [endProperty] = ends;
  const end = endProperty === undefined ? undefined : readTemporal(endProperty);

  // The parser's reading of the value type has to agree with the text's, or one of them is wrong.
  if (start.kind !== parsedKind || (end !== undefined && end.kind !== start.kind)) {
    throw new SourceFailureError('event-invalid');
  }

  if (start.kind === 'date-time' && end === undefined) {
    throw new SourceFailureError('event-invalid');
  }

  return { start: start.value, end: end?.value };
};

/** The one value of a property the entry may state at most once; stated twice, the entry is refused. */
const onlyOne = (raw: RawEvent, name: string): RawProperty | undefined => {
  const properties = raw.get(name) ?? [];

  if (properties.length > 1) {
    throw new SourceFailureError('event-invalid');
  }

  return properties[0];
};

const textOf = (raw: RawEvent, name: string): string | undefined => {
  const property = onlyOne(raw, name);

  return property === undefined ? undefined : unescapeText(property.value);
};

/**
 * `LAST-MODIFIED` orders two versions of an entry, so it has to be one instant on every host: RFC 5545 requires
 * it in UTC, and a value in any other form is refused rather than read in the zone the process runs in.
 */
const instantOf = (raw: RawEvent, name: string): Date | undefined => {
  const property = onlyOne(raw, name);

  if (property === undefined) {
    return undefined;
  }

  const temporal = readTemporal(property);

  if (temporal.kind !== 'date-time') {
    throw new SourceFailureError('event-invalid');
  }

  return temporal.value;
};

const toEntry = (event: Record<string, unknown>, raw: RawEvent | undefined): CalendarEntry => {
  // The verified source contains no recurrence. Rather than half-support `RRULE`, an entry carrying
  // one fails: expanding it wrongly would invent collection dates.
  if (
    event.rrule !== undefined ||
    event.recurrences !== undefined ||
    event.exdate !== undefined ||
    event.recurrenceid !== undefined ||
    RECURRENCE_PROPERTIES.some((name) => raw?.has(name) === true)
  ) {
    throw new SourceFailureError('recurrence-unsupported');
  }

  // The parser keys events by `UID`, so every parsed entry has exactly one raw block; a missing one means the
  // two readings of the file disagree about what it contains.
  if (raw === undefined) {
    throw new SourceFailureError('parse-failed');
  }

  const datetype = event.datetype;
  const start = event.start;
  const end = event.end;

  if (
    (datetype !== 'date' && datetype !== 'date-time') ||
    !isUsableDate(start) ||
    (end !== undefined && !isUsableDate(end)) ||
    typeof event.uid !== 'string' ||
    (raw.get('UID') ?? []).length !== 1
  ) {
    throw new SourceFailureError('event-invalid');
  }

  // Every property a decision depends on is read from the entry's own text, and only when it is stated once.
  // The parsed object keeps one of two repeated values and drops the other without a trace, so a file stating
  // `STATUS:CONFIRMED` and `STATUS:CANCELLED` would be read as whichever the library kept.
  const summary = textOf(raw, 'SUMMARY')?.trim();
  const location = textOf(raw, 'LOCATION');
  const rawStatus = textOf(raw, 'STATUS')?.trim().toUpperCase();
  const sequenceText = textOf(raw, 'SEQUENCE')?.trim();
  const lastModified = instantOf(raw, 'LAST-MODIFIED');

  if (summary === undefined || summary === '') {
    throw new SourceFailureError('event-invalid');
  }

  // A status this ingestion cannot act on — `TENTATIVE`, or anything unknown — is refused rather than read
  // as confirmed: presenting a provisional collection as a scheduled one is the failure this boundary exists
  // to prevent.
  if (rawStatus !== undefined && rawStatus !== 'CONFIRMED' && rawStatus !== 'CANCELLED') {
    throw new SourceFailureError('event-invalid');
  }

  if (sequenceText !== undefined && !SEQUENCE_VALUE.test(sequenceText)) {
    throw new SourceFailureError('event-invalid');
  }

  const span = readSpan(raw, datetype);

  return {
    summary,
    location,
    isDateOnly: datetype === 'date',
    start: span.start,
    end: span.end,
    uid: event.uid,
    status: rawStatus === 'CANCELLED' ? 'cancelled' : 'confirmed',
    sequence: sequenceText === undefined ? 0 : Number(sequenceText),
    lastModified,
  };
};

/**
 * Whether the text is one whole calendar: it opens and closes exactly one `VCALENDAR`, and every `VEVENT`
 * it opens it also closes.
 *
 * The parser accepts a body cut off mid-transfer and returns whatever entries it reached, which would make a
 * truncated download read as a short calendar — and a short calendar replacing a complete one removes every
 * collection after the cut. The framing is the one completeness evidence RFC 5545 itself provides.
 */
const isWholeCalendar = (lines: readonly string[]): boolean => {
  const content = lines.filter((line) => line.trim() !== '');

  return (
    content.length >= 2 &&
    VCALENDAR_BEGIN.test(content[0] ?? '') &&
    VCALENDAR_END.test(content.at(-1) ?? '') &&
    countMatches(content, VCALENDAR_BEGIN) === 1 &&
    countMatches(content, VCALENDAR_END) === 1 &&
    countMatches(content, VEVENT_BEGIN) === countMatches(content, VEVENT_END)
  );
};

/**
 * Parses a calendar and attests its declared zone before any entry is returned, so a file with a bad
 * zone yields no event at all rather than a plausible-looking date derived under the wrong assumption.
 */
export const parseCalendar = (
  rawBody: string,
  manifest: CollectionSourceManifest,
): ParsedCalendar => {
  const body = stripBom(rawBody);
  const lines = unfold(body);

  if (!isWholeCalendar(lines)) {
    throw new SourceFailureError('calendar-incomplete');
  }

  // Counted from the raw text because `node-ical` collapses a repeated property into a single key, so
  // a duplicated declaration is invisible in the parsed object. Two conflicting declarations mean the
  // file does not actually attest one zone, and picking either would be a guess.
  const declarations = countMatches(lines, ZONE_DECLARATION);

  if (declarations === 0) {
    throw new SourceFailureError('zone-missing');
  }

  if (declarations > 1) {
    throw new SourceFailureError('zone-duplicated');
  }

  let parsed: unknown;

  try {
    parsed = sync.parseICS(body);
  } catch {
    throw new SourceFailureError('parse-failed');
  }

  if (!isRecord(parsed)) {
    throw new SourceFailureError('parse-failed');
  }

  const timeZone = readDeclaredZone(parsed);

  // Equality against the manifest, never substitution of it. Falling back to the manifest zone would
  // apply an assumption the source has stopped supporting, which is how every timed date in a
  // schedule shifts by a day with nothing to signal it.
  if (timeZone === undefined || timeZone === '' || timeZone !== manifest.timeZone) {
    throw new SourceFailureError('zone-mismatch');
  }

  const entries: CalendarEntry[] = [];
  const rawEvents = readRawEvents(lines);

  for (const value of Object.values(parsed)) {
    if (isRecord(value) && value.type === 'VEVENT') {
      entries.push(
        toEntry(value, typeof value.uid === 'string' ? rawEvents.get(value.uid) : undefined),
      );
    }
  }

  // The parse result is keyed by `UID`, so two entries sharing a `UID` would silently collapse into
  // one and shorten the schedule. Comparing against the raw block count makes that loud.
  if (entries.length !== countMatches(lines, VEVENT_BEGIN)) {
    throw new SourceFailureError('parse-failed');
  }

  return { timeZone, entries };
};
