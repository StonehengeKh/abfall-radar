/**
 * The identity and the retention window shared by the schedule cache and the withdrawal markers.
 *
 * Its own module so the cache can write a marker (`schedule-tombstone`) when storage refuses one of its decisions,
 * while the marker store keeps using the cache's key and window — neither importing the other.
 */

/** Mirrors the stale-if-error window the server chose, so neither side outlives the other. */
export const CACHE_RETENTION_DAYS = 7;

const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;

export const CACHE_RETENTION_MS = CACHE_RETENTION_DAYS * MILLISECONDS_PER_DAY;

/**
 * Keyed by the **normalized API origin** as well as the provider and area.
 *
 * The origin is part of the key so data retrieved from a development API can never be presented under a
 * different configured origin.
 */
export interface CacheKeyParts {
  readonly origin: string;
  readonly providerId: string;
  readonly serviceAreaId: string;
}

export const toCacheKey = ({ origin, providerId, serviceAreaId }: CacheKeyParts): string =>
  `${origin}|${providerId}|${serviceAreaId}`;
