import type {
  ApiClient,
  ApiFailure,
  CityListResponse,
  CollectionEventListResponse,
  ProviderListResponse,
  ServiceAreaListResponse,
} from '@abfall-radar/api-client';
import { collapseIdentities } from '@abfall-radar/domain';
import { servedCoverageOf } from '@abfall-radar/schedule-format';
import {
  CACHE_STORAGE_UNAVAILABLE,
  type CitySummary,
  type CollectionEventsPayload,
  type GatewayFailure,
  type GatewayRequest,
  GatewayRequestSchema,
  type GatewayResponse,
  type HouseholdRulesSummary,
  HouseholdRulesSummarySchema,
  isSettingsRequest,
  type ProviderSummary,
  type RestoredSchedulePayload,
  SchedulePayloadSchema,
  SETTINGS_STORAGE_UNAVAILABLE,
  SETTINGS_UNSUPPORTED_VERSION,
  type ServiceAreaSummary,
  type SettingsRequestKind,
  UNSUPPORTED_MESSAGE,
} from '@/src/messaging/contract';
import type { SourceWindow } from '@/src/schedule/capability';
import type { UncoveredPeriod } from '@/src/schedule/coverage-periods';
import {
  addCalendarDays,
  deriveLocalDate,
  deriveTargetRange,
  intersectRanges,
  isWithinRange,
} from '@/src/schedule/schedule-range';
import {
  type HeldScheduleReader,
  isWithdrawnHere,
  type Knowledge,
  readSchedule,
  recordAnswer,
  type ScheduleAnswer,
  toCacheKey,
  withdrawSchedule,
} from '@/src/storage/schedule-cache';
import { calendarOf, needsCoveringRead, project, remains } from '@/src/storage/schedule-knowledge';
import { type AppSettings, SETTINGS_SCHEMA_VERSION } from '@/src/storage/settings';
import {
  invalidateSelectionIfMatches,
  persistPresentation,
  persistSelection,
  persistSettings,
  readSettingsState,
  UnsupportedSettingsVersionError,
} from '@/src/storage/settings-repository';
import { advanceWithdrawalEpoch, noteWithdrawalStatus } from '@/src/storage/withdrawal-epoch';
import {
  consoleGatewayLogger,
  type GatewayLogger,
  logCacheFailure,
  logFailure,
  logSettingsFailure,
} from './logger';

/**
 * The network boundary, owned by the background service worker.
 *
 * The popup is a short-lived window that can be closed mid-request, so letting each UI surface issue its
 * own requests would scatter the timeout, cache, and error policy across components that disappear. Every
 * request is constructed here, and every UI surface reaches this through the validated message contract.
 *
 * No rejection escapes: every path — success, expected failure, unexpected failure, unrecognized message —
 * answers with an envelope, because a dropped reply leaves the popup waiting for something that never
 * arrives.
 */

export interface GatewayDependencies {
  readonly client: ApiClient;
  readonly logger?: GatewayLogger;
  /** Injected so the source-local date and cache ageing are deterministic in tests. */
  readonly now?: () => Date;
}

/**
 * What a typed worker-internal read answers with.
 *
 * The same two members the message envelope carries, without the envelope: a caller inside the worker already
 * knows which operation it asked for, so it needs the data or the failure rather than a union of every reply
 * the boundary can produce.
 */
export type GatewayResult<Data> =
  | { readonly ok: true; readonly data: Data }
  | { readonly ok: false; readonly failure: GatewayFailure };

/** One source-local day, relative to an instant: what the reminder asks the cache about. */
export interface ScheduleDayRequest {
  readonly daysAhead: number;
  readonly at: Date;
}

export interface Gateway {
  /** The untrusted entry point: an inbound message of unknown shape, answered with an envelope. */
  handle(message: unknown): Promise<GatewayResponse>;
  /**
   * The three API reads, typed, for callers inside the worker.
   *
   * These exist because the reminder is not a UI surface and must not depend on one. It runs from an alarm
   * with no popup open, so when nothing trustworthy is cached it has to be able to fetch a schedule itself —
   * and going through `handle` would mean narrowing a union of every envelope the message boundary can carry,
   * then re-deriving what each one meant.
   *
   * Every one of them is the **same code path** the message boundary uses: the same transport call, the same
   * failure translation, the same cache write and the same coalescing. Nothing here is a second implementation
   * for the worker's own benefit.
   */
  listCities(): Promise<GatewayResult<CitySummary[]>>;
  listProviders(): Promise<GatewayResult<ProviderSummary[]>>;
  /** The municipal rules for the bins this provider publishes no calendar for. */
  getHouseholdRules(providerId: string): Promise<GatewayResult<HouseholdRulesSummary>>;
  listServiceAreas(providerId: string): Promise<GatewayResult<ServiceAreaSummary[]>>;
  listCollectionEvents(request: {
    readonly providerId: string;
    readonly serviceAreaId: string;
    readonly from: string;
    readonly to: string;
    readonly browse?: true | undefined;
  }): Promise<GatewayResult<CollectionEventsPayload>>;
  /**
   * The same local restore, typed, for callers inside the worker.
   *
   * The reminder path uses this rather than `handle`, so it reads a `RestoredSchedulePayload` directly
   * instead of narrowing a union of every envelope the message boundary can carry.
   */
  restoreCachedSchedule(
    parts: {
      readonly providerId: string;
      readonly serviceAreaId: string;
    },
    /**
     * For a caller that already holds the cache (`holdingCache`): the reader that hold provides, so the restore
     * runs inside it instead of waiting behind it. Every other check is the same.
     */
    held?: HeldScheduleReader,
    /**
     * Restores **one day** instead of the 90-day window: the day `daysAhead` after the source-local today at `at`, in
     * the entry's own zone. The reminder asks this, so a day beyond a disputed or unreadable one is still answered for
     * (closure review of revision 3, finding E). `null` unless that day itself was read.
     */
    day?: ScheduleDayRequest,
  ): Promise<RestoredSchedulePayload | null>;
  /**
   * Drops the cached schedule for one area, keyed by the configured origin.
   *
   * Called when a successful capability response reports the area `unavailable`. Cache ownership stays here:
   * the popup asks through the message contract rather than touching the storage item.
   */
  invalidateCachedSchedule(parts: {
    readonly providerId: string;
    readonly serviceAreaId: string;
  }): Promise<void>;
}

/**
 * Translates a transport failure into the message vocabulary, one branch at a time.
 *
 * Explicit rather than a pass-through so the two unions cannot drift, and so no member can start crossing
 * the boundary because it was added upstream.
 */
export const toGatewayFailure = (failure: ApiFailure): GatewayFailure => {
  switch (failure.kind) {
    case 'problem':
      return {
        kind: 'problem',
        operation: failure.operation,
        status: failure.status,
        code: failure.code,
        ...(failure.retryAfterMs === undefined ? {} : { retryAfterMs: failure.retryAfterMs }),
        requestId: failure.requestId,
      };
    case 'timeout':
      return { kind: 'timeout', operation: failure.operation, timeoutMs: failure.timeoutMs };
    case 'invalid_response':
      return {
        kind: 'invalid_response',
        operation: failure.operation,
        status: failure.status,
        ...(failure.retryAfterMs === undefined ? {} : { retryAfterMs: failure.retryAfterMs }),
      };
    case 'network':
      return { kind: 'network', operation: failure.operation };
    case 'cancelled':
      return { kind: 'cancelled', operation: failure.operation };
  }
};

const toProviderSummaries = (response: ProviderListResponse): ProviderSummary[] =>
  response.data.map((provider) => ({
    id: provider.id,
    name: provider.name,
    sourceKind: provider.sourceKind,
  }));

const toCitySummaries = (response: CityListResponse): CitySummary[] =>
  response.data.map((city) => ({
    id: city.id,
    name: city.name,
    providers: city.providers.map((provider) => ({
      id: provider.id,
      name: provider.name,
      sourceKind: provider.sourceKind,
    })),
  }));

const toServiceAreaSummaries = (response: ServiceAreaListResponse): ServiceAreaSummary[] =>
  response.data.map((area) => ({
    id: area.id,
    providerId: area.providerId,
    cityId: area.cityId,
    locality: area.locality,
    name: area.name,
    collectionEvents:
      area.collectionEvents.availability === 'available'
        ? {
            availability: 'available',
            timeZone: area.collectionEvents.timeZone,
            validity: area.collectionEvents.validity,
          }
        : { availability: 'unavailable' },
  }));

/**
 * Flattens the validated transport response onto the schedule payload the UI reads, or refuses it.
 *
 * The transport validators check every member of every record. What they cannot check is what this boundary is for:
 * two records of one collection (an exact repetition is collapsed; two that disagree are a contradiction no array
 * order may settle), and the shared domain rules every stored payload is held to — a declaration inside the product's
 * policy, and every event inside both its declaration and that policy, with a window on the day it claims, in the
 * source's zone, at a named place (closure review of revision 2, findings 1 and 1b). So the payload is built and then
 * validated against the very schema that validates it again on every read of the cache; a payload that would be
 * evicted from the cache is never delivered either.
 */
const toScheduleAnswer = (response: CollectionEventListResponse): ScheduleAnswer | undefined => {
  // The client contract refuses a response with no read day, so this is a defect guard, not a branch.
  if (servedCoverageOf(response.meta.periods) === undefined) {
    return undefined;
  }

  const identities = collapseIdentities(response.data);

  if (!identities.ok) {
    return undefined;
  }

  const periods = response.meta.periods.map(({ from, to, state }) => ({ from, to, state }));
  const onReadDay = (date: string): boolean =>
    periods.some(
      (period) =>
        (period.state === 'fresh' || period.state === 'stale') &&
        isWithinRange(date, { from: period.from, to: period.to }),
    );
  const parsed = SchedulePayloadSchema.safeParse({
    // Every event on a **read** day, not only those in the first presentable window: revision 3 dropped the rest here,
    // before the cache could compare them, and that loss is what let a superseded answer win the days after a gap
    // (closure review of revision 3, findings A and E). An event on a day the response marks unread is no statement
    // about that day and is not kept.
    events: [
      ...identities.events.filter((event) => onReadDay(event.date)),
      ...(response.meta.spillovers ?? []),
    ],
    provenance: {
      providerName: response.meta.provider.name,
      sourceName: response.meta.source.name,
      landingPageUrl: response.meta.source.landingPageUrl,
      attribution: response.meta.source.attribution,
      timeZone: response.meta.source.timeZone,
      locality: response.meta.serviceArea.locality,
      areaName: response.meta.serviceArea.name,
      ...(response.meta.publication && { publication: response.meta.publication }),
      retrievedAt: response.meta.retrievedAt,
      freshness: response.meta.freshness,
      coverage: response.meta.coverage.wasteTypes,
      collectionModes: response.meta.coverage.collectionModes,
      validity: { from: response.meta.validFrom, to: response.meta.validTo },
    },
    // The schema checks the events against the declaration; the window it is given only has to contain them.
    servedRange: { from: response.meta.range.from, to: response.meta.range.to },
    evidence: (response.meta.snapshot ?? response.meta.editions).map((edition) => ({
      id: edition.id,
      retrievedAt: edition.retrievedAt,
    })),
  });

  return parsed.success
    ? {
        provenance: parsed.data.provenance,
        evidence: parsed.data.evidence,
        periods,
        events: parsed.data.events.filter((e) => onReadDay(e.date)),
        ...(response.meta.revisions ? { revisions: response.meta.revisions } : {}),
        ...(response.meta.spillovers
          ? { spillovers: parsed.data.events.filter((e) => !onReadDay(e.date)) }
          : {}),
        ...(response.meta.snapshot ? { areaSnapshot: true as const } : {}),
        ...(response.meta.basis === undefined
          ? {}
          : {
              basis: response.meta.basis.map(({ from, to, editions }) => ({
                from,
                to,
                editions: [...editions],
              })),
            }),
      }
    : undefined;
};

/**
 * The **one** way known schedule becomes something presentable.
 *
 * Every cached presentation goes through here — the local restore at startup, the reminder's one day, and the answer
 * to a live request that knowledge outranks — so the rule that a partial intersection is never presented as coverage
 * of the whole requested window is stated exactly once. Projected against the range asked about, so the window is the
 * first presentable run **of that range** and every disputed, unverified or unknown day in it is named rather than
 * presented.
 *
 * `null` means nothing in the range may be presented, so no cached event may be shown at all.
 */
const restoreKnowledgeAgainst = (
  knowledge: Knowledge,
  requestedRange: SourceWindow,
): RestoredSchedulePayload | null => {
  const projection = project(knowledge, requestedRange);

  if (projection.kind === 'withheld') {
    return null;
  }

  const intersection = intersectRanges(projection.schedule.servedRange, requestedRange);

  if (intersection === undefined) {
    return null;
  }

  return {
    schedule: {
      ...projection.schedule,
      events: projection.schedule.events.filter((event) =>
        isWithinRange(event.date, intersection.displayRange),
      ),
    },
    coverage: intersection.coverage,
    displayRange: intersection.displayRange,
    storedAt: projection.storedAt,
    requestedRange,
  };
};

/**
 * Restores what is known, bounded by the intersection of what it covers and what is wanted now.
 *
 * The knowledge is its own **last-known capability snapshot**: every witness carries the validated `timeZone`,
 * `validFrom`, and `validTo` of the answer it came from, which is the same information the capability publishes.
 * Startup therefore never has to reach the network before it can decide what is covered, and the zone and window are
 * those of the most recently observed answer.
 *
 * `null` means nothing trustworthy is known. Nothing recorded, an expired witness, a today past the validity, a day
 * that is disputed or unverified, and a window that no longer overlaps are all that same statement, and none of them is
 * an error.
 */
const restoreFromKnowledge = (
  knowledge: Knowledge | undefined,
  now: Date,
  day?: ScheduleDayRequest,
): RestoredSchedulePayload | null => {
  const provenance = calendarOf(knowledge);

  if (knowledge === undefined || provenance === undefined) {
    return null;
  }

  const calendar = { timeZone: provenance.timeZone, validity: provenance.validity };

  if (day !== undefined) {
    let today: string;

    try {
      today = deriveLocalDate(calendar.timeZone, day.at);
    } catch {
      return null;
    }

    const date = addCalendarDays(today, day.daysAhead);

    return isWithinRange(date, calendar.validity)
      ? restoreKnowledgeAgainst(knowledge, { from: date, to: date })
      : null;
  }

  const target = deriveTargetRange(calendar, now);

  if (target.kind !== 'covered') {
    /**
     * No range, so nothing restorable — for either reason.
     *
     * `outside_validity` means the snapshot's window has passed. `unusable_zone` means the zone cannot be resolved on
     * this runtime, which an **older** build could have written. `null` is the correct answer to both, and the reminder
     * path reads this same value, so knowledge whose zone cannot decide a calendar date silently reminds nobody instead
     * of throwing in the background worker where no one would see it.
     */
    return null;
  }

  return restoreKnowledgeAgainst(knowledge, target.range);
};

export const createGateway = ({
  client,
  logger = consoleGatewayLogger,
  now = () => new Date(),
}: GatewayDependencies): Gateway => {
  /**
   * Identical concurrent reads share one upstream call, the same way the server coalesces concurrent
   * refreshes of one source.
   *
   * One map per operation rather than one keyed by the whole message, because coalescing has to happen *below*
   * the message boundary. Keying on the parsed message meant only `handle` was covered: the worker's own reads
   * called the operations directly and bypassed it entirely, so a reminder firing while the popup was open
   * issued a second identical HTTP request for the same provider, area, and range. Both entry points now go
   * through the same three functions, so both join the same flight.
   *
   * Typed per operation, so no cast is needed to get a result back out — a single `Map<string, Promise<unknown>>`
   * could only be read by asserting what came out of it.
   */
  const cityFlights = new Map<string, Promise<GatewayResult<CitySummary[]>>>();
  const householdRuleFlights = new Map<string, Promise<GatewayResult<HouseholdRulesSummary>>>();
  const providerFlights = new Map<string, Promise<GatewayResult<ProviderSummary[]>>>();

  const serviceAreaFlights = new Map<string, Promise<GatewayResult<ServiceAreaSummary[]>>>();

  const collectionEventFlights = new Map<string, Promise<GatewayResult<CollectionEventsPayload>>>();

  /**
   * Joins an identical flight, or starts one.
   *
   * The entry is removed as soon as the flight settles — success or failure alike — so a retry after a failure
   * really does issue a new request rather than being handed the failure that already happened.
   */
  const coalesce = <Data>(
    flights: Map<string, Promise<GatewayResult<Data>>>,
    key: string,
    operation: () => Promise<GatewayResult<Data>>,
  ): Promise<GatewayResult<Data>> => {
    const pending = flights.get(key);

    if (pending !== undefined) {
      return pending;
    }

    const flight = operation().finally(() => {
      flights.delete(key);
    });

    flights.set(key, flight);

    return flight;
  };

  const fail = (failure: GatewayFailure): GatewayResponse => {
    logFailure(logger, failure);

    return { ok: false, failure };
  };

  /**
   * How many times each cache key has been invalidated.
   *
   * A collection-events request captures the generation before it starts. If the key is invalidated while the
   * request is in flight, the generation moves on and the late response is refused the cache — otherwise it
   * would quietly recreate the very entry that was just withdrawn, and a provider that has stopped publishing
   * a calendar would keep answering through it.
   */
  const generations = new Map<string, number>();

  const generationOf = (key: string): number => generations.get(key) ?? 0;

  const cacheKeyFor = (parts: {
    readonly providerId: string;
    readonly serviceAreaId: string;
  }): string => toCacheKey({ origin: client.origin, ...parts });

  /**
   * Records a validated answer and says what the caller may present for the range it asked about.
   *
   * The answer handed back is always what is **known** after the answer was combined, projected onto that range —
   * never the response as it arrived — so a response that something newer or concurrent contradicts never presents the
   * days it is contradicted on (`schedule-knowledge`):
   *
   * - `live`: the answer is not superseded and every presented day is what it said, together with everything else that
   *   is known (the answer remains among the witnesses, and every one of them agrees on the presented days);
   * - `cached`: the answer was superseded by something already known, which is what is presented;
   * - `withheld`: no requested day is presentable — disputed, unverified, unknown — or storage refused (ADR 0008 I7: a
   *   decision storage did not keep is a failure to the caller, never the answer), or could not be read;
   * - `superseded`: a withdrawal overtook the request; the caller answers it as `cancelled`.
   *
   * Whether the area is withdrawn, which history the answer belongs to, and what a refused write protects are decided
   * by the store inside the same hold that combines the answer. Nothing here reads a marker.
   */
  type CacheOutcome =
    | { readonly kind: 'payload'; readonly payload: CollectionEventsPayload }
    | {
        readonly kind: 'withheld';
        readonly periods: readonly UncoveredPeriod[];
        readonly revalidate?: boolean;
        readonly storageFailure?: true;
      }
    | { readonly kind: 'superseded' };

  const cacheSchedule = async (
    // The parts it actually uses, rather than the message shape, so a worker-internal caller with no `kind`
    // reaches exactly the same caching decision.
    request: {
      readonly providerId: string;
      readonly serviceAreaId: string;
      readonly from: string;
      readonly to: string;
      readonly browse?: true | undefined;
    },
    answer: ScheduleAnswer,
    generationAtRequestStart: number,
  ): Promise<CacheOutcome> => {
    const key = cacheKeyFor(request);
    const range = { from: request.from, to: request.to };
    const unknown: CacheOutcome = {
      kind: 'withheld',
      periods: [{ ...range, state: 'unavailable' }],
    };
    const overtaken = (): boolean => generationOf(key) !== generationAtRequestStart;
    const recorded = await recordAnswer({
      origin: client.origin,
      providerId: request.providerId,
      serviceAreaId: request.serviceAreaId,
      answer,
      now: now(),
      isCurrent: () => !overtaken(),
      ...(request.browse ? { retainThrough: addCalendarDays(range.from, 90) } : {}),
    });

    if (recorded.kind === 'superseded' || overtaken()) {
      // Withdrawn while this request was in flight. It may not recreate the entry or be delivered.
      logger.warn('AbfallRadar discarded a superseded schedule write', {
        operation: 'listCollectionEvents',
      });

      return { kind: 'superseded' };
    }

    if (recorded.kind === 'unreadable' || !recorded.durable) {
      // Kept in this worker and, where it could be, protected on disk; but this caller is told storage refused, not
      // handed the answer as if it had been kept. Nothing about the error is logged: it could carry a payload.
      logCacheFailure(logger, CACHE_STORAGE_UNAVAILABLE);

      return { ...unknown, storageFailure: true };
    }

    if (recorded.recovered) {
      noteWithdrawalStatus(request, 'present');
    }

    const projection = project(recorded.knowledge, range, request.browse);

    if (projection.kind === 'withheld') {
      logger.warn('AbfallRadar withheld a schedule it cannot verify', {
        operation: 'listCollectionEvents',
      });

      return {
        kind: 'withheld',
        periods: projection.periods,
        revalidate:
          !!recorded.knowledge && !!answer.areaSnapshot && needsCoveringRead(recorded.knowledge),
      };
    }

    if (remains(recorded.knowledge, answer)) {
      return { kind: 'payload', payload: { kind: 'live', schedule: projection.schedule } };
    }

    const restored =
      recorded.knowledge === undefined ? null : restoreKnowledgeAgainst(recorded.knowledge, range);

    // The projection above was presentable over this same range, so this only guards the type.
    return restored === null ? unknown : { kind: 'payload', payload: { kind: 'cached', restored } };
  };

  /**
   * The one restore both surfaces go through, and the one place a withdrawal is enforced on the way out.
   *
   * The popup reaches this by message and the reminder calls it directly, so "a withdrawn schedule is never restored" is
   * a property of the worker rather than of whichever caller remembered. The store answers withdrawn for an area this
   * worker withdrew before anything is read, and for one a marker withdraws; `unknown` when either storage item cannot
   * be read. The generation is compared again after the read, because a withdrawal can begin while it is under way.
   *
   * An unreadable store is "nothing trustworthy is known", which is exactly what `null` says. It is not a failure, so
   * it never becomes an error state or blocks a live refresh.
   */
  const restoreCachedSchedule = async (
    parts: {
      readonly providerId: string;
      readonly serviceAreaId: string;
    },
    read: HeldScheduleReader = readSchedule,
    day?: ScheduleDayRequest,
  ): Promise<RestoredSchedulePayload | null> => {
    const key = cacheKeyFor(parts);
    const generationAtRestoreStart = generationOf(key);
    const identity = { origin: client.origin, ...parts };

    // Before any storage is touched, and it cannot fail.
    if (isWithdrawnHere(identity)) {
      noteWithdrawalStatus(parts, 'withdrawn');

      return null;
    }

    const state = await read(identity, now());

    if (generationOf(key) !== generationAtRestoreStart || isWithdrawnHere(identity)) {
      return null;
    }

    if (state.kind === 'unknown') {
      // Fails closed, and says so: the reminder gives no instruction for an area whose withdrawal it cannot rule out.
      noteWithdrawalStatus(parts, 'unknown');

      return null;
    }

    if (state.kind === 'withdrawn') {
      noteWithdrawalStatus(parts, 'withdrawn');

      return null;
    }

    noteWithdrawalStatus(parts, 'present');

    return restoreFromKnowledge(state.knowledge, now(), day);
  };

  /**
   * Withdraws everything the worker holds for one area.
   *
   * - The **generation** is advanced first, in memory, and cannot fail: a collection-events request already in flight
   *   is refused the store *and* refused delivery from this line onwards. The store marks the area withdrawn in memory
   *   in the same synchronous step, so nothing started afterwards presents it either.
   * - The marker and the eviction touch storage and are **best-effort**. Reporting a refused write as a failure would
   *   block the withdrawal, so a device whose storage was refusing writes kept a selection pointing at an area the
   *   operator no longer serves. The authoritative fact is that this area publishes nothing, and that holds whether or
   *   not storage cooperated; the caller's next step clears the selection.
   */
  const invalidateCachedSchedule = async (parts: {
    readonly providerId: string;
    readonly serviceAreaId: string;
  }): Promise<void> => {
    const key = cacheKeyFor(parts);

    generations.set(key, generationOf(key) + 1);
    // And the worker-wide epoch a decision already taken compares against before it acts (`withdrawal-epoch`).
    advanceWithdrawalEpoch(parts);

    if (!(await withdrawSchedule({ origin: client.origin, ...parts }, now()))) {
      // Kind-only, like every local failure: the storage rejection could name an internal path.
      logCacheFailure(logger, CACHE_STORAGE_UNAVAILABLE);
    }
  };

  /**
   * The three API reads, each in exactly one place, **uncoalesced**.
   *
   * Private on purpose: nothing may call these directly. Every caller goes through the coalesced wrappers
   * below, which is what makes "one identical request at a time" a property of the gateway rather than of
   * whichever entry point happened to be used. `run` shapes their results into message envelopes and the
   * public methods hand them back directly, so the transport call, the failure translation, the cache write
   * and the generation check are written once and cannot drift between the popup's path and the worker's own.
   */
  const readCities = async (): Promise<GatewayResult<CitySummary[]>> => {
    const result = await client.listCities();

    if (!result.ok) {
      const failure = toGatewayFailure(result.failure);

      logFailure(logger, failure);

      return { ok: false, failure };
    }

    return { ok: true, data: toCitySummaries(result.data) };
  };

  /**
   * The municipal rules for the bins the operator publishes no calendar for.
   *
   * Validated again on the way out, like every other payload crossing this boundary: the popup turns
   * these rules into dates somebody acts on, so a malformed replacement must be a failure here rather
   * than a plausible date there.
   */
  const readHouseholdRules = async (
    providerId: string,
  ): Promise<GatewayResult<HouseholdRulesSummary>> => {
    const result = await client.getHouseholdRules(providerId);

    if (!result.ok) {
      const failure = toGatewayFailure(result.failure);

      logFailure(logger, failure);

      return { ok: false, failure };
    }

    const parsed = HouseholdRulesSummarySchema.safeParse(result.data.data);

    if (!parsed.success) {
      const failure = {
        kind: 'invalid_response',
        operation: 'getHouseholdRules',
        status: 0,
      } as const;

      logFailure(logger, failure);

      return { ok: false, failure };
    }

    return { ok: true, data: parsed.data };
  };

  const readProviders = async (): Promise<GatewayResult<ProviderSummary[]>> => {
    const result = await client.listProviders();

    if (!result.ok) {
      const failure = toGatewayFailure(result.failure);

      logFailure(logger, failure);

      return { ok: false, failure };
    }

    return { ok: true, data: toProviderSummaries(result.data) };
  };

  const readServiceAreas = async (
    providerId: string,
  ): Promise<GatewayResult<ServiceAreaSummary[]>> => {
    const result = await client.listServiceAreas(providerId);

    if (!result.ok) {
      const failure = toGatewayFailure(result.failure);

      logFailure(logger, failure);

      return { ok: false, failure };
    }

    return { ok: true, data: toServiceAreaSummaries(result.data) };
  };

  const readCollectionEvents = async (request: {
    readonly providerId: string;
    readonly serviceAreaId: string;
    readonly from: string;
    readonly to: string;
    readonly browse?: true | undefined;
  }): Promise<GatewayResult<CollectionEventsPayload>> => {
    const key = cacheKeyFor(request);
    // Captured before the request begins, so an invalidation landing mid-flight is detectable afterwards.
    const generationAtRequestStart = generationOf(key);

    /**
     * Whether an invalidation has overtaken this request.
     *
     * The generation governs **delivery**, not only caching. Refusing the cache write while still handing the
     * response back left the schedule reaching a surface anyway: the popup rendered a calendar the provider had
     * withdrawn moments earlier, and the reminder built a notification from it. Neither one re-checks — by the
     * time they hold a payload, the decision has already been made for them.
     *
     * Asked at every point where control has been given up and taken back: after the HTTP round trip, after the
     * cache work, and once more immediately before returning. Anything less leaves a window between the last
     * check and the return in which an invalidation lands unnoticed.
     */
    const isSuperseded = (): boolean => generationOf(key) !== generationAtRequestStart;

    /**
     * What a superseded request answers with.
     *
     * `cancelled` is the existing member for work the user themselves replaced — the view layer already reads it
     * as a supersession rather than an error, so no surface renders a failure for it and no notification follows.
     * It carries no request identifier, because none was fabricated: a `requestId` belongs to a validated Problem
     * Details body, and inventing one would name something no server log contains.
     */
    const superseded = (): GatewayResult<CollectionEventsPayload> => ({
      ok: false,
      failure: { kind: 'cancelled', operation: 'listCollectionEvents' },
    });

    let result = await client.listCollectionEvents({
      providerId: request.providerId,
      serviceAreaId: request.serviceAreaId,
      range: { from: request.from, to: request.to },
      // Partial, so a calendar edition that fails costs only its own days: December stays on screen and
      // in reminders when January cannot be read, and the response says which days are missing.
      coverage: 'partial',
    });

    // A one-day 503 carries no schedule. Only a retained multi-edition
    // decision can use a neighbouring correction. Ask once for that same
    // retained span, and admit only evidence relevant to the requested day.
    let recovery = false;
    if (
      !result.ok &&
      result.failure.kind === 'problem' &&
      result.failure.code === 'UPSTREAM_SOURCE_UNAVAILABLE' &&
      request.from === request.to &&
      !isSuperseded()
    ) {
      const prior = await readSchedule(
        {
          origin: client.origin,
          providerId: request.providerId,
          serviceAreaId: request.serviceAreaId,
        },
        now(),
      );
      if (isSuperseded()) return superseded();
      const known = prior.kind === 'present' ? prior.knowledge : undefined;
      const from = known?.days[0]?.date,
        to = known?.days.at(-1)?.date;
      if (
        known?.revisions?.length &&
        from &&
        to &&
        from < to &&
        from <= request.from &&
        request.to <= to &&
        known.days.some((d) => d.date === request.from && d.claims.some((c) => c.basis.length > 1))
      ) {
        const wider = await client.listCollectionEvents({
          providerId: request.providerId,
          serviceAreaId: request.serviceAreaId,
          range: { from, to },
          coverage: 'partial',
        });
        if (isSuperseded()) return superseded();
        if (wider.ok && wider.data.meta.revisions) {
          result = wider;
          recovery = true;
        }
      }
    }

    if (!result.ok) {
      // A failed refresh writes nothing and preserves every still-usable entry.
      const failure = toGatewayFailure(result.failure);

      logFailure(logger, failure);

      return { ok: false, failure };
    }

    // Checked after the HTTP round trip and its validation, before anything is stored or handed back.
    if (isSuperseded()) {
      return superseded();
    }

    // The answer may be the stored entry rather than this response, when the stored one is newer — and it
    // says which, so no caller can label a restored entry as live.
    const answer = toScheduleAnswer(result.data);

    if (answer === undefined) {
      const failure: GatewayFailure = {
        kind: 'invalid_response',
        operation: 'listCollectionEvents',
        status: 200,
      };

      logFailure(logger, failure);

      return { ok: false, failure };
    }

    const restrict = (wider: ScheduleAnswer): ScheduleAnswer => ({
      ...wider,
      periods: wider.periods.flatMap((p) => {
        const range = intersectRanges(p, request);
        return range ? [{ ...range.displayRange, state: p.state }] : [];
      }),
      events: wider.events.filter((e) => isWithinRange(e.date, request)),
    });
    let outcome = await cacheSchedule(
      request,
      recovery ? restrict(answer) : answer,
      generationAtRequestStart,
    );
    const validity = answer.provenance.validity;
    if (
      !recovery &&
      outcome.kind === 'withheld' &&
      outcome.revalidate &&
      !isSuperseded() &&
      (request.from !== validity.from || request.to !== validity.to)
    ) {
      // One attempt after a provider restart, never on a normal rollover.
      // Reconstruct the server's view before accepting the projection. No
      // earlier year or extra browsing days enter this caller's schedule.
      const wider = await client.listCollectionEvents({
        providerId: request.providerId,
        serviceAreaId: request.serviceAreaId,
        range: validity,
        coverage: 'partial',
      });
      if (isSuperseded()) return superseded();
      const resolved = wider.ok ? toScheduleAnswer(wider.data) : undefined;
      if (resolved?.areaSnapshot) {
        outcome = await cacheSchedule(request, restrict(resolved), generationAtRequestStart);
      }
    }

    // Checked again after the cache work, which awaits storage and is where an invalidation most easily lands.
    if (outcome.kind === 'superseded' || isSuperseded()) {
      return superseded();
    }

    if (outcome.kind === 'withheld') {
      const failure: GatewayFailure = {
        kind: 'withheld',
        operation: 'listCollectionEvents',
        ...(outcome.storageFailure ? { storageFailure: true as const } : {}),
        periods: outcome.periods.map((period) => ({ ...period })),
      };

      logFailure(logger, failure);

      return { ok: false, failure };
    }

    const payload = outcome.payload;

    return { ok: true, data: payload };
  };

  /**
   * The public reads. One flight per distinct question, shared by every caller.
   *
   * The keys spell out exactly what makes two requests the same question: the operation, and every parameter
   * that changes the answer. A different provider, area, or range is a different question and gets its own
   * request — which is why the range is part of the collection-events key rather than only the area.
   */
  const listCities = (): Promise<GatewayResult<CitySummary[]>> =>
    coalesce(cityFlights, 'list_cities', readCities);

  const listProviders = (): Promise<GatewayResult<ProviderSummary[]>> =>
    coalesce(providerFlights, 'list_providers', readProviders);

  const getHouseholdRules = (providerId: string): Promise<GatewayResult<HouseholdRulesSummary>> =>
    coalesce(householdRuleFlights, providerId, () => readHouseholdRules(providerId));

  const listServiceAreas = (providerId: string): Promise<GatewayResult<ServiceAreaSummary[]>> =>
    coalesce(serviceAreaFlights, providerId, () => readServiceAreas(providerId));

  const listCollectionEvents = (request: {
    readonly providerId: string;
    readonly serviceAreaId: string;
    readonly from: string;
    readonly to: string;
    readonly browse?: true | undefined;
  }): Promise<GatewayResult<CollectionEventsPayload>> =>
    coalesce(
      collectionEventFlights,
      /**
       * The generation is part of the key, so an invalidation ends the flight rather than poisoning it.
       *
       * Two callers asking the same question at the same moment still share one request — that is what coalescing
       * is for. But a caller arriving *after* an invalidation is asking a different question: the entry it would
       * have joined is now destined to be refused, and handing it that refusal would fail a request that had every
       * right to succeed. A new generation means a new key, so it starts its own flight.
       */
      `${request.providerId}|${request.serviceAreaId}|${request.from}|${request.to}|${request.browse === true}|${generationOf(
        cacheKeyFor(request),
      )}`,
      () => readCollectionEvents(request),
    );

  /**
   * The settings to report alongside an outcome that deliberately wrote nothing.
   *
   * Read as a *state* rather than through `readSettings`, so the one window the mutation queue cannot cover — a
   * newer build writing between the mutation being refused and this read — is refused here too. `readSettings`
   * would answer that value with the migration's v2 defaults, and reporting those as the current settings would
   * put a fresh installation in front of someone whose real settings are on disk.
   *
   * It raises the same error the mutations do, so the one handler below states it once.
   */
  const settingsAfterRefusal = async (): Promise<AppSettings> => {
    const state = await readSettingsState();

    if (state.status === 'unsupported_version') {
      throw new UnsupportedSettingsVersionError();
    }

    return state.settings;
  };

  /**
   * The settings intents, applied by the **one** context that owns the settings item.
   *
   * Each one delegates straight to the repository, whose queue is the only serialization that can work: the
   * popup and this worker are separate module instances, so a queue in a module variable serializes each context
   * against itself and neither against the other. Routing every mutation here is what makes "one queue" true
   * rather than aspirational.
   *
   * A storage rejection is translated into the failure vocabulary rather than escaping. The popup has to be able
   * to show its own recoverable error, and an alarm handler must not be taken down by a refused write.
   */
  const runSettings = async (
    request: Extract<GatewayRequest, { kind: SettingsRequestKind }>,
  ): Promise<GatewayResponse> => {
    try {
      switch (request.kind) {
        case 'read_settings': {
          // Read here as well as written here, so a migration write can never happen inside the popup — where it
          // would be a second, unserialized writer of the same key.
          const state = await readSettingsState();

          if (state.status === 'unsupported_version') {
            /**
             * A newer build wrote this. The migration answers with defaults, which are correct for leaving the
             * stored object alone and completely wrong to hand back as a person's settings — so the state is
             * reported instead, and the surface explains it rather than offering an editable fresh installation.
             */
            logSettingsFailure(logger, SETTINGS_UNSUPPORTED_VERSION);

            return { ok: false, failure: SETTINGS_UNSUPPORTED_VERSION };
          }

          return { ok: true, data: state.settings };
        }

        case 'select_service_area': {
          const result = await persistSelection({
            selection: request.selection,
            evidence: request.evidence,
          });

          return {
            ok: true,
            data:
              result.outcome === 'persisted'
                ? { outcome: 'persisted', settings: result.settings }
                : { outcome: result.outcome, settings: await settingsAfterRefusal() },
          };
        }

        case 'save_settings': {
          const result = await persistSettings({
            expectedSelection: request.expectedSelection,
            expectedHousehold: request.expectedHousehold,
            // The version is this build's to state, never something a caller may assert.
            settings: {
              version: SETTINGS_SCHEMA_VERSION,
              selection: request.selection,
              remindersEnabled: request.remindersEnabled,
              reminderDaysBefore: request.reminderDaysBefore,
              reminderTime: request.reminderTime,
              visibleWasteTypes: [...request.visibleWasteTypes],
              household: request.household,
            },
            ...(request.evidence === undefined ? {} : { evidence: request.evidence }),
          });

          if (result.outcome === 'persisted') {
            return { ok: true, data: { outcome: 'persisted', settings: result.settings } };
          }

          if (result.outcome === 'conflict') {
            // The stale draft wrote nothing. What comes back is the newer value it was refused in favour of.
            return { ok: true, data: { outcome: 'conflict', settings: result.currentSettings } };
          }

          return {
            ok: true,
            data: { outcome: result.outcome, settings: await settingsAfterRefusal() },
          };
        }

        case 'save_presentation': {
          /**
           * Only the named preferences, applied inside the repository's serialized operation to what is stored
           * at that moment — so nothing observed before this request was sent can be written back.
           */
          const settings = await persistPresentation({
            ...(request.locale === undefined ? {} : { locale: request.locale }),
            ...(request.appearance === undefined ? {} : { appearance: request.appearance }),
          });

          return { ok: true, data: settings };
        }

        case 'invalidate_selection_if_matches': {
          const result = await invalidateSelectionIfMatches(request.expectedSelection);

          return { ok: true, data: { outcome: result.outcome, settings: result.settings } };
        }
      }
    } catch (error) {
      if (error instanceof UnsupportedSettingsVersionError) {
        // A mutation refused before it read or wrote anything, because the stored value is a newer build's.
        logSettingsFailure(logger, SETTINGS_UNSUPPORTED_VERSION);

        return { ok: false, failure: SETTINGS_UNSUPPORTED_VERSION };
      }

      /**
       * Storage refused, or the stored value could not be read at all.
       *
       * Reported in the settings command's **own** failure family, carrying its kind and nothing else. It used to
       * be an `invalid_response` attributed to `listProviders`, which invented three things at once: a request
       * that was never made, an operation that had nothing to do with it, and an HTTP status for an operation
       * that speaks no HTTP. Anyone reading the log line would have gone looking for a provider-catalogue
       * failure that does not exist.
       *
       * Nothing about the underlying rejection crosses the boundary — it could name an internal storage path or
       * carry a stack — and the popup turns this into its own locally owned recoverable state.
       */
      logSettingsFailure(logger, SETTINGS_STORAGE_UNAVAILABLE);

      return { ok: false, failure: SETTINGS_STORAGE_UNAVAILABLE };
    }
  };

  const run = async (request: GatewayRequest): Promise<GatewayResponse> => {
    if (isSettingsRequest(request)) {
      return runSettings(request);
    }

    switch (request.kind) {
      case 'list_cities':
        return listCities();

      case 'list_providers':
        return listProviders();

      case 'get_household_rules':
        return getHouseholdRules(request.providerId);

      case 'list_service_areas':
        return listServiceAreas(request.providerId);

      case 'list_collection_events':
        return listCollectionEvents(request);

      case 'restore_cached_schedule':
        return {
          ok: true,
          data: await restoreCachedSchedule({
            providerId: request.providerId,
            serviceAreaId: request.serviceAreaId,
          }),
        };

      case 'invalidate_cached_schedule': {
        await invalidateCachedSchedule({
          providerId: request.providerId,
          serviceAreaId: request.serviceAreaId,
        });

        /**
         * Acknowledged whether or not storage cooperated.
         *
         * The part that matters has already happened and cannot fail: the generation moved, so nothing in flight
         * can write the cache or be delivered. Reporting a refused *eviction* as a failure would stop the caller
         * from clearing the selection, leaving it pointing at an area the operator no longer serves.
         */
        return { ok: true, data: null };
      }
    }
  };

  return {
    listCities,
    getHouseholdRules,
    listProviders,
    listServiceAreas,
    listCollectionEvents,
    restoreCachedSchedule,
    invalidateCachedSchedule,

    async handle(message) {
      const request = GatewayRequestSchema.safeParse(message);

      if (!request.success) {
        // Raised before anything about the request is known to be valid, so there is no trustworthy
        // operation to name and nothing about the message is echoed back.
        return fail(UNSUPPORTED_MESSAGE);
      }

      /**
       * No coalescing of its own. `run` delegates to the public reads, which are where flights are shared, so
       * wrapping again here would put a second layer keyed on the message — and that layer is precisely what
       * left the worker's own reads outside the boundary. The two cache operations are deliberately not
       * coalesced with anything: an invalidation joining a read's flight would return a read's answer, and a
       * read joining an invalidation's would report an eviction as a schedule.
       */
      try {
        return await run(request.data);
      } catch {
        // The last resort, which no known path reaches: the mappings are typed rather than parsed, cache
        // writes are best-effort, and cache reads fall back to `null`. It exists because a dropped reply
        // would leave the popup waiting forever, and a defect must not be able to cause that. Nothing
        // about the error is logged or returned — it could carry a URL, a payload, or a stack trace.
        if (request.data.kind === 'invalidate_cached_schedule') {
          // Answers in the cache family, which is the only family its envelope accepts. Attributing a defect here
          // to `listCollectionEvents` with a status of `0` would describe a request that was never made.
          logCacheFailure(logger, CACHE_STORAGE_UNAVAILABLE);

          return { ok: false, failure: CACHE_STORAGE_UNAVAILABLE };
        }

        const operation = operationOf(request.data);

        if (operation === null) {
          // A settings intent, which answers in its own family and names no operation.
          logSettingsFailure(logger, SETTINGS_STORAGE_UNAVAILABLE);

          return { ok: false, failure: SETTINGS_STORAGE_UNAVAILABLE };
        }

        return fail({
          kind: 'invalid_response',
          operation,
          // No response existed, so there is no status the server sent. Stated as `0` rather than as a
          // plausible-looking `500`, and never rendered to a user.
          status: 0,
        });
      }
    },
  };
};

/**
 * The operation a request belongs to.
 *
 * The local restore performs no request, so it is attributed to the schedule operation the caller was
 * trying to satisfy rather than to a manufactured value.
 */
const operationOf = (request: GatewayRequest) => {
  switch (request.kind) {
    case 'list_cities':
      return 'listCities' as const;
    case 'list_providers':
      return 'listProviders' as const;
    case 'get_household_rules':
      return 'getHouseholdRules' as const;
    case 'list_service_areas':
      return 'listServiceAreas' as const;
    case 'list_collection_events':
    case 'restore_cached_schedule':
    case 'invalidate_cached_schedule':
      return 'listCollectionEvents' as const;
    case 'read_settings':
    case 'select_service_area':
    case 'save_settings':
    case 'save_presentation':
    case 'invalidate_selection_if_matches':
      /**
       * Unreachable: a settings intent performs no HTTP request, so it never reaches the last-resort handler that
       * needs an operation to attribute a defect to. `runSettings` catches its own failures and answers in its own
       * family, which is exactly why nothing here has to invent an operation for it.
       *
       * `null` rather than a plausible-looking `'listProviders'`, so a caller has to decide what to do about the
       * absence instead of being handed a value that reads like a real operation and describes nothing.
       */
      return null;
  }
};
