import { declaredValidity, declaresEveryDay } from '@abfall-radar/data-providers';
import {
  type CollectionEvent,
  collapseIdentities,
  coverageViolation,
  eventViolation,
} from '@abfall-radar/domain';
import type { FastifyPluginAsyncZod } from '@fastify/type-provider-zod';
import {
  ApiProblem,
  CollectionEventsNotFoundProblemSchema,
  ProblemDetailsSchema,
  ScheduleRangeNotCoveredProblemSchema,
  UpstreamSourceInvalidProblemSchema,
  UpstreamSourceUnavailableProblemSchema,
  ValidationProblemSchema,
} from '../../http/problem-details';
import { findProviderEntry } from '../../providers/provider-catalogue';
import {
  CollectionEventListResponseSchema,
  CollectionEventParamsSchema,
  CollectionEventQuerySchema,
} from './collection-events.schemas';

/**
 * Maps a domain event onto the transport model: `districtId` becomes `serviceAreaId` and `type` becomes
 * `wasteType`. Nothing provider-specific crosses this boundary — no `UID`, `DTSTAMP`, `DESCRIPTION`,
 * recurrence rule, or upstream URL exists to expose, because the adapter never returns one.
 */
const toTransportEvent = (event: CollectionEvent) => {
  const shared = {
    id: event.id,
    serviceAreaId: event.districtId,
    wasteType: event.type,
    date: event.date,
    title: event.title,
    source: event.source,
  };

  return event.collectionMode === 'mobile_drop_off'
    ? {
        ...shared,
        collectionMode: event.collectionMode,
        timing: event.timing,
        location: event.location,
      }
    : { ...shared, collectionMode: event.collectionMode, timing: event.timing };
};

type CoverageState = 'fresh' | 'stale' | 'unavailable' | 'invalid' | 'not_published';

const isUsable = (state: CoverageState): boolean => state === 'fresh' || state === 'stale';

/**
 * The problem for a request nothing usable can be served for, decided by the **requested** days alone.
 *
 * Each requested day already carries the provider's verdict on it, computed from every edition that decides it. So
 * the answer is read from those days rather than from whichever edition failed first: a neighbour that failed for a
 * different reason is not what is wrong with the days asked for (closure review of revision 2, finding 8). The
 * precedence is the reconciliation's own ranking: a day the source did not answer for (`unavailable`, retryable)
 * outranks a day it answered unusably (`invalid`), which outranks a day nothing is published for.
 */
const problemForUnusableDays = (
  periods: readonly { readonly state: CoverageState }[],
): ApiProblem => {
  const unusable = periods.filter((period) => !isUsable(period.state));

  if (unusable.some((period) => period.state === 'unavailable')) {
    return ApiProblem.upstreamSourceUnavailable();
  }

  return unusable.some((period) => period.state === 'invalid')
    ? ApiProblem.upstreamSourceInvalid()
    : ApiProblem.scheduleRangeNotCovered();
};

/**
 * Why the route cannot stand behind these events, or `undefined` when it can.
 *
 * The provider is trusted to produce these invariants; the route checks them anyway, because it is the last boundary
 * an installed client has — a client built against the frozen AR-009 contract knows nothing of declared modes and
 * acts on every event it receives (closure review of revision 2, findings 1 and 1b). Each check is the shared domain
 * rule every client applies too, so no surface can serve what another would refuse.
 */
const servingViolation = (
  events: readonly ReturnType<typeof toTransportEvent>[],
  coverage: {
    readonly wasteTypes: readonly string[];
    readonly collectionModes: readonly {
      readonly wasteType: string;
      readonly modes: readonly string[];
    }[];
  },
  periods: readonly { readonly from: string; readonly to: string; readonly state: CoverageState }[],
  timeZone: string,
  spillover = false,
): string | undefined => {
  const declaration = coverageViolation(coverage, events);

  if (declaration !== undefined) {
    return declaration;
  }

  for (const event of events) {
    const violation = eventViolation(event, timeZone);

    if (violation !== undefined) {
      return violation;
    }

    const period = periods.find(
      (candidate) => event.date >= candidate.from && event.date <= candidate.to,
    );

    if (
      period === undefined ||
      (spillover ? period.state !== 'unavailable' : !isUsable(period.state))
    ) {
      return spillover ? 'misplaced-spillover' : 'event-on-unusable-day';
    }
  }

  return undefined;
};

export const collectionEventRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/providers/:providerId/service-areas/:serviceAreaId/collection-events',
    {
      schema: {
        operationId: 'listCollectionEvents',
        summary: 'List official collection events for a service area',
        description: [
          'Returns the collection events the responsible municipal operator published for the selected service area, filtered to the requested inclusive range.',
          'Each event is one of two variants, discriminated by `collectionMode`: a `curbside` event has an `all_day` timing and no location, and a `mobile_drop_off` event has a `time_window` timing with `startsAt`, `endsAt`, and `timeZone`, plus a location. No other combination is ever returned, so a client can switch on `collectionMode` and rely on the rest of the shape.',
          'Events are filtered on their local `date`, so a timed drop-off belongs to the day a person would look for it under rather than to the day of its UTC instant.',
          '`meta` states where the data came from, when it was retrieved, which period the source covers, whether it is fresh or stale, and which waste types the source declares. `id` is opaque: its readable prefix exists for operators, and clients must not parse it.',
          'An area may publish one official calendar per period, and the operator keeps the previous one online after publishing the next, so a range can span two calendars — December and January, for example. They are combined: a collection both restate appears once, a collection either cancels explicitly is removed, and a calendar that fails never removes another calendar’s collections.',
          'By default (`coverage=complete`) a `200` means every day of the range was covered and read, which is the contract every earlier client relies on. With `coverage=partial` a response also succeeds when only some days could be read, and `meta.periods` says, day by day, which were read, which could not be, and which are not published; a client must not present an absence of events on an incomplete or unpublished day as no collection.',
        ].join('\n\n'),
        tags: ['Schedules'],
        params: CollectionEventParamsSchema,
        querystring: CollectionEventQuerySchema,
        response: {
          200: CollectionEventListResponseSchema,
          400: ValidationProblemSchema,
          // One entry per status code: an operation cannot document three separate 404 responses, so the
          // three reasons travel as a `oneOf` discriminated on `code`.
          404: CollectionEventsNotFoundProblemSchema,
          422: ScheduleRangeNotCoveredProblemSchema,
          500: ProblemDetailsSchema,
          502: UpstreamSourceInvalidProblemSchema,
          503: UpstreamSourceUnavailableProblemSchema,
        },
      },
    },
    async (request) => {
      const { providerId, serviceAreaId } = request.params;
      const { from, to, coverage } = request.query;

      const entry = findProviderEntry(app.providerCatalogue, providerId);

      if (entry === undefined) {
        throw ApiProblem.providerNotFound();
      }

      // The demo provider publishes no official calendar for any area, so the resource genuinely does
      // not exist for it. Serving generated data here would require inventing a retrieval time and a
      // validity window, which would present demo data in official clothing.
      if (entry.sourceKind !== 'official_ics') {
        const areas = await entry.provider.getDistricts();

        throw areas.some((area) => area.id === serviceAreaId)
          ? ApiProblem.collectionEventsNotAvailable()
          : ApiProblem.serviceAreaNotFound();
      }

      const area = entry.provider.findServiceArea(serviceAreaId);

      if (area === undefined) {
        throw ApiProblem.serviceAreaNotFound();
      }

      const range = { from, to };
      const validity = declaredValidity(area);

      // Decided from the declared editions alone, before any upstream request. A source that legitimately
      // contains no collection in a covered range returns an empty list instead. A strict request may not
      // cross a gap between editions either: those days are not covered, and the strict contract has no
      // way to say so other than refusing.
      if (
        from < validity.from ||
        to > validity.to ||
        (coverage === 'complete' && !declaresEveryDay(area, range))
      ) {
        throw ApiProblem.scheduleRangeNotCovered();
      }

      // Rejects only on a defect of ours, which the single error boundary logs and answers as a `500`.
      const schedule = await entry.provider.getCollectionSchedule(serviceAreaId, range);
      const failed = schedule.editions.flatMap((edition) =>
        edition.status === 'failed' ? [edition] : [],
      );
      const usable = schedule.periods.filter(
        (period) => period.state === 'fresh' || period.state === 'stale',
      );
      const answerable =
        coverage === 'complete' ? usable.length === schedule.periods.length : usable.length > 0;

      for (const edition of failed) {
        // Logged in full, returned sanitized: `err` carries the upstream reason and its cause for an
        // operator, while the response is built from the problem catalogue and the periods alone.
        request.log[answerable ? 'warn' : 'error'](
          {
            err: edition.failure,
            requestId: request.id,
            providerId: area.providerId,
            serviceAreaId: area.serviceAreaId,
            editionId: edition.editionId,
          },
          answerable
            ? 'An official calendar edition failed; the response reports its days as incomplete'
            : 'Official source refresh failed and no valid schedule was available',
        );
      }

      if (!answerable || schedule.retrievedAt === undefined) {
        // Every day is unpublished or unreadable, or a strict request has an unusable day. A day can also be unusable
        // with every edition read — a collection the latest file omitted, or two statements of one entry that
        // contradict each other — and that is the source being unusable, not the range being unpublished.
        throw problemForUnusableDays(schedule.periods);
      }

      for (const edition of schedule.editions) {
        if (edition.status === 'read' && edition.freshness === 'stale') {
          request.log.warn(
            {
              requestId: request.id,
              providerId: area.providerId,
              serviceAreaId: area.serviceAreaId,
              editionId: edition.editionId,
              reason: edition.staleWarning?.reason,
              retrievedAt: edition.retrievedAt,
            },
            edition.staleWarning
              ? 'Serving a stale official schedule because the last refresh failed'
              : 'Serving a stale official schedule pending a full source check',
          );
        }
      }

      // Filtered on the local calendar date. ISO dates sort lexicographically, so this needs no parsing
      // and cannot be shifted by a time zone.
      const identities = collapseIdentities(
        schedule.events
          .filter((event) => event.date >= from && event.date <= to)
          .map(toTransportEvent),
      );
      const spillovers = schedule.spillovers?.map(toTransportEvent) ?? [];
      const violation = identities.ok
        ? (servingViolation(
            identities.events,
            schedule.coverage,
            schedule.periods,
            area.timeZone,
          ) ??
          servingViolation(spillovers, schedule.coverage, schedule.periods, area.timeZone, true))
        : 'conflicting-identity';

      if (!identities.ok || violation !== undefined) {
        // A defect of the provider, not of the source: logged for an operator with only the rule that failed, never
        // with the event, and answered as the source being unusable.
        request.log.error(
          {
            requestId: request.id,
            providerId: area.providerId,
            serviceAreaId: area.serviceAreaId,
            violation,
          },
          'Refused to serve a schedule that breaks a serving invariant',
        );

        throw ApiProblem.upstreamSourceInvalid();
      }

      return {
        data: [...identities.events],
        meta: {
          provider: {
            id: entry.provider.id,
            name: entry.provider.name,
            sourceKind: entry.sourceKind,
          },
          serviceArea: {
            id: area.serviceAreaId,
            locality: area.locality,
            name: area.areaName,
          },
          source: schedule.provenance,
          retrievedAt: schedule.retrievedAt,
          validFrom: schedule.validFrom,
          validTo: schedule.validTo,
          freshness: schedule.freshness,
          coverage: {
            wasteTypes: [...schedule.coverage.wasteTypes],
            collectionModes: schedule.coverage.collectionModes.map(({ wasteType, modes }) => ({
              wasteType,
              modes: [...modes],
            })),
          },
          range,
          periods: schedule.periods.map((period) => ({ ...period })),
          editions: schedule.evidence.map((evidence) => ({
            id: evidence.editionId,
            retrievedAt: evidence.retrievedAt,
          })),
          ...(schedule.publication && {
            publication: {
              version: schedule.publication.version,
              checks: [...schedule.publication.checks],
            },
          }),
          ...(schedule.snapshot === undefined
            ? {}
            : { snapshot: schedule.snapshot.map((entry) => ({ ...entry })) }),
          ...(schedule.revisions && {
            revisions: schedule.revisions.map((r) => ({ ...r, ids: [...r.ids] })),
          }),
          ...(spillovers.length ? { spillovers } : {}),
          basis: schedule.basis.map((run) => ({
            from: run.from,
            to: run.to,
            editions: [...run.editionIds],
          })),
        },
      };
    },
  );
};
