import type { FetchLike } from '@abfall-radar/data-providers/node';
import { afterEach, describe, expect, it } from 'vitest';
import type { ApiApp } from '../app';
import { buildTestApp } from '../test/build-test-app';
import { CollectionEventListResponseSchema as Ar009EventsSchema } from './baseline/ar-009/collection-events';
import { ServiceAreaListResponseSchema as Ar009AreasSchema } from './baseline/ar-009/service-areas';

/**
 * What an installed AR-009 extension does with the year boundary, judged by its own frozen validators.
 *
 * Additive is not assumed safe. The AR-009 client clamps a 90-day window into `validity`, asks with no
 * `coverage` parameter, refuses a response whose `meta.range` differs from what it asked for or that holds
 * an event outside it, and parses with the validators frozen beside this file. Each step is reproduced
 * here, so a change that breaks an installed client fails here rather than on somebody's machine.
 */

const PROVIDER = '/api/v1/providers/koblenz-servicebetrieb';

const CRLF = '\r\n';

const allDay = (uid: string, date: string, summary: string): string =>
  [
    'BEGIN:VEVENT',
    `UID:${uid}`,
    'DTSTAMP:20261111T094438Z',
    `DTSTART;VALUE=DATE:${date.replaceAll('-', '')}`,
    'LOCATION:Neuendorf',
    `SUMMARY:${summary}`,
    'END:VEVENT',
  ].join(CRLF);

const calendar = (events: readonly string[]): string =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'X-WR-TIMEZONE:Europe/Berlin',
    ...events,
    'END:VCALENDAR',
    '',
  ].join(CRLF);

const byEdition =
  (answers: { readonly 2026: string | number; readonly 2027: string | number }): FetchLike =>
  async (input) => {
    const answer = String(input).includes('entsorgungstermine-2027-digital')
      ? answers[2027]
      : answers[2026];

    return typeof answer === 'number'
      ? new Response(null, { status: answer })
      : new Response(answer, { headers: { 'content-type': 'text/calendar' } });
  };

const BOTH = byEdition({
  2026: calendar([allDay('d', '2026-12-29', 'Gelber Sack')]),
  2027: calendar([allDay('j', '2027-01-05', 'Altpapier'), allDay('m', '2027-03-02', 'Altpapier')]),
});

/**
 * `deriveTargetRange` as AR-009 shipped it (`apps/extension/src/schedule/schedule-range.ts` at `20a1b89`,
 * unchanged since): 90 days from the source-local today, clamped into the declared validity.
 */
const ar009Range = (today: string, validity: { from: string; to: string }) => {
  const end = new Date(Date.parse(`${today}T00:00:00Z`) + 90 * 86_400_000)
    .toISOString()
    .slice(0, 10);

  return {
    from: today > validity.from ? today : validity.from,
    to: end < validity.to ? end : validity.to,
  };
};

/** `answersRequest` from `packages/api-client/src/client.ts` at `20a1b89`. */
const ar009Accepts = (
  response: ReturnType<typeof Ar009EventsSchema.parse>,
  range: { from: string; to: string },
): boolean =>
  response.meta.provider.id === 'koblenz-servicebetrieb' &&
  response.meta.serviceArea.id === 'koblenz-neuendorf' &&
  response.meta.range.from === range.from &&
  response.meta.range.to === range.to &&
  response.meta.provider.sourceKind === 'official_ics' &&
  response.data.every(
    (event) =>
      event.source === 'municipal_ics' &&
      event.serviceAreaId === 'koblenz-neuendorf' &&
      event.date >= range.from &&
      event.date <= range.to,
  );

describe('an installed AR-009 client across the year boundary', () => {
  let app: ApiApp;

  afterEach(async () => {
    await app?.close();
  });

  const areaValidity = async () => {
    const response = await app.inject({ method: 'GET', url: `${PROVIDER}/service-areas` });
    const parsed = Ar009AreasSchema.parse(response.json());
    const area = parsed.data.find((candidate) => candidate.id === 'koblenz-neuendorf');

    if (area?.collectionEvents.availability !== 'available') {
      throw new Error('Neuendorf must be available to the AR-009 client.');
    }

    return area.collectionEvents.validity;
  };

  it('parses the service-area list and derives a window that reaches January', async () => {
    app = await buildTestApp({ providerRuntime: { fetch: BOTH } });

    const validity = await areaValidity();

    expect(validity).toEqual({ from: '2026-01-01', to: '2027-12-31' });
    expect(ar009Range('2026-12-20', validity)).toEqual({ from: '2026-12-20', to: '2027-03-20' });
  });

  it('accepts the combined December and January response it asks for', async () => {
    app = await buildTestApp({ providerRuntime: { fetch: BOTH } });

    const range = ar009Range('2026-12-20', await areaValidity());
    const response = await app.inject({
      method: 'GET',
      url: `${PROVIDER}/service-areas/koblenz-neuendorf/collection-events?from=${range.from}&to=${range.to}`,
    });

    expect(response.statusCode).toBe(200);

    const parsed = Ar009EventsSchema.parse(response.json());

    expect(ar009Accepts(parsed, range)).toBe(true);
    expect(parsed.data.map((event) => event.date)).toEqual([
      '2026-12-29',
      '2027-01-05',
      '2027-03-02',
    ]);
    // The additive member is stripped by the frozen validator, never misread.
    expect(parsed.meta).not.toHaveProperty('periods');
  });

  it('still accepts the response on 31 December and on 1 January', async () => {
    app = await buildTestApp({ providerRuntime: { fetch: BOTH } });

    for (const today of ['2026-12-31', '2027-01-01']) {
      const range = ar009Range(today, await areaValidity());
      const response = await app.inject({
        method: 'GET',
        url: `${PROVIDER}/service-areas/koblenz-neuendorf/collection-events?from=${range.from}&to=${range.to}`,
      });

      expect(ar009Accepts(Ar009EventsSchema.parse(response.json()), range)).toBe(true);
    }
  });

  it('is never given a 200 that silently lacks January when the new year cannot be read', async () => {
    app = await buildTestApp({
      providerRuntime: {
        fetch: byEdition({ 2026: calendar([allDay('d', '2026-12-29', 'Gelber Sack')]), 2027: 503 }),
      },
    });

    const range = ar009Range('2026-12-20', await areaValidity());
    const response = await app.inject({
      method: 'GET',
      url: `${PROVIDER}/service-areas/koblenz-neuendorf/collection-events?from=${range.from}&to=${range.to}`,
    });

    // The documented unavailable problem the AR-009 client already handles by keeping its cached schedule.
    expect(response.statusCode).toBe(503);
  });
});
