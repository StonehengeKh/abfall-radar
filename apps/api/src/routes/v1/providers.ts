import { HouseholdCollectionRulesSchema } from '@abfall-radar/domain';
import type { FastifyPluginAsyncZod } from '@fastify/type-provider-zod';
import {
  ApiProblem,
  ProblemDetailsSchema,
  ProviderNotFoundProblemSchema,
  UpstreamSourceInvalidProblemSchema,
  UpstreamSourceUnavailableProblemSchema,
  ValidationProblemSchema,
} from '../../http/problem-details';
import {
  findHouseholdRules,
  findProviderEntry,
  listCities,
  listProviders,
  listServiceAreas,
} from '../../providers/provider-catalogue';
import { toHouseholdRulesResponse } from './household-rules.legacy';
import { HouseholdRulesResponseSchema } from './household-rules.schemas';
import {
  CityListResponseSchema,
  ProviderIdParamsSchema,
  ProviderListResponseSchema,
  ServiceAreaListResponseSchema,
} from './providers.schemas';

const DEMO_DATA_NOTICE =
  'A provider whose `sourceKind` is `demo` returns generated sample data, which must never be presented as official municipal data.';

export const providerRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/cities',
    {
      schema: {
        operationId: 'listCities',
        summary: 'List the cities this API serves',
        description: [
          'Returns each city together with the official providers behind it, so a client can offer a city before a district and resolve the responsible provider without a separate lookup.',
          'A city appears only when at least one official provider serves it. Demo providers are excluded: generated sample data is not a municipality’s waste service.',
        ].join('\n\n'),
        tags: ['Providers'],
        response: {
          200: CityListResponseSchema,
          500: ProblemDetailsSchema,
        },
      },
    },
    async () => ({ data: await listCities(app.providerCatalogue) }),
  );

  app.get(
    '/providers',
    {
      schema: {
        operationId: 'listProviders',
        summary: 'List schedule providers',
        description: `Returns the providers this API can serve, without provider-specific implementation fields. ${DEMO_DATA_NOTICE}`,
        tags: ['Providers'],
        response: {
          200: ProviderListResponseSchema,
          500: ProblemDetailsSchema,
        },
      },
    },
    async () => ({ data: listProviders(app.providerCatalogue) }),
  );

  app.get(
    '/providers/:providerId/service-areas',
    {
      schema: {
        operationId: 'listProviderServiceAreas',
        summary: 'List the service areas of a provider',
        description: [
          'Returns the normalized service areas of the selected provider.',
          '`collectionEvents` states whether this provider publishes an official collection calendar for the area, discriminated on `availability`. An `available` area carries the zone the source publishes in and the validity window a collection-events request must stay inside, so a client can derive a correct range before asking for one. An `unavailable` area carries nothing else: the area exists and is served, but this provider has no calendar behind it, so requesting its events would fail.',
          DEMO_DATA_NOTICE,
          'Every demo area is therefore `unavailable`, with no invented zone and no invented window.',
        ].join('\n\n'),
        tags: ['Providers'],
        params: ProviderIdParamsSchema,
        response: {
          200: ServiceAreaListResponseSchema,
          400: ValidationProblemSchema,
          404: ProviderNotFoundProblemSchema,
          500: ProblemDetailsSchema,
        },
      },
    },
    async (request) => {
      const entry = findProviderEntry(app.providerCatalogue, request.params.providerId);

      if (entry === undefined) {
        throw ApiProblem.providerNotFound();
      }

      return { data: await listServiceAreas(entry) };
    },
  );

  app.get(
    '/providers/:providerId/household-rules',
    {
      schema: {
        operationId: 'getProviderHouseholdRules',
        summary:
          'Get the municipal rules for the household bins a provider publishes no calendar for',
        description: [
          'Returns the rules a client calculates Bioabfall and Restabfall collections from: which bin an even and an odd ISO calendar week carries, the published table of holiday date replacements, and the period those replacements are complete for.',
          'This endpoint serves **rules, not dates**. The operator publishes no calendar for these two bins and no per-address weekday — the weekday comes from the household and stays on the client, so nothing here identifies an address.',
          'The rules arrive as one **edition per ISO week-year**, because an operator republishes them yearly and may change them when it does. A client selects the edition by the ISO week-year of the date it is calculating, never by the calendar year and never by extrapolating a neighbouring edition: a 53-week year can invert the following year’s parity, so applying the wrong edition produces plausible, confidently wrong dates.',
          "Each edition is a maintained transcription of the operator's own publications, one of which is an image, and each carries its own `verification`. That reports whether the documents behind **that** edition still match the digests recorded when it was transcribed, so a client can withhold the dates of one year while still presenting another's. It is not evidence of a rule being wrong when it says `unverified`: that only means the document could not be retrieved.",
          'A provider that publishes an official calendar for these bins, or for which no rules have been transcribed, answers `404`. That is a statement that this API cannot calculate them, never a reason for a client to invent them.',
          'For compatibility with clients built before editions existed, the response also carries a **deprecated** single-edition projection at the top level. It projects one edition — the one governing the day of the read — over the period that edition alone can justify, and is never a blend of several. A client that understands `editions` ignores it.',
        ].join('\n\n'),
        tags: ['Providers'],
        params: ProviderIdParamsSchema,
        response: {
          200: HouseholdRulesResponseSchema,
          400: ValidationProblemSchema,
          404: ProviderNotFoundProblemSchema,
          500: ProblemDetailsSchema,
          502: UpstreamSourceInvalidProblemSchema,
          503: UpstreamSourceUnavailableProblemSchema,
        },
      },
    },
    async (request) => {
      const entry = findProviderEntry(app.providerCatalogue, request.params.providerId);

      if (entry === undefined) {
        throw ApiProblem.providerNotFound();
      }

      const rules = await findHouseholdRules(entry);

      if (rules === undefined) {
        // No transcription exists for this provider. Saying so is the whole point: the alternative is a
        // client applying another municipality's parity rule to this one's bins.
        throw ApiProblem.providerNotFound();
      }

      /*
       * The provider's whole result, validated here rather than only inside the schemas that parse
       * rules on their way *in*.
       *
       * A provider's result reaches this route without passing through one of those, so nothing
       * downstream had refused an unusable set: two editions claiming one ISO week-year serialized as
       * a perfectly well-formed `200` whose deprecated parity rule was whichever the projection
       * reached first, and array order deciding which bin an installed client puts out is not a
       * successful response. The same gap turned a structurally impossible result — no editions at all
       * — into a `500`, which says the fault is ours when the data is the provider's.
       *
       * So the result is parsed by the domain's own schema, which carries both the structural rules
       * and the semantic ones, and the one answer for both is the problem the contract already
       * documents for a source retrieved and found unusable. Checked **before** an edition is
       * selected, a projection is built or a body is serialized, so no part of the answer can have
       * been derived from contested data, and the body carries no detail from it.
       */
      const usable = HouseholdCollectionRulesSchema.safeParse(rules);

      if (!usable.success) {
        request.log.error(
          {
            providerId: request.params.providerId,
            issues: usable.error.issues.map((issue) => ({
              path: issue.path.join('.'),
              message: issue.message,
            })),
          },
          'household rules from the provider are unusable',
        );

        throw ApiProblem.upstreamSourceInvalid();
      }

      // A durable check can precede midnight. Choose the legacy edition
      // at read time without advancing the stored verification timestamp.
      const clock = entry.sourceKind === 'official_ics' ? entry.projectionClock : undefined;
      return { data: toHouseholdRulesResponse(rules, clock?.now() ?? new Date(rules.checkedAt)) };
    },
  );
};
