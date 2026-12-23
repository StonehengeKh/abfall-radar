/**
 * The application's single timestamp comparator, owned by `@abfall-radar/domain`.
 *
 * Re-exported here because event ordering and formatting reach it through this package; the trusted appointment
 * checks the API and every client run before acting on a drop-off window reach the same function in the domain. There
 * is no second algorithm.
 *
 * Through the domain's `./timestamp` subpath, which imports nothing, rather than its index: the index loads zod and
 * every domain schema, and this module — and `source-day.ts` — must stay as cheap to load as when they were
 * self-contained here.
 */
export { compareTimestamps, type TimestampComparison } from '@abfall-radar/domain/timestamp';
