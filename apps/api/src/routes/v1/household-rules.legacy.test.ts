import { HouseholdRulesSchema as CurrentClientSchema } from '@abfall-radar/api-client';
import type { HouseholdRuleEdition } from '@abfall-radar/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ApiApp } from '../../app';
import { HouseholdRulesSchema as BaselineClientSchema } from '../../contract/baseline/ar-009-household-rules';
import { buildTestApp } from '../../test/build-test-app';
import { legacyEditionFor, safeWindowOf, toHouseholdRulesResponse } from './household-rules.legacy';

/**
 * Whether an extension installed before editions existed still works against this API.
 *
 * The question cannot be answered by the current validator, which was written for the new shape. It is
 * answered by the validator that actually shipped, kept frozen beside this test: an installed client is
 * software somebody is running, not a schema we control, and deploying a backend does not upgrade it.
 *
 * The second half of the question is whether what it is handed is *true*. A legacy client can hold one
 * parity rule, one table and one coverage window, so it is given one edition rather than a blend —
 * and a window that edition alone supports. Handing it a window stretching to the end of the parity
 * rule would let it calculate the week straddling New Year with no table behind it, which is the
 * defect this phase exists to remove.
 */

const HOUSEHOLD_RULES_URL = '/api/v1/providers/koblenz-servicebetrieb/household-rules';

/** Every retrieval fails, so the checks report `unverified` without reaching the network. */
const unreachable = async () => new Response('nope', { status: 503 });

const appAt = (instant: string) =>
  buildTestApp({
    providerRuntime: { fetch: unreachable, clock: { now: () => new Date(instant) } },
  });

describe('the v1 response an AR-009 client reads', () => {
  let december: ApiApp;

  beforeAll(async () => {
    december = await appAt('2026-12-17T09:00:00.000Z');
  });

  afterAll(async () => {
    await december.close();
  });

  const read = async (app: ApiApp) => {
    const response = await app.inject({ method: 'GET', url: HOUSEHOLD_RULES_URL });

    expect(response.statusCode).toBe(200);

    return response.json<{ data: unknown }>().data;
  };

  it('is accepted by the validator that actually shipped in AR-009', async () => {
    const parsed = BaselineClientSchema.safeParse(await read(december));

    expect(parsed.error).toBeUndefined();
  });

  it('is accepted by the validator this repository ships now', async () => {
    const parsed = CurrentClientSchema.safeParse(await read(december));

    expect(parsed.error).toBeUndefined();
  });

  it('gives a legacy client one edition, never a blend of several', async () => {
    const data = (await read(december)) as {
      readonly parity: unknown;
      readonly revision: string;
      readonly editions: readonly { readonly revision: string; readonly parity: unknown }[];
    };

    expect(data.editions).toHaveLength(2);
    // The one governing the day of the read, exactly — not merged, not averaged.
    expect(data.revision).toBe(data.editions[0]?.revision);
    expect(data.parity).toEqual(data.editions[0]?.parity);
  });

  it('narrows the legacy window to what that edition alone supports', async () => {
    const data = (await read(december)) as {
      readonly coverage: { readonly from: string; readonly to: string };
      readonly editions: readonly { readonly coverage: { readonly to: string } }[];
    };

    /*
     * The 2026 edition's parity rule reaches 2027-01-03, but its own table stops at 2026-12-26. A
     * client holding only this edition has no evidence about the week in between, so it is not given
     * one — it reports limited coverage there, which is what AR-009 did before the 2027 table existed.
     */
    expect(data.coverage).toEqual({ from: '2026-01-01', to: '2026-12-26' });
    expect(data.editions[0]?.coverage.to).toBe('2027-01-03');
  });

  it('moves to the next edition by itself once the first one’s window has passed', async () => {
    const february = await appAt('2027-02-01T09:00:00.000Z');

    try {
      const data = (await read(february)) as {
        readonly coverage: { readonly from: string; readonly to: string };
        readonly parity: { readonly even: string; readonly odd: string };
      };

      // No switch to schedule and nothing to hardcode: the 2026 window simply ended.
      expect(data.coverage).toEqual({ from: '2027-01-04', to: '2027-12-26' });
      expect(data.parity).toEqual({ even: 'residual', odd: 'bio' });
    } finally {
      await february.close();
    }
  });

  it('rejects an AR-009-era response at the current client, rather than reading half of it', () => {
    /*
     * The other direction: an updated client pointed at a backend that has not been deployed yet. It
     * refuses the response and reports the rules unavailable, which keeps the confirmed weekday and
     * retries — rather than calculating from a shape it only partly understands. Deployment order is
     * therefore API first, then clients.
     */
    const baselineEra = {
      providerId: 'koblenz-servicebetrieb',
      cityId: 'koblenz',
      coverage: { from: '2026-01-01', to: '2026-12-26' },
      parity: { even: 'bio', odd: 'residual' },
      replacements: [],
      source: {
        name: 'Kommunaler Servicebetrieb',
        attribution: 'Kommunaler Servicebetrieb, Koblenz',
        landingPageUrl: 'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine/',
        replacementsSourceUrl: 'https://servicebetrieb.koblenz.de/downloads/x.jpg',
        parityRuleSourceUrl:
          'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine/',
        timeZone: 'Europe/Berlin',
      },
      revision: '2026.1',
      checkedAt: '2026-09-23T08:00:00.000Z',
      announcementsReviewedThrough: '2026-09-23',
      checks: { table: 'verified', parityRule: 'verified', tableLink: 'verified' },
      verification: 'verified',
    };

    expect(CurrentClientSchema.safeParse(baselineEra).success).toBe(false);
  });
});

describe('choosing the edition a legacy client is given', () => {
  const SOURCE = {
    name: 'Kommunaler Servicebetrieb',
    attribution: 'Kommunaler Servicebetrieb, Koblenz',
    landingPageUrl: 'https://example.test/',
    replacementsSourceUrl: 'https://example.test/table.jpg',
    parityRuleSourceUrl: 'https://example.test/',
    timeZone: 'Europe/Berlin',
  };

  const outgoing: HouseholdRuleEdition = {
    editionId: 'fixture-2026',
    weekYear: 2026,
    coverage: { from: '2026-01-01', to: '2027-01-03' },
    replacementAuthority: { from: '2026-01-01', to: '2026-12-26' },
    parity: { even: 'bio', odd: 'residual' },
    replacements: [],
    source: SOURCE,
    revision: '2026.2',
    announcementsReviewedThrough: '2026-09-23',
    checks: { table: 'verified', parityRule: 'verified', tableLink: 'verified' },
    verification: 'verified',
  };

  const arriving: HouseholdRuleEdition = {
    ...outgoing,
    editionId: 'fixture-2027',
    weekYear: 2027,
    coverage: { from: '2027-01-04', to: '2027-12-26' },
    replacementAuthority: { from: '2026-12-26', to: '2027-12-26' },
    parity: { even: 'residual', odd: 'bio' },
    revision: '2027.1',
  };

  it('reports the window an edition can justify alone', () => {
    expect(safeWindowOf(outgoing)).toEqual({ from: '2026-01-01', to: '2026-12-26' });
    expect(safeWindowOf(arriving)).toEqual({ from: '2027-01-04', to: '2027-12-26' });
  });

  it('picks the earliest edition whose own window has not ended', () => {
    expect(legacyEditionFor([outgoing, arriving], '2026-12-17')?.editionId).toBe('fixture-2026');
    expect(legacyEditionFor([outgoing, arriving], '2027-06-01')?.editionId).toBe('fixture-2027');
  });

  it('does not depend on the order the editions arrive in', () => {
    expect(legacyEditionFor([arriving, outgoing], '2026-12-17')?.editionId).toBe('fixture-2026');
  });

  it('falls back to the last published edition once every window has ended', () => {
    expect(legacyEditionFor([outgoing, arriving], '2030-01-01')?.editionId).toBe('fixture-2027');
  });

  it('says nothing at all rather than inventing a window nothing supports', () => {
    const impossible = {
      ...outgoing,
      coverage: { from: '2026-01-01', to: '2026-06-30' },
      replacementAuthority: { from: '2026-07-01', to: '2026-12-31' },
    };

    expect(safeWindowOf(impossible)).toBeNull();
    expect(legacyEditionFor([impossible], '2026-03-01')).toBeNull();

    const projected = toHouseholdRulesResponse(
      {
        providerId: 'fixture',
        cityId: 'fixture-city',
        editions: [impossible],
        checkedAt: '2026-03-01T00:00:00.000Z',
      },
      new Date('2026-03-01T00:00:00.000Z'),
    );

    // A legacy client reads this as unusable and keeps its setup, which beats a fabricated window.
    expect(projected.coverage).toBeUndefined();
    expect(projected.verification).toBeUndefined();
    expect(projected.editions).toHaveLength(1);
  });
});
