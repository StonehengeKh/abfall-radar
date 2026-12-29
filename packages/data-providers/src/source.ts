import type { CollectionEvent, District, WasteType } from '@abfall-radar/domain';

/**
 * Source metadata for official municipal ingestion.
 *
 * This module is deliberately browser-safe: it holds only types and pure functions, so `apps/api` can
 * type its responses and translate failures without pulling the Node-only retrieval boundary under
 * `./node` into a bundle. See [ADR 0003](../../../docs/decisions/0003-official-schedule-ingestion.md).
 */

/**
 * The allowlisted origin of a source, as three parsed parts rather than one string. Pinning only a
 * hostname would leave two real holes: a downgrade to HTTP hands the payload to whoever is on the
 * path, and a port change reaches a different service on the same name.
 */
export interface SourceOrigin {
  readonly scheme: 'https';
  readonly hostname: string;
  /** Effective port, stated explicitly, so a default-port URL and an explicit `:443` compare equal. */
  readonly port: number;
}

/**
 * Everything the server knows about one ingestible source, recorded from a manual verification of the
 * real source. No member is inferred from a URL pattern, a naming convention, or another area's
 * entry, and no client can supply or influence any of it.
 */
export interface CollectionSourceManifest {
  readonly providerId: string;
  /**
   * The published calendar this manifest describes, unique within its service area.
   *
   * An operator republishes a service area's calendar once per period and keeps the earlier one online, so
   * an area has one manifest per **edition**. The identifier is opaque and stable: it keys the cache and the
   * diagnostics, and nothing derives a date, a year or a URL from it.
   */
  readonly editionId: string;
  readonly serviceAreaId: string;
  readonly locality: string;
  /** The official area name as the operator publishes it. */
  readonly areaName: string;
  readonly sourceName: string;
  readonly attribution: string;
  /** The public page a response attributes. Never the direct calendar download. */
  readonly landingPageUrl: string;
  /** The exact allowlisted URL. Never constructed, never guessed, never client-influenced. */
  readonly calendarUrl: string;
  readonly origin: SourceOrigin;
  readonly acceptedContentTypes: readonly string[];
  /** The zone the calendar is expected to attest. An expectation to check, never a default to apply. */
  readonly timeZone: string;
  /**
   * The inclusive period this edition is the official statement for, as its publication declares it.
   *
   * Recorded from the publication (its section, title and directory), never from the first and last event
   * the file happens to contain: a quiet fortnight at either end is not the end of a published year.
   */
  readonly validFrom: string;
  readonly validTo: string;
  /**
   * Further spellings of the area label the operator writes on curbside entries of **this** file, each
   * recorded from the published file during a manual review.
   *
   * The normalizer accepts a curbside `LOCATION` only when it names the area, because any other text is a
   * place to travel to. When the operator misspells its own area name on every entry, that rule would
   * otherwise reject a file whose every date is corroborated by the print edition. An alias is an exact,
   * reviewed string for one manifest; it is never a pattern, and it never relaxes the rule for anything else.
   */
  readonly curbsideLabelAliases?: readonly string[];
  /**
   * Individual entries a person reviewed and found to be all-day collections published with a clock time.
   *
   * Pinned by exact summary, location and instants, so a changed entry no longer matches and fails exactly as any
   * other timed curbside entry does. The global rule that a timed entry for an all-day mapping is a
   * `timing-mode-mismatch` is unchanged.
   */
  readonly reviewedAllDayEntries?: readonly ReviewedAllDayEntry[];
  /**
   * The waste types the source actually contains, declared rather than inferred: an empty result can
   * mean "no collection in this range" or "this source does not carry this waste type", and those are
   * different statements.
   */
  readonly coverage: readonly WasteType[];
}

/**
 * One published entry that carries a clock time but describes an all-day collection, with the evidence a
 * reviewer recorded for reading it so.
 */
export interface ReviewedAllDayEntry {
  readonly summary: string;
  /**
   * The `LOCATION` the reviewed entry carries, compared exactly after whitespace and Unicode normalization: the
   * area's own label, with no qualifier and no change of case. An entry without it, or naming anything else, is
   * not the entry that was reviewed.
   */
  readonly location: string;
  /** Exact UTC instants as the file states them, in the `YYYY-MM-DDTHH:MM:SSZ` form. */
  readonly startsAt: string;
  readonly endsAt: string;
  /** The collection date the reviewer established, in the source's zone. */
  readonly date: string;
  /** Where the date was corroborated. Diagnostic only. */
  readonly evidence: string;
}

/**
 * Everything the server knows about one service area of an official provider: its stable identity, and
 * every edition of its calendar that is currently published.
 *
 * The area is what a person selects and what settings store. Editions come and go underneath it without
 * changing its identifier, so a new year never asks anybody to choose their district again.
 */
export interface ServiceAreaSource {
  readonly providerId: string;
  readonly serviceAreaId: string;
  readonly locality: string;
  readonly areaName: string;
  readonly timeZone: string;
  /** Ordered by `validFrom`. Never empty. */
  readonly editions: readonly CollectionSourceManifest[];
}

/** An inclusive calendar-date range. */
export interface DateRange {
  readonly from: string;
  readonly to: string;
}

/**
 * What can be said about one day of a requested range.
 *
 * - `fresh` / `stale`: every edition responsible for the day was read, from a current or a retained
 *   retrieval, so an absence of events on that day is a statement that nothing is scheduled.
 * - `unavailable` / `invalid`: an edition responsible for the day could not be read or was unusable, so
 *   the day's events may be incomplete and an absence means nothing.
 * - `not_published`: no edition declares the day at all.
 */
export type CoverageState = 'fresh' | 'stale' | 'unavailable' | 'invalid' | 'not_published';

export interface CoveragePeriod extends DateRange {
  readonly state: CoverageState;
}

export interface SourceProvenance {
  readonly name: string;
  readonly landingPageUrl: string;
  readonly attribution: string;
  readonly timeZone: string;
}

export type CollectionMode = CollectionEvent['collectionMode'];

/** How one declared waste type can be collected, by the source's own mapping. */
export interface WasteTypeModes {
  readonly wasteType: WasteType;
  /** Never empty, without repetition, in the order of `COLLECTION_MODES`. */
  readonly modes: readonly CollectionMode[];
}

/** Every collection mode, in the one order a declaration lists them in. */
export const COLLECTION_MODES: readonly CollectionMode[] = ['curbside', 'mobile_drop_off'];

export interface SourceCoverage {
  readonly wasteTypes: readonly WasteType[];
  /**
   * For each declared waste type, exactly once and in the order of `wasteTypes`, the ways the source collects it.
   *
   * A declaration, not an observation: it says what an event of that type may say, so a reader can refuse an event
   * that contradicts it — a curbside instruction for a category this source only accepts at a drop-off is never
   * shown or sent, however the event reached the reader.
   */
  readonly collectionModes: readonly WasteTypeModes[];
}

export type SourceFreshness = 'fresh' | 'stale';

/**
 * `invalid` means the source was reached but is unusable. `unavailable` means it could not be reached
 * at all. The distinction is what lets the HTTP layer separate a `502` from a `503`.
 */
export type SourceFailureKind = 'invalid' | 'unavailable';

/**
 * Every way ingestion can fail, mapped to its kind in one place so the HTTP status of a new failure
 * mode cannot drift away from its meaning.
 */
export const sourceFailureKinds = {
  'content-type-rejected': 'invalid',
  'body-limit-exceeded': 'invalid',
  'parse-failed': 'invalid',
  'zone-missing': 'invalid',
  'zone-duplicated': 'invalid',
  'zone-mismatch': 'invalid',
  'summary-unmapped': 'invalid',
  'timing-mode-mismatch': 'invalid',
  'event-invalid': 'invalid',
  'recurrence-unsupported': 'invalid',
  'identity-collision': 'invalid',
  'calendar-incomplete': 'invalid',
  'calendar-empty': 'invalid',
  'revision-regressed': 'invalid',
  'edition-mismatch': 'invalid',
  'deadline-exceeded': 'unavailable',
  'network-error': 'unavailable',
  'status-rejected': 'unavailable',
  'redirect-off-origin': 'unavailable',
  'redirect-limit-exceeded': 'unavailable',
  'redirect-loop': 'unavailable',
  'redirect-off-path': 'unavailable',
} as const satisfies Record<string, SourceFailureKind>;

export type SourceFailureReason = keyof typeof sourceFailureKinds;

/**
 * The message is fixed diagnostic text built from the reason alone. No upstream payload, upstream URL,
 * library message, or response body is ever carried, because this error is logged and its kind
 * decides a client-visible status.
 */
export class SourceFailureError extends Error {
  readonly kind: SourceFailureKind;
  readonly reason: SourceFailureReason;

  /**
   * `cause` carries the underlying error for the server log only. A caller must never put it in a
   * response: it can hold a library message, a host, or an address. It exists because a thrown `fetch`
   * is how a real connection failure arrives, so discarding it would leave a genuine defect inside
   * retrieval with no diagnostic trace at all.
   */
  constructor(reason: SourceFailureReason, options: { readonly cause?: unknown } = {}) {
    const kind = sourceFailureKinds[reason];

    super(
      `Official source ${kind}: ${reason}.`,
      options.cause === undefined ? {} : { cause: options.cause },
    );
    this.name = 'SourceFailureError';
    this.kind = kind;
    this.reason = reason;
  }
}

export const isSourceFailureError = (value: unknown): value is SourceFailureError =>
  value instanceof SourceFailureError;

export interface StaleWarning {
  readonly reason: SourceFailureReason;
}

/** One edition's contribution to a schedule read, kept for diagnostics and for the HTTP status. */
export type EditionOutcome =
  | {
      readonly editionId: string;
      readonly status: 'read';
      readonly freshness: SourceFreshness;
      readonly retrievedAt: string;
      readonly staleWarning?: StaleWarning;
    }
  | {
      readonly editionId: string;
      readonly status: 'failed';
      readonly failure: SourceFailureError;
    };

export interface OfficialScheduleResult {
  /** Every event a usable edition publishes inside the requested range, once per identity. */
  readonly events: readonly CollectionEvent[];
  readonly provenance: SourceProvenance;
  readonly coverage: SourceCoverage;
  /**
   * The oldest *successful* retrieval among the editions that contributed, so a combined result never
   * claims to be newer than any part of it. Absent only when no edition could be read.
   */
  readonly retrievedAt?: string;
  /** The envelope of every edition the area declares, independent of the requested range. */
  readonly validFrom: string;
  readonly validTo: string;
  /** `stale` when any contributing edition was served from a retained retrieval. */
  readonly freshness: SourceFreshness;
  /** The requested range, partitioned into contiguous periods by what can be said about each day. */
  readonly periods: readonly CoveragePeriod[];
  /** One entry per edition that intersects the requested range, in edition order. */
  readonly editions: readonly EditionOutcome[];
  /** Present only on a stale result, so the caller can log why a refresh failed. */
  readonly staleWarning?: StaleWarning;
  /**
   * Every accepted edition the result was computed from — including one this range did not have to read but
   * whose statements still applied — with the retrieval its accepted state comes from. For one edition, a later
   * retrieval is newer evidence; equal is the same state. Ordered as the area declares its editions.
   */
  readonly evidence: readonly { readonly editionId: string; readonly retrievedAt: string }[];
  /** Leading source revisions touching the request. Opaque keys never expose the upstream UID. */
  readonly revisions?: readonly {
    readonly key: string;
    readonly sequence: number;
    readonly modified: string | null;
    readonly cancelled: boolean;
    readonly ids: readonly string[];
  }[];
  /** Independent confirmations on otherwise unavailable days. Never full coverage. */
  readonly spillovers?: readonly CollectionEvent[];
  /** Area-wide ordering fence. Includes earlier accepted files even when this range did not consult them. */
  readonly snapshot?: readonly { readonly id: string; readonly retrievedAt: string }[];
  /** Durable semantic version and last full checks. Check times bound offline use. */
  readonly publication?: {
    readonly version: number;
    readonly checks: readonly { readonly id: string; readonly verifiedAt: string }[];
  };
  /**
   * The requested range partitioned by basis: per day, the ids of the accepted editions its answer depends on — every
   * edition that could publish about the day and every edition that decided an entry touching it, which are the
   * editions a request for that day alone consults. Each id is one of `evidence`. A day with an empty basis states
   * nothing usable.
   */
  readonly basis: readonly {
    readonly from: string;
    readonly to: string;
    readonly editionIds: readonly string[];
  }[];
}

/**
 * The official counterpart of `ScheduleProvider`. It is a separate contract rather than a widening of
 * that one, because an official adapter must return provenance and an explicit freshness state, and
 * the demo provider has neither.
 */
export interface OfficialScheduleProvider {
  readonly id: string;
  readonly name: string;
  getDistricts(): Promise<District[]>;
  /** The source of an area, or `undefined` when this provider publishes no calendar for it. */
  findServiceArea(serviceAreaId: string): ServiceAreaSource | undefined;
  /**
   * Reads only the editions that intersect `range`, concurrently, and reconciles them.
   *
   * A failed edition never throws here: it is reported in `editions` and in `periods`, and the caller
   * decides what the failure means for its own contract. Only an unexpected defect rejects.
   */
  getCollectionSchedule(serviceAreaId: string, range: DateRange): Promise<OfficialScheduleResult>;
}

/** The envelope of an area's declared editions: the one window a strict request has to stay inside. */
export const declaredValidity = (source: ServiceAreaSource): DateRange => {
  const from = source.editions.map((edition) => edition.validFrom).toSorted()[0];
  const to = source.editions
    .map((edition) => edition.validTo)
    .toSorted()
    .at(-1);

  /* c8 ignore next 3 -- `editions` is never empty; the guard keeps the result total. */
  if (from === undefined || to === undefined) {
    throw new SourceFailureError('event-invalid');
  }

  return { from, to };
};

/**
 * Whether every day of `range` is declared by at least one edition.
 *
 * Decided from the declarations alone, so a strict caller can refuse a range that crosses a gap between
 * editions before any upstream request is made.
 */
export const declaresEveryDay = (source: ServiceAreaSource, range: DateRange): boolean => {
  let reached = range.from;

  for (const edition of source.editions.toSorted((left, right) =>
    left.validFrom.localeCompare(right.validFrom),
  )) {
    if (edition.validFrom > reached) {
      return false;
    }

    if (edition.validTo >= reached) {
      if (edition.validTo >= range.to) {
        return true;
      }

      // The day after this edition's last day, as calendar arithmetic on UTC midnight.
      reached = new Date(Date.parse(`${edition.validTo}T00:00:00Z`) + 86_400_000)
        .toISOString()
        .slice(0, 10);
    }
  }

  return false;
};

export const toSourceProvenance = (manifest: CollectionSourceManifest): SourceProvenance => ({
  name: manifest.sourceName,
  landingPageUrl: manifest.landingPageUrl,
  attribution: manifest.attribution,
  timeZone: manifest.timeZone,
});
