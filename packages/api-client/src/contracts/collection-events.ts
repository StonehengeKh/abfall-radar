import { z } from 'zod';
import { ProviderSchema } from './providers';
import { TimeZoneSchema } from './time-zone';
import { WebUrlSchema } from './web-url';

/**
 * Official collection events for one service area, with the provenance of the source they came from.
 *
 * The waste-type and event vocabularies are restated here rather than imported from
 * `@abfall-radar/domain` on purpose: this package owns the wire shape, the domain owns the business
 * model, and neither is expressed in terms of the other. The duplication is made safe by the
 * compile-time compatibility check, which pins each validator to the type OpenAPI generated.
 */

export const WasteTypeTransportSchema = z.enum([
  'residual',
  'bio',
  'paper',
  'yellow_bag',
  'green_waste',
  'christmas_tree',
  'hazardous',
  'small_electronics',
]);

export type WasteTypeTransport = z.infer<typeof WasteTypeTransportSchema>;

export const AllDayTimingSchema = z.object({
  kind: z.literal('all_day'),
});

/**
 * A drop-off window, whose end may not precede its start.
 *
 * Two valid instants do not make a valid window. An inverted one passed transport validation, was cached, and
 * then threw inside `toDomainCollectionEvents` — the domain has always refused it — so the failure surfaced
 * during React rendering or inside the alarm handler rather than at the boundary that accepted it. Refusing it
 * here means an inverted window becomes an `invalid_response` before it can be mapped, rendered, reminded about,
 * or written to the cache.
 *
 * Compared as **parsed instants** rather than as strings. It happens to be equivalent today, because
 * `z.iso.datetime()` accepts only a `Z` designator and rejects offsets, so every accepted value is already UTC —
 * but lexical order still breaks on fractional seconds (`...:00.500Z` sorts before `...:00Z`), and it would break
 * outright if the offset policy ever widened. Epoch comparison is correct under both.
 *
 * Inclusive, exactly as the domain is: a zero-length window is a real thing a source can publish, and the two
 * validators must not disagree about whether it is representable.
 */
export const TimeWindowTimingSchema = z
  .object({
    kind: z.literal('time_window'),
    startsAt: z.iso.datetime(),
    endsAt: z.iso.datetime(),
    /** The zone a drop-off window is rendered in, so an unusable one would throw while formatting it. */
    timeZone: TimeZoneSchema,
  })
  .refine(({ startsAt, endsAt }) => Date.parse(endsAt) >= Date.parse(startsAt), {
    error: 'endsAt must not precede startsAt.',
    path: ['endsAt'],
  });

/**
 * Where a mobile drop-off happens, in its **canonical** spelling.
 *
 * An untrimmed name is rejected rather than trimmed and accepted. Normalizing here would leave two packages
 * disagreeing about what a name is: this validator would say `' Rizzastraße '` is fine and hand on `'Rizzastraße'`,
 * while `@abfall-radar/domain` — which refuses the untrimmed form outright — would be mapping a value the transport
 * had silently altered. One canonical form means a place cannot arrive under two spellings, and the boundary that
 * *produced* the value is the one that has to fix it.
 *
 * Whitespace-only is refused by the same rule: it trims to nothing, and a location whose name is empty is not a
 * place anyone can be told to go to.
 *
 * Duplicated from the domain deliberately. This package is the transport boundary and depends on `zod` alone: it
 * owns the wire shape, the domain owns the business model, and adding that dependency to share one refinement would
 * couple every consumer of the transport to the domain package. `compatibility.test.ts` is what stops the two
 * definitions drifting.
 */
export const CollectionLocationSchema = z.object({
  name: z
    .string()
    .min(1)
    .refine((value) => value === value.trim(), {
      error: 'A location name must not carry leading or trailing whitespace.',
    })
    .refine((value) => value.trim() !== '', {
      error: 'A location name must not be blank.',
    }),
});

const collectionEventBaseShape = {
  /** Opaque. The readable prefix exists for operators, so nothing here parses either part. */
  id: z.string().min(1),
  serviceAreaId: z.string().min(1),
  wasteType: WasteTypeTransportSchema,
  date: z.iso.date(),
  title: z.string().min(1),
  source: z.enum(['demo', 'municipal_ics', 'user_rule']),
};

export const CurbsideCollectionEventSchema = z.object({
  ...collectionEventBaseShape,
  collectionMode: z.literal('curbside'),
  timing: AllDayTimingSchema,
});

export const MobileDropOffCollectionEventSchema = z.object({
  ...collectionEventBaseShape,
  collectionMode: z.literal('mobile_drop_off'),
  timing: TimeWindowTimingSchema,
  location: CollectionLocationSchema,
});

/**
 * A closed variant set, which means a genuinely new `collectionMode` fails validation loudly. That is
 * the intended cost of making an incomplete event unrepresentable: the alternative is a client rendering
 * "bring something somewhere" with no window and no place.
 */
export const CollectionEventSchema = z.discriminatedUnion('collectionMode', [
  CurbsideCollectionEventSchema,
  MobileDropOffCollectionEventSchema,
]);

export type CollectionEventTransport = z.infer<typeof CollectionEventSchema>;

export const ScheduleServiceAreaSchema = z.object({
  id: z.string().min(1),
  locality: z.string().min(1),
  name: z.string().min(1),
});

export const ScheduleSourceSchema = z.object({
  name: z.string().min(1),
  /** Shown as a clickable link, so only an http(s) address without credentials is acceptable. */
  landingPageUrl: WebUrlSchema,
  attribution: z.string().min(1),
  /**
   * The provenance zone, which is what the reminder day and every relative date label are computed in.
   *
   * A reminder is unprompted and tells someone to act, so this value reaching storage unusable is the worst
   * of the three: the throw would surface in the background worker, where nobody sees it.
   */
  timeZone: TimeZoneSchema,
});

export type ScheduleSource = z.infer<typeof ScheduleSourceSchema>;

/**
 * The source's own declaration, never inferred from the events returned. An empty result inside a
 * covered range means "no collection in this period"; a waste type absent from this list means "this
 * source does not publish it". Those are different statements and a surface must not conflate them.
 */
export const CollectionModeSchema = z.enum(['curbside', 'mobile_drop_off']);

export type CollectionMode = z.infer<typeof CollectionModeSchema>;

/** How the source collects one declared waste type: every mode an event of that type may carry, each once. */
export const WasteTypeModesSchema = z.object({
  wasteType: WasteTypeTransportSchema,
  modes: z
    .array(CollectionModeSchema)
    .min(1)
    .refine((modes) => new Set(modes).size === modes.length, {
      error: 'A collection mode must be listed once.',
    }),
});

/**
 * Also how the source collects each declared type, required by this client: the reminder turns an event's mode
 * into an instruction — "put it out tonight" or "bring it there" — and a mode the source does not use for that
 * type is an instruction nobody should follow. A server that does not declare modes fails validation here and
 * the schedule is reported unavailable, which is why the API is deployed before its clients.
 */
export const ScheduleCoverageSchema = z
  .object({
    wasteTypes: z.array(WasteTypeTransportSchema),
    collectionModes: z.array(WasteTypeModesSchema),
  })
  .refine(
    ({ wasteTypes, collectionModes }) =>
      new Set(wasteTypes).size === wasteTypes.length &&
      collectionModes.length === wasteTypes.length &&
      collectionModes.every((entry, index) => entry.wasteType === wasteTypes[index]),
    {
      error: 'Every declared waste type must state its collection modes exactly once, in order.',
      path: ['collectionModes'],
    },
  );

export type ScheduleCoverage = z.infer<typeof ScheduleCoverageSchema>;

/** Whether the declaration lets an event of this type be collected in this mode. */
export const declaresMode = (
  coverage: ScheduleCoverage,
  wasteType: string,
  mode: CollectionMode,
): boolean =>
  coverage.collectionModes.some(
    (entry) => entry.wasteType === wasteType && entry.modes.includes(mode),
  );

export const ScheduleRangeSchema = z.object({
  from: z.iso.date(),
  to: z.iso.date(),
});

export type ScheduleRange = z.infer<typeof ScheduleRangeSchema>;

export const CoverageStateSchema = z.enum([
  'fresh',
  'stale',
  'unavailable',
  'invalid',
  'not_published',
]);

export type CoverageState = z.infer<typeof CoverageStateSchema>;

/** Whether the days of a period were read, so that an absence of events there means "nothing scheduled". */
export const isUsablePeriod = (state: CoverageState): boolean =>
  state === 'fresh' || state === 'stale';

export const CoveragePeriodSchema = z
  .object({ from: z.iso.date(), to: z.iso.date(), state: CoverageStateSchema })
  .refine(({ from, to }) => from <= to, {
    error: 'A period must not start after it ends.',
    path: ['to'],
  });

export type CoveragePeriod = z.infer<typeof CoveragePeriodSchema>;

const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;

const dayAfter = (date: string): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + MILLISECONDS_PER_DAY).toISOString().slice(0, 10);

/**
 * Whether `periods` cover `range` exactly: in order, without a gap, without an overlap, from its first day
 * to its last. A day no period describes would be a day a surface has to guess about.
 */
export const partitionsRange = (
  periods: readonly { readonly from: string; readonly to: string }[],
  range: ScheduleRange,
): boolean => {
  let expected = range.from;

  for (const period of periods) {
    if (period.from !== expected) {
      return false;
    }

    expected = dayAfter(period.to);
  }

  return periods.length > 0 && periods.at(-1)?.to === range.to;
};

/**
 * The metadata of a schedule response, with the relations between its dates enforced.
 *
 * Four valid dates do not make a coherent answer. Each relation below is a way a schema-valid response could
 * contradict itself, and every one of them is load-bearing downstream:
 *
 * - `validFrom` after `validTo` is a declared window that contains no day at all. The requested range is clamped
 *   into that window, so an inverted one makes every derivation meaningless and produces an empty range that
 *   reads as "no collection scheduled".
 * - a `range` whose start follows its end is the same contradiction one level down, and the cache stores it as
 *   the range it was served for.
 * - a `range` reaching outside the declared window is the server claiming to have filtered on a period its own
 *   source says it does not cover. The cache records that range as covered, the display range is derived from
 *   it, and the absence of events in the part beyond the window is then presented as "nothing scheduled" rather
 *   than "no data".
 *
 * The remaining two relations — that the range equals the range *requested*, and that every event falls inside
 * it — need the request to check against, so they live in the client rather than here.
 */
/**
 * One official calendar a response was computed from, and the retrieval its accepted state comes from.
 *
 * This is the ordering evidence. For the same `id`, a later `retrievedAt` is newer and an equal one is the same
 * state; `meta.retrievedAt`, the oldest across calendars, can be equal for two responses that disagree, so it
 * cannot order them. Only meaningful between responses of one server process.
 */
export const EditionEvidenceSchema = z.object({
  id: z.string().min(1),
  retrievedAt: z.iso.datetime(),
});

export type EditionEvidence = z.infer<typeof EditionEvidenceSchema>;

/**
 * A run of days whose answers depend on the same calendars, named by `editions[].id`: every calendar that could
 * publish about those days and every calendar that decided an entry touching them. A later statement in a different
 * calendar can change the basis. The area snapshot orders those changes.
 */
export const BasisRunSchema = z
  .object({
    from: z.iso.date(),
    to: z.iso.date(),
    editions: z.array(z.string().min(1)),
  })
  .refine(({ from, to }) => from <= to, {
    error: 'A basis run must not start after it ends.',
    path: ['to'],
  })
  .refine(({ editions }) => new Set(editions).size === editions.length, {
    error: 'A basis run must name each calendar once.',
    path: ['editions'],
  });

export type BasisRun = z.infer<typeof BasisRunSchema>;

/** Whether some day of `period` falls in a run that names no calendar. */
const meetsEmptyBasis = (basis: readonly BasisRun[], period: CoveragePeriod): boolean =>
  basis.some((run) => run.editions.length === 0 && run.from <= period.to && run.to >= period.from);

export const SourceRevisionSchema = z
  .object({
    key: z.string().regex(/^[0-9a-f]{16}$/),
    sequence: z.number().int().min(0).max(999999999),
    modified: z.iso.datetime().nullable(),
    cancelled: z.boolean(),
    ids: z.array(z.string().min(1)).min(1),
  })
  .refine((r) => new Set(r.ids).size === r.ids.length, {
    error: 'Repeated occurrence in source revision.',
  });

export const CollectionEventMetaSchema = z
  .object({
    provider: ProviderSchema,
    serviceArea: ScheduleServiceAreaSchema,
    source: ScheduleSourceSchema,
    /** The last *successful* retrieval, preserved across a failed refresh, so it never overstates itself. */
    retrievedAt: z.iso.datetime(),
    validFrom: z.iso.date(),
    validTo: z.iso.date(),
    freshness: z.enum(['fresh', 'stale']),
    coverage: ScheduleCoverageSchema,
    range: ScheduleRangeSchema,
    /**
     * Required by this client, although the server added it: a schedule whose days cannot be told apart
     * — read, unreadable, unpublished — is exactly what this member exists to prevent. An older server
     * therefore fails validation here and the schedule is reported unavailable, which is why the API is
     * deployed before its clients.
     */
    periods: z.array(CoveragePeriodSchema).min(1),
    /** Required for the same reason as `periods`: without it two responses cannot be put in order. */
    editions: z.array(EditionEvidenceSchema).min(1),
    publication: z
      .strictObject({
        version: z.number().int().positive(),
        checks: z
          .array(z.strictObject({ id: z.string().min(1), verifiedAt: z.iso.datetime() }))
          .min(1),
      })
      .optional(),
    snapshot: z.array(EditionEvidenceSchema).min(1).optional(),
    revisions: z.array(SourceRevisionSchema).optional(),
    spillovers: z.array(CollectionEventSchema).min(1).optional(),
    /**
     * Optional, unlike the two above: a server from before it existed still orders its responses through `editions`,
     * only more coarsely — every calendar the response names is then taken as the basis of every day, which can
     * leave two answers about one day incomparable, never wrongly ordered. Present, it must partition the range and
     * name only calendars of `editions`.
     */
    basis: z.array(BasisRunSchema).min(1).optional(),
  })
  // ISO dates sort lexicographically, so these are calendar comparisons with no instant and no zone involved.
  .refine(({ validFrom, validTo }) => validFrom <= validTo, {
    error: 'validFrom must not follow validTo.',
    path: ['validTo'],
  })
  .refine(({ range }) => range.from <= range.to, {
    error: 'The served range must not start after it ends.',
    path: ['range'],
  })
  .refine(({ range, validFrom }) => range.from >= validFrom, {
    error: 'The served range must not begin before the declared validity window.',
    path: ['range', 'from'],
  })
  .refine(({ range, validTo }) => range.to <= validTo, {
    error: 'The served range must not end after the declared validity window.',
    path: ['range', 'to'],
  })
  .refine(({ periods, range }) => partitionsRange(periods, range), {
    error: 'The periods must partition the served range, in order, without gaps or overlaps.',
    path: ['periods'],
  })
  // A 200 with no day read at all would be a schedule made of nothing but caveats.
  .refine(({ periods }) => periods.some((period) => isUsablePeriod(period.state)), {
    error: 'A schedule must have at least one period that was read.',
    path: ['periods'],
  })
  /*
   * The two freshness statements have to agree. A day served from a retained retrieval makes the response stale;
   * a response calling itself fresh while one of its own periods says otherwise would let a surface present
   * retained data as current. The converse need not hold: a calendar consulted only for a neighbouring day can
   * be stale without any period of this range being so.
   */
  .refine(
    ({ freshness, periods }) =>
      freshness === 'stale' || periods.every((period) => period.state !== 'stale'),
    { error: 'A fresh schedule must not contain a stale period.', path: ['freshness'] },
  )
  .refine(
    ({ editions }) => new Set(editions.map((edition) => edition.id)).size === editions.length,
    {
      error: 'Each calendar must be named once.',
      path: ['editions'],
    },
  )
  .refine(
    ({ publication, snapshot }) =>
      !publication ||
      (snapshot !== undefined &&
        publication.checks.length === snapshot.length &&
        snapshot.every((e) =>
          publication.checks.some(
            (c) => c.id === e.id && Date.parse(c.verifiedAt) <= Date.parse(e.retrievedAt),
          ),
        )),
    {
      message: 'A durable publication must identify the complete snapshot with applicable checks.',
      path: ['publication'],
    },
  )
  .refine(
    ({ snapshot, editions }) =>
      snapshot === undefined ||
      (new Set(snapshot.map((entry) => entry.id)).size === snapshot.length &&
        editions.every((e) =>
          snapshot.some((entry) => entry.id === e.id && entry.retrievedAt === e.retrievedAt),
        )),
    {
      error:
        'An area snapshot must contain every contributing edition at its stated retrieval, exactly once.',
      path: ['snapshot'],
    },
  )
  .refine(({ basis, range }) => basis === undefined || partitionsRange(basis, range), {
    error: 'The basis must partition the served range, in order, without gaps or overlaps.',
    path: ['basis'],
  })
  .refine(
    ({ basis, editions }) =>
      basis === undefined ||
      basis.every((run) =>
        run.editions.every((id) => editions.some((edition) => edition.id === id)),
      ),
    { error: 'The basis must name only calendars the response names.', path: ['basis'] },
  )
  // A usable day answered from no calendar at all would be a statement nothing can ever supersede.
  .refine(
    ({ basis, periods }) =>
      basis === undefined ||
      periods.every((period) => !isUsablePeriod(period.state) || !meetsEmptyBasis(basis, period)),
    { error: 'A day that was read must have a basis.', path: ['basis'] },
  );

export type CollectionEventMeta = z.infer<typeof CollectionEventMetaSchema>;

/**
 * The response as a whole, with the one relation that spans its two halves enforced.
 *
 * `coverage.wasteTypes` is the source's **own declaration** of what it publishes, and every surface treats it as
 * exactly that: an empty result inside a covered range means "no collection in this period", while a waste type
 * absent from the list means "this source does not publish it". An event whose type is not declared makes those two
 * statements contradict each other — the schedule contains a collection the source says it does not publish — and
 * every reader then has to decide which half to believe. The dashboard would render the event while telling the
 * person that type is not covered; the reminder would notify about a collection of a type it also reports as
 * unavailable.
 *
 * Checked here rather than inside either half, because neither can see the other, and only after both have parsed
 * — an unparsed event has no trustworthy `wasteType` to look up, and an unparsed coverage list is nothing to look
 * it up in. `superRefine` reports at the **offending event's own** `wasteType` path, so a build or a log names the
 * event that is wrong rather than the response that contains it.
 *
 * One offending event rejects the whole response. Coverage is a claim about the entire answer, so a response that
 * contradicts it cannot be partially trusted: dropping the event would silently change what the source said, and
 * keeping it would present data the source disclaimed.
 *
 * The same holds for the collection mode: an event whose `collectionMode` its type does not declare — a curbside
 * hazardous-waste collection from a source that takes hazardous waste only at a drop-off — contradicts the
 * declaration, and the whole response is refused rather than the event silently turned into an instruction.
 *
 * Deliberately **not** inferred the other way round. Declared types with no events stay valid — that is the
 * ordinary case for a quiet period — and coverage may legitimately be a superset of what the range contains.
 */
export const CollectionEventListResponseSchema = z
  .object({
    data: z.array(CollectionEventSchema),
    meta: CollectionEventMetaSchema,
  })
  .superRefine((response, ctx) => {
    const declared = new Set(response.meta.coverage.wasteTypes);

    const { revisions, spillovers, periods, serviceArea, basis } = response.meta;
    // A revision is evidence against replay. Every positive must be backed
    // by an unambiguous leading statement, even on an initial page load.
    if (revisions || spillovers) {
      const confirmed = new Set<string>();
      const disputed = new Set<string>();
      const forms = new Map<string, string[]>();
      for (const revision of revisions ?? []) {
        const ids = revision.ids.toSorted();
        const previous = forms.get(revision.key);
        if (
          previous &&
          (previous.length !== ids.length || previous.some((id, i) => id !== ids[i]))
        ) {
          for (const id of [...previous, ...ids]) disputed.add(id);
        }
        forms.set(revision.key, ids);
        for (const id of ids) (revision.cancelled ? disputed : confirmed).add(id);
      }
      const unsupported = (event: CollectionEventTransport) =>
        !confirmed.has(event.id) || disputed.has(event.id);
      if (
        response.data.some(unsupported) ||
        (spillovers &&
          (new Set(spillovers.map((e) => e.id)).size !== spillovers.length ||
            spillovers.some(
              (e) =>
                unsupported(e) ||
                e.serviceAreaId !== serviceArea.id ||
                e.source !== 'municipal_ics' ||
                !declaresMode(response.meta.coverage, e.wasteType, e.collectionMode) ||
                !periods.some(
                  (p) => p.state === 'unavailable' && p.from <= e.date && e.date <= p.to,
                ) ||
                !basis?.some((b) => b.from <= e.date && e.date <= b.to && b.editions.length > 0),
            )))
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['meta'],
          message: 'Inconsistent source revisions or spillover confirmations.',
        });
      }
    }

    response.data.forEach((event, index) => {
      if (!declared.has(event.wasteType)) {
        ctx.addIssue({
          code: 'custom',
          path: ['data', index, 'wasteType'],
          message: 'The event carries a waste type the source does not declare it publishes.',
        });

        return;
      }

      if (!declaresMode(response.meta.coverage, event.wasteType, event.collectionMode)) {
        ctx.addIssue({
          code: 'custom',
          path: ['data', index, 'collectionMode'],
          message:
            'The event is collected in a way the source does not declare for its waste type.',
        });
      }
    });
  });

export type CollectionEventListResponse = z.infer<typeof CollectionEventListResponseSchema>;
