import type { CollectionEvent } from '@abfall-radar/domain';
import {
  type CollectionSourceManifest,
  isSourceFailureError,
  SourceFailureError,
  type SourceFailureReason,
  type SourceFreshness,
  type StaleWarning,
} from '../source';
import type { Clock } from './dependencies';

/**
 * Process-local per-edition cache with stale-if-error semantics.
 *
 * Lost on restart and not shared between instances, which ADR 0003 accepts for now: a shared cache or
 * a scheduled refresh job becomes necessary only once more than one instance runs. Everything this cache
 * protects — the retained snapshot and the revision order below — therefore holds for one process
 * lifetime only, and nothing here may be described as durable history.
 *
 * Keyed by provider, area **and edition**, so one edition's failure, retention and revision history never
 * touch another's: publishing a new year cannot evict the previous year's retained retrieval.
 */

export const FRESH_TTL_MS = 6 * 60 * 60 * 1000;

export const STALE_IF_ERROR_MAX_MS = 7 * 24 * 60 * 60 * 1000;

interface CacheEntry<T> {
  readonly snapshot: T;
  /** The timestamp of the last *successful* retrieval. Never advanced by a failed refresh. */
  readonly retrievedAt: Date;
  /** Why the latest refresh after it failed, until a refresh succeeds again. */
  readonly failure?: SourceFailureReason;
}

/**
 * A settled value rather than a rejecting promise, so several callers awaiting one coalesced refresh
 * each handle the outcome independently and a shared rejection cannot go unhandled.
 *
 * `unexpected` is kept distinct from `source-failure` on purpose: a bug in our own code must surface as
 * an internal error, not be dressed up as an upstream problem and hidden behind stale data.
 */
type RefreshOutcome<T> =
  | { readonly status: 'fulfilled'; readonly snapshot: T; readonly retrievedAt: Date }
  | { readonly status: 'source-failure'; readonly failure: SourceFailureError }
  | { readonly status: 'unexpected'; readonly error: unknown };

export interface CachedSchedule<T = readonly CollectionEvent[]> {
  readonly snapshot: T;
  readonly retrievedAt: Date;
  readonly freshness: SourceFreshness;
  readonly staleWarning?: StaleWarning;
}

export interface ScheduleCacheOptions<T> {
  readonly clock: Clock;
  readonly refresh: (manifest: CollectionSourceManifest) => Promise<T>;
  /**
   * Admits a successful retrieval, or refuses it. Called for every successful retrieval, the first included, at
   * the moment it completes and synchronously with storing it: whatever else the caller keeps about the source
   * is committed in the same step as the retrieval itself, so no reader ever observes one without the other.
   *
   * A reason refuses it: the retrieval is treated exactly like a failed refresh, so the retained state keeps being
   * served under the ordinary stale-if-error limit, and the refusal is reported.
   */
  readonly accept?: (
    candidate: T,
    manifest: CollectionSourceManifest,
    retrievedAt: Date,
  ) => { readonly accepted: true } | { readonly refused: SourceFailureReason };
}

export interface ScheduleCache<T = readonly CollectionEvent[]> {
  read(manifest: CollectionSourceManifest): Promise<CachedSchedule<T>>;
  /**
   * The edition's current retrieval as of now, without retrieving anything: the latest accepted retrieval while it
   * is within the stale limit, or `undefined`. Synchronous, so several editions read in one call observe one state.
   */
  current(manifest: CollectionSourceManifest): CachedSchedule<T> | undefined;
}

const cacheKey = (manifest: CollectionSourceManifest): string =>
  JSON.stringify([manifest.providerId, manifest.serviceAreaId, manifest.editionId]);

export const createScheduleCache = <T = readonly CollectionEvent[]>({
  clock,
  refresh,
  accept,
}: ScheduleCacheOptions<T>): ScheduleCache<T> => {
  const entries = new Map<string, CacheEntry<T>>();
  const inFlight = new Map<string, Promise<RefreshOutcome<T>>>();

  const noteFailure = (key: string, failure: SourceFailureReason): void => {
    const retained = entries.get(key);

    if (retained !== undefined) {
      entries.set(key, { ...retained, failure });
    }
  };

  const runRefresh = (manifest: CollectionSourceManifest): Promise<RefreshOutcome<T>> => {
    const key = cacheKey(manifest);
    const existing = inFlight.get(key);

    // Concurrent requests for one source share one upstream request.
    if (existing !== undefined) {
      return existing;
    }

    const started = (async (): Promise<RefreshOutcome<T>> => {
      try {
        const candidate = await refresh(manifest);
        /*
         * Admission and storage happen here, once, at the moment the retrieval completes — not in each caller after
         * it resumes. A caller resuming late can therefore never store an outcome over a newer one, and every caller
         * sharing this refresh observes the same stored state.
         */
        const at = clock.now();
        const decision =
          accept === undefined ? { accepted: true as const } : accept(candidate, manifest, at);

        if ('refused' in decision) {
          noteFailure(key, decision.refused);

          return { status: 'source-failure', failure: new SourceFailureError(decision.refused) };
        }

        entries.set(key, { snapshot: candidate, retrievedAt: at });

        return { status: 'fulfilled', snapshot: candidate, retrievedAt: at };
      } catch (error) {
        if (!isSourceFailureError(error)) {
          return { status: 'unexpected', error };
        }

        noteFailure(key, error.reason);

        return { status: 'source-failure', failure: error };
      }
    })().finally(() => {
      inFlight.delete(key);
    });

    inFlight.set(key, started);

    return started;
  };

  const read = async (manifest: CollectionSourceManifest): Promise<CachedSchedule<T>> => {
    const key = cacheKey(manifest);
    const cached = entries.get(key);

    if (
      cached !== undefined &&
      clock.now().getTime() - cached.retrievedAt.getTime() < FRESH_TTL_MS
    ) {
      return { snapshot: cached.snapshot, retrievedAt: cached.retrievedAt, freshness: 'fresh' };
    }

    const outcome = await runRefresh(manifest);

    if (outcome.status === 'unexpected') {
      throw outcome.error;
    }

    if (outcome.status === 'fulfilled') {
      return { snapshot: outcome.snapshot, retrievedAt: outcome.retrievedAt, freshness: 'fresh' };
    }

    const fallback = entries.get(key);

    if (
      fallback !== undefined &&
      clock.now().getTime() - fallback.retrievedAt.getTime() <= STALE_IF_ERROR_MAX_MS
    ) {
      return {
        snapshot: fallback.snapshot,
        // The last successful retrieval time, so a stale response never claims to be newer than it is.
        retrievedAt: fallback.retrievedAt,
        freshness: 'stale',
        staleWarning: { reason: outcome.failure.reason },
      };
    }

    // Stale data is never manufactured: with no usable previous success the request fails instead of
    // returning something merely labelled stale.
    throw outcome.failure;
  };

  const current = (manifest: CollectionSourceManifest): CachedSchedule<T> | undefined => {
    const entry = entries.get(cacheKey(manifest));

    if (entry === undefined) {
      return undefined;
    }

    const age = clock.now().getTime() - entry.retrievedAt.getTime();

    if (age > STALE_IF_ERROR_MAX_MS) {
      return undefined;
    }

    if (age < FRESH_TTL_MS && entry.failure === undefined) {
      return { snapshot: entry.snapshot, retrievedAt: entry.retrievedAt, freshness: 'fresh' };
    }

    return {
      snapshot: entry.snapshot,
      retrievedAt: entry.retrievedAt,
      freshness: 'stale',
      ...(entry.failure === undefined ? {} : { staleWarning: { reason: entry.failure } }),
    };
  };

  return { read, current };
};
