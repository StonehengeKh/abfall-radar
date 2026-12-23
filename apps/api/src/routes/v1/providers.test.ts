import { HouseholdRulesSchema } from '@abfall-radar/api-client';
import { demoDistricts } from '@abfall-radar/data-providers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ApiApp, REQUEST_ID_HEADER } from '../../app';
import { PROBLEM_CONTENT_TYPE } from '../../http/error-handler';
import { toServiceArea } from '../../providers/provider-catalogue';
import { buildTestApp } from '../../test/build-test-app';

const SERVICE_AREAS_URL = '/api/v1/providers/demo/service-areas';

const OFFICIAL_SERVICE_AREAS_URL = '/api/v1/providers/koblenz-servicebetrieb/service-areas';

const UNAVAILABLE = { availability: 'unavailable' } as const;

describe('provider catalogue routes', () => {
  let app: ApiApp;

  beforeAll(async () => {
    app = await buildTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  describe('GET /api/v1/providers', () => {
    it('lists the official provider and still lists the demo provider, each explicitly labelled', async () => {
      const response = await app.inject({ method: 'GET', url: '/api/v1/providers' });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        data: [
          { id: 'demo', name: 'Demo provider', sourceKind: 'demo' },
          {
            id: 'koblenz-servicebetrieb',
            name: 'Kommunaler Servicebetrieb',
            sourceKind: 'official_ics',
          },
        ],
      });
    });

    it('returns every verified official service area with official naming', async () => {
      const response = await app.inject({ method: 'GET', url: OFFICIAL_SERVICE_AREAS_URL });

      expect(response.statusCode).toBe(200);

      const { data } = response.json<{ data: Record<string, unknown>[] }>();

      expect(data).toHaveLength(34);
      expect(data).toContainEqual({
        id: 'koblenz-stadtmitte',
        providerId: 'koblenz-servicebetrieb',
        cityId: 'koblenz',
        locality: 'Koblenz',
        name: 'Stadtmitte',
        collectionEvents: {
          availability: 'available',
          timeZone: 'Europe/Berlin',
          validity: { from: '2026-01-01', to: '2027-12-31' },
        },
      });
      expect(data).toContainEqual({
        id: 'koblenz-neuendorf',
        providerId: 'koblenz-servicebetrieb',
        cityId: 'koblenz',
        locality: 'Koblenz',
        name: 'Neuendorf',
        collectionEvents: {
          availability: 'available',
          timeZone: 'Europe/Berlin',
          validity: { from: '2026-01-01', to: '2027-12-31' },
        },
      });
    });

    it('serializes no provider-specific implementation field', async () => {
      const response = await app.inject({ method: 'GET', url: '/api/v1/providers' });
      const { data } = response.json<{ data: Record<string, unknown>[] }>();

      for (const provider of data) {
        expect(Object.keys(provider).toSorted()).toEqual(['id', 'name', 'sourceKind']);
      }
    });
  });

  describe('GET /api/v1/providers/{providerId}/service-areas', () => {
    it('returns the normalized demo service areas', async () => {
      const response = await app.inject({ method: 'GET', url: SERVICE_AREAS_URL });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        data: demoDistricts.map((district) => toServiceArea(district, UNAVAILABLE)),
      });
    });

    it('maps the domain district city onto locality', async () => {
      const response = await app.inject({ method: 'GET', url: SERVICE_AREAS_URL });
      const { data } = response.json<{ data: Record<string, unknown>[] }>();

      expect(data[0]).toEqual({
        id: 'koblenz-stadtmitte',
        providerId: 'demo',
        cityId: 'koblenz',
        locality: 'Koblenz',
        name: 'Stadtmitte',
        collectionEvents: UNAVAILABLE,
      });

      for (const serviceArea of data) {
        expect(Object.keys(serviceArea).toSorted()).toEqual([
          'cityId',
          'collectionEvents',
          'id',
          'locality',
          'name',
          'providerId',
        ]);
      }
    });

    it('reports every demo area as publishing no official calendar, with no invented zone or window', async () => {
      const response = await app.inject({ method: 'GET', url: SERVICE_AREAS_URL });
      const { data } = response.json<{
        data: { collectionEvents: Record<string, unknown> }[];
      }>();

      expect(data).toHaveLength(demoDistricts.length);

      for (const { collectionEvents } of data) {
        // Asserted on the serialized key set, so a zone or window would fail the test rather than being
        // an unnoticed extra member.
        expect(Object.keys(collectionEvents)).toEqual(['availability']);
        expect(collectionEvents.availability).toBe('unavailable');
      }
    });

    it('serializes no undocumented field on the capability of the official area', async () => {
      const response = await app.inject({ method: 'GET', url: OFFICIAL_SERVICE_AREAS_URL });
      const { data } = response.json<{
        data: { collectionEvents: Record<string, unknown> }[];
      }>();
      const capability = data[0]?.collectionEvents ?? {};

      expect(Object.keys(capability).toSorted()).toEqual(['availability', 'timeZone', 'validity']);
      expect(
        Object.keys((capability.validity ?? {}) as Record<string, unknown>).toSorted(),
      ).toEqual(['from', 'to']);
    });

    it.each([
      ['an uppercase character', 'Invalid_ID'],
      ['an underscore', 'demo_provider'],
      ['a leading hyphen', '-demo'],
      ['a trailing hyphen', 'demo-'],
      ['more than 64 characters', 'd'.repeat(65)],
    ])('rejects %s with a documented 400 problem', async (_reason, providerId) => {
      const response = await app.inject({
        method: 'GET',
        url: `/api/v1/providers/${providerId}/service-areas`,
      });

      expect(response.statusCode).toBe(400);
      expect(response.headers['content-type']).toContain(PROBLEM_CONTENT_TYPE);
      expect(response.json()).toMatchObject({
        type: 'urn:abfall-radar:problem:validation-error',
        title: 'Invalid request',
        status: 400,
        code: 'VALIDATION_ERROR',
        instance: `/api/v1/providers/${providerId}/service-areas`,
        requestId: response.headers[REQUEST_ID_HEADER],
      });
    });

    it('reports field-level validation details without exposing internals', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/providers/Invalid_ID/service-areas',
      });

      const { errors } = response.json<{
        errors: { path: string; code: string; message: string }[];
      }>();

      expect(errors).toHaveLength(1);
      expect(errors[0]?.path).toBe('/providerId');
      expect(errors[0]?.code).toEqual(expect.any(String));
      expect(Object.keys(errors[0] ?? {}).toSorted()).toEqual(['code', 'message', 'path']);
    });

    it('returns a documented 404 problem for a well formed but unknown provider', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/providers/unknown/service-areas',
      });

      expect(response.statusCode).toBe(404);
      expect(response.headers['content-type']).toContain(PROBLEM_CONTENT_TYPE);
      expect(response.json()).toEqual({
        type: 'urn:abfall-radar:problem:provider-not-found',
        title: 'Provider not found',
        status: 404,
        detail: 'No schedule provider exists for the supplied identifier.',
        instance: '/api/v1/providers/unknown/service-areas',
        code: 'PROVIDER_NOT_FOUND',
        requestId: response.headers[REQUEST_ID_HEADER],
      });
    });

    it('returns the request identifier header on success and on failure', async () => {
      const success = await app.inject({ method: 'GET', url: SERVICE_AREAS_URL });
      const failure = await app.inject({
        method: 'GET',
        url: '/api/v1/providers/unknown/service-areas',
      });

      expect(success.headers[REQUEST_ID_HEADER]).toEqual(expect.any(String));
      expect(failure.headers[REQUEST_ID_HEADER]).toEqual(expect.any(String));
      expect(failure.json<{ requestId: string }>().requestId).toBe(
        failure.headers[REQUEST_ID_HEADER],
      );
    });
  });
});

/**
 * The household rules as a client actually receives them.
 *
 * The route itself holds no logic — it looks the provider up and hands the rules back — so what is worth
 * asserting here is the boundary: that every edition survives serialization intact, that the response
 * still validates against the contract the client package validates with, and that one edition failing
 * its source check does not remove the other from the payload.
 */
describe('GET /api/v1/providers/:providerId/household-rules', () => {
  const HOUSEHOLD_RULES_URL = '/api/v1/providers/koblenz-servicebetrieb/household-rules';

  /** Every retrieval fails, so the checks report `unverified` without reaching the network. */
  const unreachable = async () => new Response('nope', { status: 503 });

  let offline: ApiApp;

  beforeAll(async () => {
    offline = await buildTestApp({
      providerRuntime: {
        fetch: unreachable,
        clock: { now: () => new Date('2026-12-17T09:00:00.000Z') },
      },
    });
  });

  afterAll(async () => {
    await offline.close();
  });

  it('serves every transcribed edition, keyed by ISO week-year', async () => {
    const response = await offline.inject({ method: 'GET', url: HOUSEHOLD_RULES_URL });

    expect(response.statusCode).toBe(200);

    const { data } = response.json<{ data: { editions: { weekYear: number }[] } }>();

    expect(data.editions.map((edition) => edition.weekYear)).toEqual([2026, 2027]);
  });

  it('validates against the contract the client package validates with', async () => {
    const response = await offline.inject({ method: 'GET', url: HOUSEHOLD_RULES_URL });
    const parsed = HouseholdRulesSchema.safeParse(response.json<{ data: unknown }>().data);

    expect(parsed.error).toBeUndefined();
  });

  it('carries each edition’s own verification and source, not one verdict for all of them', async () => {
    const response = await offline.inject({ method: 'GET', url: HOUSEHOLD_RULES_URL });
    const { data } = response.json<{
      data: {
        checkedAt: string;
        editions: { verification: string; source: { replacementsSourceUrl: string } }[];
      };
    }>();

    // Unreachable everywhere: every edition says so, and none of them claims a change.
    expect(data.editions.map((edition) => edition.verification)).toEqual([
      'unverified',
      'unverified',
    ]);
    // One instant for the run, distinct documents per edition.
    expect(data.checkedAt).toBe('2026-12-17T09:00:00.000Z');
    expect(new Set(data.editions.map((edition) => edition.source.replacementsSourceUrl)).size).toBe(
      2,
    );
  });

  it('answers 404 for a provider that publishes its own calendar for these bins', async () => {
    const response = await offline.inject({
      method: 'GET',
      url: '/api/v1/providers/demo/household-rules',
    });

    expect(response.statusCode).toBe(404);
    expect(response.headers['content-type']).toContain(PROBLEM_CONTENT_TYPE);
  });
});
