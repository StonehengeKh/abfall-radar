import type { WasteType } from '@abfall-radar/domain';
import {
  COLLECTION_MODES,
  type CollectionSourceManifest,
  type DateRange,
  declaredValidity,
  isSourceFailureError,
  type OfficialScheduleResult,
  type ServiceAreaSource,
  type SourceCoverage,
  SourceFailureError,
  toSourceProvenance,
} from '../source';
import { parseCalendar } from './calendar';
import type { Clock, FetchLike } from './dependencies';
import {
  decidingEditions,
  type EditionView,
  reaches,
  reconcileEditions,
} from './edition-reconciliation';
import { type NormalizedEdition, normalizeEdition, type SummaryMapping } from './normalize';
import { retrieveCalendar } from './retrieval';
import { createScheduleCache } from './source-cache';
import { admitRetrieval, belongsToEdition, emptyLedger, type SourceLedger } from './source-ledger';

/**
 * Reading an official area's schedule for one range: the generic path every ICS provider composes.
 *
 * The editions read are those that could publish about a day in the range — their declared period and the
 * spillover margin around it — and, beyond them, every edition whose statement decides an entry touching a day in
 * the range (`decidingEditions`). A request for June therefore never downloads next year's file unless next year's
 * file is what moved a June collection, while one for late December does. Each round of reads runs concurrently —
 * two sequential retrievals would spend twice the one retrieval deadline the client's own timeout was sized
 * against — and is bounded, so an area with many editions cannot open an unbounded number of upstream connections.
 *
 * Every successful retrieval is admitted to the area's ledger (`./source-ledger`) in the same synchronous step that
 * stores it, and the answer is computed from one synchronous view of the ledger and of every edition's current
 * retrieval, taken after the reads complete. What a read happened to return while another refresh was completing
 * is never mixed with what that refresh stored.
 */

/** At most this many retrievals of one area run at once. */
export const MAX_CONCURRENT_EDITION_READS = 4;

export interface OfficialScheduleReaderOptions {
  readonly fetch: FetchLike;
  readonly clock: Clock;
  readonly mapping: SummaryMapping;
}

export interface OfficialScheduleReader {
  read(source: ServiceAreaSource, range: DateRange): Promise<OfficialScheduleResult>;
}

/** Runs `task` over `items` with at most `limit` in flight, keeping results in input order. */
const mapBounded = async <T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<R>,
): Promise<R[]> => {
  const results = new Map<number, R>();
  const queue = [...items.entries()];

  const worker = async (): Promise<void> => {
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      const [index, item] = next;

      results.set(index, await task(item));
    }
  };

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));

  return items.flatMap((_, index) => {
    const result = results.get(index);

    return result === undefined ? [] : [result];
  });
};

/** The modes the mapping lets each declared waste type be collected in. */
const modesOf = (mapping: SummaryMapping, wasteTypes: readonly WasteType[]): SourceCoverage => ({
  wasteTypes,
  collectionModes: wasteTypes.map((wasteType) => {
    const modes = COLLECTION_MODES.filter((mode) =>
      [...mapping.values()].some(
        (entry) => entry.collectionMode === mode && entry.wasteTypes.includes(wasteType),
      ),
    );

    // A manifest declaring a type its own mapping cannot produce is a configuration defect, not a source failure.
    if (modes.length === 0) {
      throw new Error(`No mapping entry produces the declared waste type ${wasteType}.`);
    }

    return { wasteType, modes };
  }),
});

export const createOfficialScheduleReader = ({
  fetch: fetchImpl,
  clock,
  mapping,
}: OfficialScheduleReaderOptions): OfficialScheduleReader => {
  // This is a version of accepted state, not permission to serve expired files.
  // Never shrink the vector just because this request consulted fewer files.
  const versions = new Map<string, Map<string, string>>();
  const ledgers = new Map<string, SourceLedger>();
  const areaKey = (providerId: string, serviceAreaId: string) =>
    JSON.stringify([providerId, serviceAreaId]);

  const cache = createScheduleCache<NormalizedEdition>({
    clock,
    refresh: async (manifest) => {
      const body = await retrieveCalendar({ manifest, fetch: fetchImpl });
      return readCalendarBody(manifest, mapping, body);
    },
    accept: (snapshot, manifest, retrievedAt) => {
      const key = areaKey(manifest.providerId, manifest.serviceAreaId);
      const next = admitRetrieval(ledgers.get(key) ?? emptyLedger(), manifest.editionId, snapshot);

      if (typeof next === 'string') {
        return { refused: next };
      }

      ledgers.set(key, next);
      const version = versions.get(key) ?? new Map<string, string>();
      version.set(manifest.editionId, retrievedAt.toISOString());
      versions.set(key, version);

      return { accepted: true };
    },
  });

  /**
   * Refreshes an edition when due, and returns why its latest retrieval failed, if it did. What the answer is
   * computed from is taken from `cache.current` afterwards, never from this result.
   */
  const refreshEdition = async (
    edition: CollectionSourceManifest,
  ): Promise<{ readonly editionId: string; readonly failure?: SourceFailureError }> => {
    try {
      const reason = (await cache.read(edition)).staleWarning?.reason;

      return {
        editionId: edition.editionId,
        ...(reason === undefined ? {} : { failure: new SourceFailureError(reason) }),
      };
    } catch (error) {
      // A defect in this code is not an upstream failure and is never dressed up as one.
      if (!isSourceFailureError(error)) {
        throw error;
      }

      // The error itself, with its cause, so the operator log keeps the underlying diagnostic.
      return { editionId: edition.editionId, failure: error };
    }
  };

  return {
    async read(area, range) {
      const failures = new Map<string, SourceFailureError>();
      const consulted = new Set<string>();
      const viewOf = (edition: CollectionSourceManifest): EditionView => {
        const current = cache.current(edition);

        if (current !== undefined) {
          return {
            edition,
            status: 'read',
            snapshot: current.snapshot,
            freshness: current.freshness,
            retrievedAt: current.retrievedAt,
            ...(current.staleWarning === undefined ? {} : { staleWarning: current.staleWarning }),
          };
        }

        return {
          edition,
          status: 'failed',
          // An edition is consulted only by refreshing it, so a missing retrieval always has a recorded failure; the
          // fallback names the retained retrieval having expired while this request was waiting, which is the only
          // other way to get here.
          failure: failures.get(edition.editionId) ?? new SourceFailureError('network-error'),
        };
      };
      const ledgerOf = () =>
        ledgers.get(areaKey(area.providerId, area.serviceAreaId)) ?? emptyLedger();

      // Every edition that could publish about the range, then every edition that decides an entry touching it,
      // until a round adds none. Bounded by the area's editions.
      let pending = area.editions.filter((edition) => reaches(edition, range));

      while (pending.length > 0) {
        for (const edition of pending) {
          consulted.add(edition.editionId);
        }

        for (const outcome of await mapBounded(
          pending,
          MAX_CONCURRENT_EDITION_READS,
          refreshEdition,
        )) {
          if (outcome.failure !== undefined) {
            failures.set(outcome.editionId, outcome.failure);
          }
        }

        const views = area.editions
          .filter((edition) => consulted.has(edition.editionId))
          .map(viewOf);
        const needed = decidingEditions(ledgerOf(), views, range);

        pending = area.editions.filter(
          (edition) => needed.has(edition.editionId) && !consulted.has(edition.editionId),
        );
      }

      // One synchronous view: the ledger and every consulted edition's current retrieval, as of now.
      return projectOfficialSchedule(
        area,
        range,
        mapping,
        ledgerOf(),
        area.editions.filter((edition) => consulted.has(edition.editionId)).map(viewOf),
        versions.get(areaKey(area.providerId, area.serviceAreaId)) ?? new Map(),
      );
    },
  };
};

/** Both on-demand reads and the durable publisher attest the entire file before admission. */
export const readCalendarBody = (
  manifest: CollectionSourceManifest,
  mapping: SummaryMapping,
  body: string,
): NormalizedEdition => {
  const calendar = parseCalendar(body, manifest);

  // A whole, well-formed calendar with no entry at all is not a quiet year: every edition this ingestion
  // serves declares a year of collections. Admitting it would replace a retained edition with nothing.
  if (calendar.entries.length === 0) {
    throw new SourceFailureError('calendar-empty');
  }

  const snapshot = normalizeEdition({ manifest, mapping, calendar });

  if (!belongsToEdition(manifest, snapshot)) {
    throw new SourceFailureError('edition-mismatch');
  }

  return snapshot;
};

/** The projection is identical whether the accepted state came from RAM or from a committed publication. */
export const projectOfficialSchedule = (
  area: ServiceAreaSource,
  range: DateRange,
  mapping: SummaryMapping,
  ledger: SourceLedger,
  views: readonly EditionView[],
  versions: ReadonlyMap<string, string>,
): OfficialScheduleResult => {
  const reconciled = reconcileEditions(ledger, views, range);
  const validity = declaredValidity(area);
  const first = area.editions[0];

  /* c8 ignore next 3 -- a `ServiceAreaSource` never has zero editions; the guard keeps this total. */
  if (first === undefined) {
    throw new SourceFailureError('event-invalid');
  }

  // The contract carries a single attribution. Prefer the first edition covering this range.
  const provenance = toSourceProvenance(
    area.editions.find((e) => e.validFrom <= range.to && range.from <= e.validTo) ?? first,
  );

  return {
    events: reconciled.events,
    provenance,
    coverage: modesOf(mapping, reconciled.wasteTypes),
    ...(reconciled.retrievedAt === undefined ? {} : { retrievedAt: reconciled.retrievedAt }),
    validFrom: validity.from,
    validTo: validity.to,
    freshness: reconciled.freshness,
    periods: reconciled.periods,
    editions: reconciled.editions,
    ...(reconciled.staleWarning === undefined ? {} : { staleWarning: reconciled.staleWarning }),
    evidence: reconciled.evidence,
    snapshot: area.editions.flatMap(({ editionId: id }) => {
      const retrievedAt = versions.get(id);
      return retrievedAt === undefined ? [] : [{ id, retrievedAt }];
    }),
    basis: reconciled.basis,
    revisions: reconciled.revisions.toSorted((a, b) => {
      if (a.key !== b.key) return a.key < b.key ? -1 : 1;
      const left = JSON.stringify(a),
        right = JSON.stringify(b);
      return left < right ? -1 : left > right ? 1 : 0;
    }),
    ...(reconciled.spillovers.length ? { spillovers: reconciled.spillovers } : {}),
  };
};
