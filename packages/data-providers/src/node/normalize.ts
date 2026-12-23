import { type CollectionEvent, CollectionEventSchema, type WasteType } from '@abfall-radar/domain';
import { differenceInCalendarDays } from 'date-fns';
import {
  type CollectionSourceManifest,
  type ReviewedAllDayEntry,
  SourceFailureError,
} from '../source';
import type { CalendarEntry, ParsedCalendar } from './calendar';
import {
  buildCanonicalIdentity,
  createEventId,
  type DigestFn,
  type EventIdentity,
  normalizeLocationName,
  sha256Digest,
  type TimingKind,
  toUtcInstant,
} from './event-identity';

/**
 * Turns attested calendar entries into validated domain events.
 *
 * Manifest- and mapping-driven, so it carries no municipal name of its own: the summaries, the URLs,
 * and the area naming all live in the provider adapter that supplies them.
 *
 * Nothing here is best-effort. An entry that cannot produce a valid variant fails the whole refresh,
 * because a partial schedule is indistinguishable from a complete one to the person reading it, and
 * that is the most damaging failure this ingestion can have.
 */

export type CollectionMode = 'curbside' | 'mobile_drop_off';

export interface SummaryMappingEntry {
  /** More than one when a single official entry announces more than one collection. */
  readonly wasteTypes: readonly WasteType[];
  readonly timingKind: TimingKind;
  readonly collectionMode: CollectionMode;
}

export type SummaryMapping = ReadonlyMap<string, SummaryMappingEntry>;

const formatters = new Map<string, Intl.DateTimeFormat>();

/**
 * The calendar and numbering system are pinned so no ambient locale can change the parts, and the
 * formatter is cached because one is built per refresh otherwise.
 */
const formatterFor = (timeZone: string): Intl.DateTimeFormat => {
  const cached = formatters.get(timeZone);

  if (cached !== undefined) {
    return cached;
  }

  let created: Intl.DateTimeFormat;

  try {
    created = new Intl.DateTimeFormat('en-US', {
      timeZone,
      calendar: 'gregory',
      numberingSystem: 'latn',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  } catch {
    throw new SourceFailureError('zone-mismatch');
  }

  formatters.set(timeZone, created);

  return created;
};

/**
 * Reads the `year`, `month`, and `day` parts in the attested zone. A formatted string is never parsed,
 * and the date is never derived in UTC or in the server's local zone: either would silently shift any
 * window near midnight onto the wrong day.
 */
const toLocalDateInZone = (instant: Date, timeZone: string): string => {
  const parts = formatterFor(timeZone).formatToParts(instant);
  const read = (type: Intl.DateTimeFormatPartTypes): string | undefined =>
    parts.find((part) => part.type === type)?.value;

  const year = read('year');
  const month = read('month');
  const day = read('day');

  if (year === undefined || month === undefined || day === undefined) {
    throw new SourceFailureError('event-invalid');
  }

  return `${year.padStart(4, '0')}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
};

/**
 * An all-day date is preserved exactly as written. `node-ical` builds a `VALUE=DATE` start with the
 * local-time constructor, so its *local* components are the calendar date; reading UTC here would move
 * the date a day earlier for any process zone east of UTC.
 */
const toLocalDateFromAllDay = (start: Date): string => {
  const year = String(start.getFullYear()).padStart(4, '0');
  const month = String(start.getMonth() + 1).padStart(2, '0');
  const day = String(start.getDate()).padStart(2, '0');

  return `${year}-${month}-${day}`;
};

interface NormalizedTiming {
  readonly date: string;
  readonly timing: CollectionEvent['timing'];
  readonly locationName: string | null;
}

/** What may follow the area name on a curbside label: nothing, a parenthesis, or a slash-joined pair. */
const QUALIFIER_SEPARATOR = /^(?:| \(.*\)| \/ .+)$/;

const normalizeAllDay = (
  entry: CalendarEntry,
  manifest: CollectionSourceManifest,
): NormalizedTiming => {
  // The verified source uses `LOCATION` for two different things depending on the timing form: on a
  // curbside entry it repeats the collection-area label, while on a timed entry it names a real place to
  // travel to. Only the first is redundant, and only the first is tolerated.
  //
  // The label is the area name, optionally followed by the operator's own qualification of which streets
  // the round covers: `Güls 1 (nördlich und einschließlich der Straße "Am Mühlbach")`, `Niederberg /
  // Neudorf`. Checked across the operator's 33 published 2026 calendars, 1578 of 1578 curbside locations
  // begin with the area name — 1128 exactly, the rest followed by ` (` or ` / ` — and one area writes it
  // in lower case, which is why the comparison folds case.
  //
  // What the rule still refuses is what it was written for: a location that does **not** begin with the
  // area name is a real place to travel to, and dropping it would turn "bring this somewhere" into "put
  // the bin out". Every drop-off place in this source — `Kirmesplatz (Am Ufer)`, `Am Löwentor`,
  // `Schadstoffsammelstelle` — fails that test and therefore still fails the refresh if it ever appears
  // on a curbside entry.
  //
  // The value arrives already unwrapped from its parameters and RFC 5545 unescaped by the parser.
  //
  // A manifest may record further exact spellings the operator uses for this one area — Horchheimer Höhe is
  // published as `Horcheimer Höhe` on every curbside entry of both years. Each alias is checked by the same
  // rule as the official name, so a place that names neither still fails.
  if (entry.location !== undefined) {
    const label = normalizeLocationName(entry.location);
    const qualifiedBy = (name: string): boolean => {
      const areaLabel = normalizeLocationName(name);

      return (
        label.toLowerCase().startsWith(areaLabel.toLowerCase()) &&
        QUALIFIER_SEPARATOR.test(label.slice(areaLabel.length))
      );
    };
    const qualified = [manifest.areaName, ...(manifest.curbsideLabelAliases ?? [])].some(
      qualifiedBy,
    );

    if (label === '' || !qualified) {
      throw new SourceFailureError('event-invalid');
    }
  }

  // The span is measured in whole calendar days, never in elapsed time. A one-day all-day event spanning
  // a daylight-saving transition is 23 or 25 hours long, so comparing elapsed milliseconds against 24
  // hours would both reject a valid event across a fall-back date and accept an end that precedes its
  // start. `differenceInCalendarDays` compares local calendar dates, which is immune to both.
  //
  // Accepted spans, given how the parser represents each case:
  //   1 day  — either an explicit exclusive `DTEND` on the next calendar date, or no `DTEND` at all: for
  //            a `VALUE=DATE` entry the parser applies the RFC 5545 one-day default, so the two are
  //            indistinguishable here and both describe a single day;
  //   0 days — the parser's representation of an unattested end for a *timed* value. Tolerated so this
  //            check never depends on which of the two defaulting rules the parser applied.
  // A negative span is backwards, and more than one day would under-report a multi-day collection.
  if (entry.end !== undefined) {
    const spanDays = differenceInCalendarDays(entry.end, entry.start);

    if (spanDays < 0 || spanDays > 1) {
      throw new SourceFailureError('event-invalid');
    }
  }

  return {
    date: toLocalDateFromAllDay(entry.start),
    timing: { kind: 'all_day' },
    locationName: null,
  };
};

const normalizeTimeWindow = (entry: CalendarEntry, timeZone: string): NormalizedTiming => {
  // A positive window is required, not merely a present `end`. When `DTEND` is absent `node-ical`
  // synthesizes `end === start`, so an unattested window is indistinguishable from a zero-length one —
  // and neither is an actionable instruction to show up somewhere. Accepting the synthesized value
  // would emit exactly the half-populated drop-off this ingestion exists to refuse.
  if (entry.end === undefined || entry.end.getTime() <= entry.start.getTime()) {
    throw new SourceFailureError('event-invalid');
  }

  const locationName = entry.location === undefined ? '' : normalizeLocationName(entry.location);

  // A mobile drop-off without a place is the dangerous half-populated case: a surface would render
  // "bring this somewhere" without saying where.
  if (locationName === '') {
    throw new SourceFailureError('event-invalid');
  }

  return {
    date: toLocalDateInZone(entry.start, timeZone),
    timing: {
      kind: 'time_window',
      startsAt: toUtcInstant(entry.start),
      endsAt: toUtcInstant(entry.end),
      timeZone,
    },
    locationName,
  };
};

/**
 * The reviewed reading of a timed entry as an all-day collection, when one exists and still matches.
 *
 * Every member has to agree: the summary, the area label in `LOCATION`, both instants exactly as written, and the
 * local date the instant falls on in the attested zone. The label is compared exactly — the tolerance the ordinary
 * all-day rule gives curbside labels (a qualifier, another case, no `LOCATION` at all) is for entries whose timing
 * the file itself states, and is not extended to an entry read against its stated timing. An entry that was edited in any way no longer matches and is refused by
 * the ordinary rule, so a review can never be stretched over content nobody looked at.
 */
const reviewedAllDayFor = (
  entry: CalendarEntry,
  manifest: CollectionSourceManifest,
  timeZone: string,
): ReviewedAllDayEntry | undefined => {
  if (entry.end === undefined) {
    return undefined;
  }

  const startsAt = toUtcInstant(entry.start);
  const endsAt = toUtcInstant(entry.end);

  return manifest.reviewedAllDayEntries?.find(
    (reviewed) =>
      reviewed.summary === entry.summary &&
      entry.location !== undefined &&
      normalizeLocationName(entry.location) === normalizeLocationName(reviewed.location) &&
      reviewed.startsAt === startsAt &&
      reviewed.endsAt === endsAt &&
      toLocalDateInZone(entry.start, timeZone) === reviewed.date,
  );
};

/** How one upstream entry is versioned, so two retrievals of an edition can be put in order. */
export interface EntryRevision {
  readonly sequence: number;
  readonly lastModified: string | undefined;
}

/**
 * One retrieval of one edition, normalized.
 *
 * `events` are the collections the file confirms. `cancelledEventIds` are identities the file explicitly
 * marks `STATUS:CANCELLED`; they are statements, not omissions, and are the only removal evidence one
 * edition can give about a collection another edition publishes. `revisions` is the versioning evidence per
 * upstream entry.
 */
export interface NormalizedEdition {
  readonly events: readonly CollectionEvent[];
  readonly cancelledEventIds: readonly string[];
  readonly revisions: ReadonlyMap<string, EntryRevision>;
  /** What each upstream entry states, by `UID`: the lineage that orders and resolves it across retrievals. */
  readonly statements: ReadonlyMap<string, EntryStatement>;
}

/**
 * What one upstream entry, identified by its `UID`, states in one retrieval.
 *
 * The `UID` is the operator's identity for an entry across its versions; the event ids are the content
 * identities it currently describes — one per waste type a combined entry announces. A later version of the same
 * `UID` replaces everything an earlier version stated, wherever it was published, which is how a moved or
 * cancelled collection supersedes its earlier date instead of appearing next to it.
 */
export interface EntryStatement {
  readonly uid: string;
  readonly revision: EntryRevision;
  readonly status: 'confirmed' | 'cancelled';
  /** Content identities, with the local date each one falls on. */
  readonly occurrences: readonly { readonly eventId: string; readonly date: string }[];
}

export interface NormalizeCalendarOptions {
  readonly manifest: CollectionSourceManifest;
  readonly mapping: SummaryMapping;
  readonly calendar: ParsedCalendar;
  /** Overridden only by tests, to force a digest collision deterministically. */
  readonly digest?: DigestFn;
}

export const normalizeEdition = ({
  manifest,
  mapping,
  calendar,
  digest = sha256Digest,
}: NormalizeCalendarOptions): NormalizedEdition => {
  const collected = new Map<string, { canonical: string; event: CollectionEvent }>();
  const cancelled = new Map<string, string>();
  const revisions = new Map<string, EntryRevision>();
  const statements = new Map<string, EntryStatement>();

  for (const entry of calendar.entries) {
    const revision: EntryRevision = {
      sequence: entry.sequence,
      lastModified: entry.lastModified === undefined ? undefined : toUtcInstant(entry.lastModified),
    };
    const occurrences: { eventId: string; date: string }[] = [];

    revisions.set(entry.uid, revision);

    const mapped = mapping.get(entry.summary);

    // An unmapped summary is an outage for this source, on purpose: ingestion never drops an entry it
    // does not understand, because a silently shortened schedule reads as a complete one.
    if (mapped === undefined) {
      throw new SourceFailureError('summary-unmapped');
    }

    const declaredKind: TimingKind = entry.isDateOnly ? 'all_day' : 'time_window';
    const reviewed =
      declaredKind === 'time_window' && mapped.timingKind === 'all_day'
        ? reviewedAllDayFor(entry, manifest, calendar.timeZone)
        : undefined;
    const timingKind: TimingKind = reviewed === undefined ? declaredKind : 'all_day';

    // The timing form follows the calendar value type and the mode follows the mapping table. When the
    // two disagree the source has changed in a way the mapping no longer describes — unless a person
    // reviewed exactly this entry and recorded the date it describes.
    if (timingKind !== mapped.timingKind) {
      throw new SourceFailureError('timing-mode-mismatch');
    }

    const normalized: NormalizedTiming =
      reviewed !== undefined
        ? { ...normalizeAllDay({ ...entry, end: undefined }, manifest), date: reviewed.date }
        : timingKind === 'all_day'
          ? normalizeAllDay(entry, manifest)
          : normalizeTimeWindow(entry, calendar.timeZone);

    for (const wasteType of mapped.wasteTypes) {
      const identity: EventIdentity = {
        providerId: manifest.providerId,
        serviceAreaId: manifest.serviceAreaId,
        wasteType,
        date: normalized.date,
        timingKind,
        startsAt: normalized.timing.kind === 'time_window' ? normalized.timing.startsAt : null,
        endsAt: normalized.timing.kind === 'time_window' ? normalized.timing.endsAt : null,
        timeZone: normalized.timing.kind === 'time_window' ? normalized.timing.timeZone : null,
        locationName: normalized.locationName,
      };

      const canonical = buildCanonicalIdentity(identity);
      const id = createEventId(identity, digest);

      const shared = {
        id,
        // The API maps this onto `serviceAreaId`; the domain member keeps its existing name.
        districtId: manifest.serviceAreaId,
        type: wasteType,
        date: normalized.date,
        title: entry.summary,
        source: 'municipal_ics',
      } as const;

      const candidate =
        normalized.timing.kind === 'time_window' && normalized.locationName !== null
          ? {
              ...shared,
              collectionMode: mapped.collectionMode,
              timing: normalized.timing,
              location: { name: normalized.locationName },
            }
          : { ...shared, collectionMode: mapped.collectionMode, timing: normalized.timing };

      // The last gate: whatever the mapping and the source agreed on still has to be a valid domain
      // variant, and a rejection fails the refresh rather than emitting a half-populated event.
      const result = CollectionEventSchema.safeParse(candidate);

      if (!result.success) {
        throw new SourceFailureError('event-invalid');
      }

      occurrences.push({ eventId: id, date: normalized.date });

      if (entry.status === 'cancelled') {
        const previous = cancelled.get(id);

        if (previous !== undefined && previous !== canonical) {
          throw new SourceFailureError('identity-collision');
        }

        cancelled.set(id, canonical);
        continue;
      }

      const existing = collected.get(id);

      if (existing !== undefined) {
        // Equal identity means the same event arrived twice, which collapses. A different identity
        // under the same id is a truncated-digest collision: negligible, but collapsing it would drop
        // a real collection, so it fails loudly instead.
        if (existing.canonical === canonical) {
          continue;
        }

        throw new SourceFailureError('identity-collision');
      }

      collected.set(id, { canonical, event: result.data });
    }

    statements.set(entry.uid, { uid: entry.uid, revision, status: entry.status, occurrences });
  }

  // One file confirming and cancelling the same collection contradicts itself, and either reading would be
  // a guess about which entry the operator meant. The edition is refused instead.
  for (const id of cancelled.keys()) {
    if (collected.has(id)) {
      throw new SourceFailureError('event-invalid');
    }
  }

  return {
    events: [...collected.values()].map(({ event }) => event).toSorted(compareCollectionEvents),
    cancelledEventIds: [...cancelled.keys()].toSorted(),
    revisions,
    statements,
  };
};

/** Date, then waste type, then identifier: the one order every official schedule is returned in. */
export const compareCollectionEvents = (left: CollectionEvent, right: CollectionEvent): number =>
  left.date.localeCompare(right.date) ||
  left.type.localeCompare(right.type) ||
  left.id.localeCompare(right.id);

/**
 * The confirmed events of a calendar. A `STATUS:CANCELLED` entry is validated like any other and then
 * left out, because it announces that a collection does **not** happen.
 */
export const normalizeCalendar = (options: NormalizeCalendarOptions): CollectionEvent[] => [
  ...normalizeEdition(options).events,
];
