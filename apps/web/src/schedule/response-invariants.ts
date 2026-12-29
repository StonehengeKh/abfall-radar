import {
  type CollectionEvent,
  compareTimestamps,
  eventViolation,
  sameRecord,
} from '@abfall-radar/domain';
import { addCalendarDays, inGap, revisionVetoes } from '@abfall-radar/schedule-format';
import type {
  CollectionEventListResponse,
  InvalidResponseFailure,
  Operation,
  Provider,
  ServiceArea,
} from '@/src/adapters/schedule-gateway';
import type { AcceptedSchedule } from './view-state';

/**
 * Web-owned invariants that the transport client deliberately does not check, because they compare
 * entries against each other or against the request that produced the response.
 *
 * Each failure is a local `invalid_response` with the real operation and `status: 0` — the established
 * sentinel for a failure no HTTP status describes. `ApiResult`'s success branch retains no status, so any
 * other number would be fabricated. No `requestId` is invented and no rejected record is exposed.
 */

export const localInvalidResponse = (operation: Operation): InvalidResponseFailure => ({
  kind: 'invalid_response',
  operation,
  status: 0,
});

const hasDuplicateIds = (entries: readonly { readonly id: string }[]): boolean =>
  new Set(entries.map((entry) => entry.id)).size !== entries.length;

/** Checked across the complete validated response, **before** demo filtering. */
export const checkProviderUniqueness = (
  providers: readonly Provider[],
): InvalidResponseFailure | undefined =>
  hasDuplicateIds(providers) ? localInvalidResponse('listProviders') : undefined;

export const checkServiceAreaUniqueness = (
  areas: readonly ServiceArea[],
): InvalidResponseFailure | undefined =>
  hasDuplicateIds(areas) ? localInvalidResponse('listServiceAreas') : undefined;

/** The capability the request was built from; the response must answer in exactly its terms. */
export interface RequestingCapability {
  readonly timeZone: string;
  readonly validity: { readonly from: string; readonly to: string };
}

export type EventResponseCheck =
  | { readonly kind: 'accepted' }
  /** Accepted-shape metadata that disagrees with the requesting capability. Reconciliation may answer it. */
  | { readonly kind: 'metadata_mismatch' }
  | { readonly kind: 'invalid'; readonly failure: InvalidResponseFailure };

/**
 * Runs, in order, the checks that must pass before anything from an events response is mapped,
 * ordered, rendered, or published: capability/schedule metadata consistency, then response-wide
 * identifier uniqueness, then each event against the shared serving invariants of `@abfall-radar/domain`:
 * the trusted collection policy (hazardous waste and small electronics only at a drop-off, whatever the response
 * declares about itself), timing that matches the mode, and for a drop-off its window order at full precision, its
 * zone, its source-local date and its place. The API, the extension and this check apply the same definition.
 *
 * Metadata is compared first because a mismatch is the one outcome reconciliation may still answer.
 */
export const checkEventResponse = (
  response: CollectionEventListResponse,
  capability: RequestingCapability,
): EventResponseCheck => {
  const { meta } = response;

  if (
    meta.source.timeZone !== capability.timeZone ||
    meta.validFrom !== capability.validity.from ||
    meta.validTo !== capability.validity.to
  ) {
    return { kind: 'metadata_mismatch' };
  }

  if (hasDuplicateIds(response.data)) {
    return { kind: 'invalid', failure: localInvalidResponse('listCollectionEvents') };
  }

  if (!response.data.every((event) => eventViolation(event, capability.timeZone) === undefined)) {
    return { kind: 'invalid', failure: localInvalidResponse('listCollectionEvents') };
  }

  return { kind: 'accepted' };
};

/** Each expansion covers every earlier page. A clock regression is a failed
 * expansion. At a tie, disagreement on a previously displayed day withholds it
 * and any other representation of that ID until the source advances. */
export const checkExpansion = (
  previous: AcceptedSchedule,
  next: AcceptedSchedule['meta'],
  events: readonly CollectionEvent[],
): AcceptedSchedule['meta'] | undefined => {
  // A covering read is a replacement, not a union of processes. A clock
  // outside both decisions neither blocks a page nor resolves a tie.
  const before = previous.meta.snapshot ?? previous.meta.editions;
  const after = next.snapshot ?? next.editions;
  const dependencies = (meta: AcceptedSchedule['meta'], date: string) =>
    meta.basis?.find((run) => run.from <= date && date <= run.to)?.editions ??
    meta.editions.map((e) => e.id);
  const used = new Set(
    [previous.meta, next].flatMap(
      (meta) => meta.basis?.flatMap((b) => b.editions) ?? meta.editions.map((e) => e.id),
    ),
  );
  const advanced = new Set<string>();
  for (const entry of after) {
    if (!used.has(entry.id)) continue;
    const prior = before.find((e) => e.id === entry.id);
    if (!prior) {
      advanced.add(entry.id);
      continue;
    }
    const order = compareTimestamps(entry.retrievedAt, prior.retrievedAt);
    if (!order.ok || order.order < 0) return undefined;
    if (order.order > 0) advanced.add(entry.id);
  }
  const changed = (date: string) => {
    const prior = dependencies(previous.meta, date);
    const now = dependencies(next, date);
    return (
      prior.every((id) => after.some((e) => e.id === id)) &&
      [...prior, ...now].some((id) => advanced.has(id))
    );
  };
  const { revisions, rejected: blocked } = revisionVetoes([
    ...(previous.meta.revisions ?? []),
    ...(next.revisions ?? []),
  ]);
  const rejected = new Set(events.filter((e) => blocked.has(e.id)).map((e) => e.date));
  const earlier = new Map(previous.events.map((e) => [e.id, e]));
  const later = new Map(events.map((e) => [e.id, e]));
  for (const event of previous.events) {
    const current = later.get(event.id);
    if (
      current &&
      !sameRecord(current, event) &&
      (!changed(event.date) || !changed(current.date))
    ) {
      rejected.add(event.date);
      rejected.add(current.date);
    } else if (!current && !changed(event.date) && !inGap(event.date, next.periods))
      rejected.add(event.date);
  }
  for (const event of events) {
    if (
      previous.range.from <= event.date &&
      event.date <= previous.range.to &&
      !inGap(event.date, previous.uncovered) &&
      !changed(event.date) &&
      !earlier.has(event.id)
    )
      rejected.add(event.date);
  }
  // An equal version cannot turn a previous invalid day into a confirmed day.
  for (const p of previous.uncovered)
    if (p.state === 'invalid')
      for (let d = p.from; d <= p.to; d = addCalendarDays(d, 1)) if (!changed(d)) rejected.add(d);
  const periods = next.periods.flatMap((p) => {
    const out: AcceptedSchedule['meta']['periods'] = [];
    let from = p.from;
    for (const date of [...rejected].sort()) {
      if (date < from || date > p.to) continue;
      if (date > from) out.push({ ...p, from, to: addCalendarDays(date, -1) });
      out.push({ from: date, to: date, state: 'invalid' });
      from = addCalendarDays(date, 1);
    }
    if (from <= p.to) out.push({ ...p, from });
    return out;
  });
  return { ...next, periods, ...(revisions.length ? { revisions } : {}) };
};
