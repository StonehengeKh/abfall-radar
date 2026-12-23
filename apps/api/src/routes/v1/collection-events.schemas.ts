import { WasteTypeSchema } from '@abfall-radar/domain';
import { z } from 'zod';
import { PROVIDER_ID_MAX_LENGTH, PROVIDER_ID_PATTERN, ProviderSchema } from './providers.schemas';

/** Strict v1 requests retain the original limit. Partial browsing is bounded by the provider's declared envelope, checked before any retrieval. */
export const MAX_RANGE_DAYS = 366;

const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;

/** Both dates are read as UTC midnight, so no ambient zone can change the span by a day. */
export const inclusiveRangeDays = (from: string, to: string): number =>
  (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / MILLISECONDS_PER_DAY + 1;

const transportIdentifier = (description: string, example: string) =>
  z
    .string()
    .max(PROVIDER_ID_MAX_LENGTH)
    .regex(PROVIDER_ID_PATTERN)
    .meta({ description, examples: [example] });

/**
 * Deliberately not registered with an `id`: `@fastify/swagger` expands parameter schemas into an
 * OpenAPI `parameters` array, which cannot be done through a `$ref`.
 */
export const CollectionEventParamsSchema = z.object({
  providerId: transportIdentifier(
    'Identifier of a provider returned by `GET /api/v1/providers`.',
    'koblenz-servicebetrieb',
  ),
  serviceAreaId: transportIdentifier(
    'Identifier of a service area returned by `GET /api/v1/providers/{providerId}/service-areas`.',
    'koblenz-stadtmitte',
  ),
});

export const CollectionEventQuerySchema = z
  .object({
    from: z.iso.date().meta({
      description: 'First calendar date of the inclusive range.',
      examples: ['2026-03-01'],
    }),
    to: z.iso.date().meta({
      description: 'Last calendar date of the inclusive range.',
      examples: ['2026-03-31'],
    }),
    coverage: z
      .enum(['complete', 'partial'])
      .default('complete')
      .meta({
        description:
          'What a `200` promises about the range. `complete`, the default, answers only when every day of the range is covered by an official calendar that could be read, exactly as before editions existed. `partial` also answers when some days could not be read, are not published, or cannot currently be vouched for, and says which in `meta.periods`; it permits a covering read up to the full declared validity (complete requests remain limited to 366 days), still fails when no day of the range could be read, and — like `complete` — a range reaching outside the declared validity envelope is refused with `422` before any calendar is read.',
        examples: ['partial'],
      }),
  })
  .superRefine((value, ctx) => {
    if (value.from > value.to) {
      ctx.addIssue({
        code: 'custom',
        path: ['to'],
        message: '`to` must not be earlier than `from`.',
      });

      return;
    }

    if (
      value.coverage === 'complete' &&
      inclusiveRangeDays(value.from, value.to) > MAX_RANGE_DAYS
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['to'],
        message: `The inclusive range must not exceed ${MAX_RANGE_DAYS} days.`,
      });
    }
  });

export const AllDayTimingTransportSchema = z.object({ kind: z.literal('all_day') }).meta({
  id: 'AllDayTiming',
  description: 'The collection happens on the calendar date, with no window inside the day.',
  examples: [{ kind: 'all_day' }],
});

export const TimeWindowTimingTransportSchema = z
  .object({
    kind: z.literal('time_window'),
    startsAt: z.iso.datetime(),
    endsAt: z.iso.datetime(),
    timeZone: z.string().min(1),
  })
  .meta({
    id: 'TimeWindowTiming',
    description:
      'A bounded window in a named IANA time zone. The zone travels with the instants because it decides the local time a person is told to show up, and the daylight-saving rules that move it.',
    examples: [
      {
        kind: 'time_window',
        startsAt: '2026-03-21T10:00:00Z',
        endsAt: '2026-03-21T12:00:00Z',
        timeZone: 'Europe/Berlin',
      },
    ],
  });

export const CollectionLocationTransportSchema = z.object({ name: z.string().min(1) }).meta({
  id: 'CollectionLocation',
  description: 'The place to bring something to, as the source names it.',
  examples: [{ name: 'Rizzastraße Ecke Südallee' }],
});

const collectionEventBaseShape = {
  /**
   * Opaque. The readable prefix exists for operator legibility only, and the suffix is a digest of the
   * event's identity, so clients must not parse either part.
   */
  id: z.string().min(1),
  serviceAreaId: z.string().min(1),
  wasteType: WasteTypeSchema,
  date: z.iso.date(),
  title: z.string().min(1),
  source: z.enum(['demo', 'municipal_ics', 'user_rule']),
};

const CURBSIDE_EXAMPLE = {
  id: 'koblenz-servicebetrieb-koblenz-stadtmitte-paper-2026-08-14-9f2c1d7ab3e45608',
  serviceAreaId: 'koblenz-stadtmitte',
  wasteType: 'paper',
  date: '2026-08-14',
  title: 'Altpapier',
  source: 'municipal_ics',
  collectionMode: 'curbside',
  timing: { kind: 'all_day' },
} as const;

const MOBILE_DROP_OFF_EXAMPLE = {
  id: 'koblenz-servicebetrieb-koblenz-stadtmitte-hazardous-2026-03-21-4b81e0c6f2a97d35',
  serviceAreaId: 'koblenz-stadtmitte',
  wasteType: 'hazardous',
  date: '2026-03-21',
  title: 'Schadstoffe / Elektrokleinteile',
  source: 'municipal_ics',
  collectionMode: 'mobile_drop_off',
  timing: {
    kind: 'time_window',
    startsAt: '2026-03-21T10:00:00Z',
    endsAt: '2026-03-21T12:00:00Z',
    timeZone: 'Europe/Berlin',
  },
  location: { name: 'Rizzastraße Ecke Südallee' },
} as const;

export const CurbsideCollectionEventTransportSchema = z
  .object({
    ...collectionEventBaseShape,
    collectionMode: z.literal('curbside'),
    timing: AllDayTimingTransportSchema,
  })
  .meta({
    id: 'CurbsideCollectionEvent',
    description:
      'Put the bin out for the day. Carries an `all_day` timing and never a location: there is nowhere to go.',
    examples: [CURBSIDE_EXAMPLE],
  });

export const MobileDropOffCollectionEventTransportSchema = z
  .object({
    ...collectionEventBaseShape,
    collectionMode: z.literal('mobile_drop_off'),
    timing: TimeWindowTimingTransportSchema,
    location: CollectionLocationTransportSchema,
  })
  .meta({
    id: 'MobileDropOffCollectionEvent',
    description:
      'Bring something to a place inside a window. The window, the zone, and the location are all required, so this branch can never describe a drop-off a person could not act on.',
    examples: [MOBILE_DROP_OFF_EXAMPLE],
  });

/**
 * Exactly two variants, discriminated by `collectionMode`, so a client can switch on that one member and
 * rely on the rest of the shape. No other combination exists in this contract: there is no curbside
 * event with a window, and no mobile drop-off missing its window or its location.
 */
export const CollectionEventTransportSchema = z
  .discriminatedUnion('collectionMode', [
    CurbsideCollectionEventTransportSchema,
    MobileDropOffCollectionEventTransportSchema,
  ])
  .meta({
    id: 'CollectionEvent',
    description:
      'One collection. `collectionMode` selects the variant: `curbside` is an all-day collection at the address, `mobile_drop_off` is a staffed window at a named place.',
  });

export const ScheduleServiceAreaSchema = z
  .object({
    id: z.string().min(1),
    locality: z.string().min(1),
    name: z.string().min(1),
  })
  .meta({
    id: 'ScheduleServiceArea',
    description:
      'The service area these events belong to, using the official naming the source publishes.',
    examples: [{ id: 'koblenz-stadtmitte', locality: 'Koblenz', name: 'Stadtmitte' }],
  });

export const ScheduleSourceSchema = z
  .object({
    name: z.string().min(1),
    landingPageUrl: z.url(),
    attribution: z.string().min(1),
    timeZone: z.string().min(1),
  })
  .meta({
    id: 'ScheduleSource',
    description:
      'Where the data came from. `landingPageUrl` is the operator’s public page; the direct calendar download is deliberately not part of this contract, so retrieval can change without breaking a client.',
    examples: [
      {
        name: 'Kommunaler Servicebetrieb',
        landingPageUrl:
          'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine-digital/',
        attribution: 'Kommunaler Servicebetrieb, Koblenz',
        timeZone: 'Europe/Berlin',
      },
    ],
  });

const KOBLENZ_MODES = [
  { wasteType: 'paper', modes: ['curbside'] },
  { wasteType: 'yellow_bag', modes: ['curbside'] },
  { wasteType: 'green_waste', modes: ['curbside'] },
  { wasteType: 'christmas_tree', modes: ['curbside'] },
  { wasteType: 'hazardous', modes: ['mobile_drop_off'] },
  { wasteType: 'small_electronics', modes: ['mobile_drop_off'] },
] as const;

const EXAMPLE_COVERAGE = {
  wasteTypes: KOBLENZ_MODES.map((entry) => entry.wasteType),
  collectionModes: KOBLENZ_MODES.map((entry) => ({ ...entry, modes: [...entry.modes] })),
};

export const WasteTypeModesSchema = z
  .object({
    wasteType: WasteTypeSchema,
    modes: z.array(z.enum(['curbside', 'mobile_drop_off'])).min(1),
  })
  .meta({
    id: 'WasteTypeModes',
    description:
      'How the source collects one declared waste type. `modes` lists, without repetition, every `collectionMode` an event of that type can carry in this source.',
    examples: [{ wasteType: 'hazardous', modes: ['mobile_drop_off'] }],
  });

export const ScheduleCoverageSchema = z
  .object({
    wasteTypes: z.array(WasteTypeSchema),
    collectionModes: z.array(WasteTypeModesSchema),
  })
  .meta({
    id: 'ScheduleCoverage',
    description:
      'The waste types the source declares it contains, and how it collects each. Declared by the source catalogue, never inferred from the events returned: an empty `data` array with a non-empty coverage list means "no collection in this range", which is a different statement from "this source does not cover this waste type". `collectionModes` names every declared type exactly once, in the order of `wasteTypes`; every event\'s `collectionMode` is one its type declares, so a client can refuse an event that would, for example, tell someone to put a category out at the kerb that the source accepts only at a drop-off.',
    examples: [EXAMPLE_COVERAGE],
  });

export const ScheduleRangeSchema = z.object({ from: z.iso.date(), to: z.iso.date() }).meta({
  id: 'ScheduleRange',
  description: 'The inclusive range that was requested and filtered on.',
  examples: [{ from: '2026-03-01', to: '2026-03-31' }],
});

export const CoverageStateSchema = z
  .enum(['fresh', 'stale', 'unavailable', 'invalid', 'not_published'])
  .meta({
    id: 'CoverageState',
    description:
      'What can be said about the days of one period. `fresh` and `stale`: every official calendar responsible for those days was read — currently, or from a retained retrieval — so a day without events has no collection. `unavailable` (could not be reached) and `invalid` (reached but unusable): a responsible calendar could not be read, so the events shown may be incomplete and a day without events says nothing. A day is also `invalid` when every calendar was read but the day cannot be vouched for: a collection an earlier retrieval confirmed and the latest one omits without cancelling it, or two versions of one entry that contradict each other. Such a collection is withheld rather than shown or silently dropped. `not_published`: no official calendar declares those days.',
  });

export const CoveragePeriodSchema = z
  .object({ from: z.iso.date(), to: z.iso.date(), state: CoverageStateSchema })
  .meta({
    id: 'CoveragePeriod',
    description: 'A contiguous run of days of the requested range that share one coverage state.',
    examples: [{ from: '2026-12-20', to: '2026-12-31', state: 'fresh' }],
  });

export const EditionEvidenceSchema = z
  .object({
    id: z.string().min(1),
    retrievedAt: z.iso.datetime(),
  })
  .meta({
    id: 'EditionEvidence',
    description:
      'One official calendar this response was computed from, and the retrieval its accepted state comes from. For the same `id`, a later `retrievedAt` is newer evidence and an equal one is the same state, so two responses for one area can be put in order calendar by calendar — which the single oldest `meta.retrievedAt` cannot do. The order holds within one server process; a value from another process or after a restart says nothing about order.',
    examples: [{ id: 'calendar-2027', retrievedAt: '2026-12-20T09:00:00.000Z' }],
  });

export const BasisRunSchema = z
  .object({
    from: z.iso.date(),
    to: z.iso.date(),
    editions: z.array(z.string().min(1)),
  })
  .meta({
    id: 'BasisRun',
    description:
      'A contiguous run of days of the requested range whose answers depend on the same official calendars. `editions` names them by `meta.editions[].id`: every calendar that could publish about those days and every calendar that decided an entry touching them — the calendars a request for one of those days alone would consult. The dependency set may change on a move. Use snapshot for area-wide invalidation. An empty list means nothing usable is stated about those days.',
    examples: [{ from: '2027-02-01', to: '2027-05-02', editions: ['calendar-2027'] }],
  });

export const CollectionEventMetaSchema = z
  .object({
    provider: ProviderSchema,
    serviceArea: ScheduleServiceAreaSchema,
    source: ScheduleSourceSchema,
    retrievedAt: z.iso.datetime(),
    validFrom: z.iso.date(),
    validTo: z.iso.date(),
    freshness: z.enum(['fresh', 'stale']),
    coverage: ScheduleCoverageSchema,
    range: ScheduleRangeSchema,
    periods: z.array(CoveragePeriodSchema).min(1),
    editions: z.array(EditionEvidenceSchema).min(1),
    publication: z
      .strictObject({
        version: z.number().int().positive(),
        checks: z
          .array(z.strictObject({ id: z.string().min(1), verifiedAt: z.iso.datetime() }))
          .min(1),
      })
      .optional(),
    snapshot: z.array(EditionEvidenceSchema).min(1).optional().meta({
      description:
        'All accepted edition retrievals for this area in the selected store, including files outside the range. In local mode the set may shrink after restart. In durable mode publication.version identifies an accepted change within the area, and publication.checks bounds offline use by last full verification. A missing edition gives no evidence about it. Retrieval clocks do not order source revisions. Only periods in this response authorize presentation.',
    }),
    revisions: z
      .array(
        z.strictObject({
          key: z.string().regex(/^[0-9a-f]{16}$/),
          sequence: z.number().int().min(0).max(999999999),
          modified: z.iso.datetime().nullable(),
          cancelled: z.boolean(),
          ids: z.array(z.string().min(1)).min(1),
        }),
      )
      .optional()
      .meta({
        description:
          'Leading source statements touching this range. The opaque key is scoped to the provider and area. Order only within a key by sequence, then by modification time when both have one. May veto a replay, never grants coverage.',
      }),
    spillovers: z.array(CollectionEventTransportSchema).min(1).optional().meta({
      description:
        'Independent confirmations from a neighbouring publication on unavailable days. Only for checking corrections against a retained schedule. Never implies that the day has been read in full.',
    }),
    basis: z.array(BasisRunSchema).min(1),
  })
  .meta({
    id: 'CollectionEventMeta',
    description:
      "Provenance for the events in this response. An area can publish one official calendar per period — typically one per year, with the previous one still online — and a response may combine several. `validFrom` and `validTo` are the envelope of every calendar the area publishes. `freshness` is `stale` when any calendar that contributed was served from a previous retrieval because its last refresh failed, and `retrievedAt` is the **oldest** successful retrieval behind the response, so it never claims to be newer than any part of it. `periods` partitions the requested range, in order and without overlap, by what can be said about each day; with `coverage=complete` every period is `fresh` or `stale`. `editions` names the accepted state of each calendar behind the response, while `snapshot` orders area-wide changes including outside the range. `basis` partitions the requested range, in order and without overlap, by the calendars each day's answer depends on; added later than the other members, so a client must accept a response without it and then treat every calendar in `editions` as the basis of every day.",
  });

const FRESH_META = {
  provider: {
    id: 'koblenz-servicebetrieb',
    name: 'Kommunaler Servicebetrieb',
    sourceKind: 'official_ics',
  },
  serviceArea: { id: 'koblenz-stadtmitte', locality: 'Koblenz', name: 'Stadtmitte' },
  source: {
    name: 'Kommunaler Servicebetrieb',
    landingPageUrl:
      'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine-digital/',
    attribution: 'Kommunaler Servicebetrieb, Koblenz',
    timeZone: 'Europe/Berlin',
  },
  retrievedAt: '2026-07-29T08:14:02.000Z',
  validFrom: '2026-01-01',
  validTo: '2026-12-31',
  freshness: 'fresh',
  coverage: EXAMPLE_COVERAGE,
  range: { from: '2026-01-01', to: '2026-12-31' },
  periods: [{ from: '2026-01-01', to: '2026-12-31', state: 'fresh' }],
  editions: [
    { id: 'calendar-2026', retrievedAt: '2026-07-29T08:14:02.000Z' },
    { id: 'calendar-2027', retrievedAt: '2026-07-29T08:14:02.000Z' },
  ],
  basis: [
    { from: '2026-01-01', to: '2026-11-30', editions: ['calendar-2026'] },
    { from: '2026-12-01', to: '2026-12-31', editions: ['calendar-2026', 'calendar-2027'] },
  ],
} as const;

/** Published as the named `fresh` and `stale` response examples. */
export const COLLECTION_EVENTS_EXAMPLES = {
  fresh: {
    summary: 'Fresh official data',
    description:
      'The source was refreshed successfully. The combined hazardous and small-electronics entry appears as two events sharing their date, window, and location while carrying different identifiers.',
    value: {
      data: [CURBSIDE_EXAMPLE, MOBILE_DROP_OFF_EXAMPLE],
      meta: FRESH_META,
    },
  },
  stale: {
    summary: 'Stale official data',
    description:
      'The last refresh failed while a previously retrieved schedule was still valid. The shape is identical; only `freshness` and the preserved `retrievedAt` differ. A structured warning is logged with the request identifier.',
    value: {
      data: [CURBSIDE_EXAMPLE, MOBILE_DROP_OFF_EXAMPLE],
      meta: {
        ...FRESH_META,
        freshness: 'stale',
        retrievedAt: '2026-07-27T05:02:11.000Z',
        periods: [{ from: '2026-01-01', to: '2026-12-31', state: 'stale' }],
        editions: [
          { id: 'calendar-2026', retrievedAt: '2026-07-27T05:02:11.000Z' },
          { id: 'calendar-2027', retrievedAt: '2026-07-29T08:14:02.000Z' },
        ],
      },
    },
  },
  partial: {
    summary: 'Partially available official data',
    description:
      'Requested with `coverage=partial` across a year boundary while the newer calendar could not be reached. December is served from its own calendar; January is reported as unavailable rather than as a month without collections.',
    value: {
      data: [
        {
          ...CURBSIDE_EXAMPLE,
          id: 'koblenz-servicebetrieb-koblenz-stadtmitte-paper-2026-12-21-1a2b3c4d5e6f7081',
          date: '2026-12-21',
        },
      ],
      meta: {
        ...FRESH_META,
        validTo: '2027-12-31',
        range: { from: '2026-12-20', to: '2027-01-31' },
        periods: [
          { from: '2026-12-20', to: '2026-12-31', state: 'fresh' },
          { from: '2027-01-01', to: '2027-01-31', state: 'unavailable' },
        ],
        editions: [{ id: 'calendar-2026', retrievedAt: '2026-07-29T08:14:02.000Z' }],
        basis: [{ from: '2026-12-20', to: '2027-01-31', editions: ['calendar-2026'] }],
      },
    },
  },
} as const;

export const CollectionEventListResponseSchema = z
  .object({
    data: z.array(CollectionEventTransportSchema),
    meta: CollectionEventMetaSchema,
  })
  .meta({
    id: 'CollectionEventListResponse',
    description:
      'The official collection events inside the requested range, with the provenance of the source they came from.',
    examples: [
      COLLECTION_EVENTS_EXAMPLES.fresh.value,
      COLLECTION_EVENTS_EXAMPLES.stale.value,
      COLLECTION_EVENTS_EXAMPLES.partial.value,
    ],
  });
