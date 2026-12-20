import { HouseholdRulesSchema as CurrentClientSchema } from '@abfall-radar/api-client';
import type { HouseholdCollectionRules, HouseholdRuleEdition } from '@abfall-radar/domain';
import { HouseholdCollectionRulesSchema, legacyHouseholdProjection } from '@abfall-radar/domain';
import { describe, expect, it } from 'vitest';
import type { ApiApp } from '../../app';
import { HouseholdRulesSchema as FrozenClientSchema } from '../../contract/baseline/ar-009-household-rules';
import { buildTestApp } from '../../test/build-test-app';

/**
 * The response boundary, which is where a provider's result becomes somebody's bin day.
 *
 * The edition invariants were enforced in every schema that *parses* rules — the domain's, the HTTP
 * client's, the worker's — and in none that *serializes* them. A provider result reaches this route
 * without passing through any of those, so an ambiguous set serialized as a well-formed `200` whose
 * deprecated parity rule was whichever edition the projection happened to reach first. Reversing the
 * array reversed the bin, and the installed client that reads only the projection could not see the
 * contradiction at all.
 */
const source = {
  name: 'Kommunaler Servicebetrieb',
  attribution: 'Kommunaler Servicebetrieb, Koblenz',
  landingPageUrl: 'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine/',
  replacementsSourceUrl: 'https://servicebetrieb.koblenz.de/downloads/f-2026.jpg',
  parityRuleSourceUrl: 'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine/',
  timeZone: 'Europe/Berlin',
} as const;

const outgoing: HouseholdRuleEdition = {
  editionId: 'koblenz-2026',
  weekYear: 2026,
  coverage: { from: '2026-01-01', to: '2027-01-03' },
  replacementAuthority: { from: '2025-12-27', to: '2026-12-26' },
  parity: { even: 'bio', odd: 'residual' },
  replacements: [{ nominalDate: '2026-12-21', actualDate: '2026-12-19', reason: 'Weihnachten I' }],
  source,
  revision: '2026.2',
  announcementsReviewedThrough: '2026-09-23',
  checks: { table: 'verified', parityRule: 'verified', tableLink: 'verified' },
  verification: 'verified',
};

const arriving: HouseholdRuleEdition = {
  ...outgoing,
  editionId: 'koblenz-2027',
  weekYear: 2027,
  coverage: { from: '2027-01-04', to: '2027-12-26' },
  replacementAuthority: { from: '2026-12-26', to: '2027-12-26' },
  parity: { even: 'residual', odd: 'bio' },
  replacements: [{ nominalDate: '2027-01-01', actualDate: '2027-01-02', reason: 'Neujahr' }],
  revision: '2027.1',
};

/** A second edition claiming 2026, with the opposite rule: nothing says which of the two is current. */
const rival: HouseholdRuleEdition = {
  ...outgoing,
  editionId: 'koblenz-2026-rival',
  parity: { even: 'residual', odd: 'bio' },
  revision: '2026.2-rival',
};

/** A plausible future edition, to show the refusal is about contradiction and not about novelty. */
const future: HouseholdRuleEdition = {
  ...outgoing,
  editionId: 'koblenz-2028',
  weekYear: 2028,
  coverage: { from: '2028-01-03', to: '2028-12-31' },
  replacementAuthority: { from: '2027-12-27', to: '2028-12-31' },
  parity: { even: 'bio', odd: 'residual' },
  replacements: [],
  revision: '2028.1',
};

const serving = async (...editions: readonly HouseholdRuleEdition[]): Promise<ApiApp> => {
  const app = await buildTestApp();
  const rules: HouseholdCollectionRules = {
    providerId: 'koblenz-servicebetrieb',
    cityId: 'koblenz',
    editions: [...editions],
    checkedAt: '2026-12-18T08:00:00.000Z',
  };

  /*
   * Only the official entry's rules callback is replaced. Everything else — the route, the schemas,
   * the serializer, the error boundary — is the real application, because a probe that bypassed them
   * would be testing the probe.
   */
  Object.defineProperty(app, 'providerCatalogue', {
    configurable: true,
    value: app.providerCatalogue.map((entry) =>
      entry.sourceKind === 'official_ics' ? { ...entry, householdRules: async () => rules } : entry,
    ),
  });

  return app;
};

const read = async (...editions: readonly HouseholdRuleEdition[]) => {
  const app = await serving(...editions);

  try {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/providers/koblenz-servicebetrieb/household-rules',
    });

    return { statusCode: response.statusCode, body: response.json() };
  } finally {
    await app.close();
  }
};

describe('a provider result the contract cannot represent', () => {
  it.each([
    [
      'one table giving a nominal date two different replacements',
      [
        {
          ...outgoing,
          replacements: [
            { nominalDate: '2026-12-26', actualDate: '2026-12-25', reason: 'A' },
            { nominalDate: '2026-12-26', actualDate: '2026-12-24', reason: 'B' },
          ],
        },
      ],
    ],
    [
      'the same two rows in the reverse order',
      [
        {
          ...outgoing,
          replacements: [
            { nominalDate: '2026-12-26', actualDate: '2026-12-24', reason: 'B' },
            { nominalDate: '2026-12-26', actualDate: '2026-12-25', reason: 'A' },
          ],
        },
      ],
    ],
    [
      'one table giving a nominal date two different reasons for one landing',
      [
        {
          ...outgoing,
          replacements: [
            { nominalDate: '2026-12-26', actualDate: '2026-12-25', reason: 'Weihnachten' },
            { nominalDate: '2026-12-26', actualDate: '2026-12-25', reason: 'Neujahr' },
          ],
        },
      ],
    ],
    ['no editions at all', []],
    ['two editions claiming one ISO week-year', [outgoing, rival, arriving]],
    ['the same two in the reverse order', [arriving, rival, outgoing]],
    ['the rival first', [rival, outgoing, arriving]],
    ['one edition sent twice', [outgoing, outgoing, arriving]],
    [
      'a replacement outside the range its own table answers for',
      [
        {
          ...outgoing,
          replacements: [
            { nominalDate: '2027-01-01', actualDate: '2027-01-02', reason: 'Neujahr' },
          ],
        },
      ],
    ],
    [
      'two editions sharing one identity across different years',
      [
        { ...outgoing, verification: 'unverified' as const },
        { ...arriving, editionId: 'koblenz-2026' },
      ],
    ],
  ])('is refused as an unusable source: %s', async (_label, editions) => {
    const { statusCode, body } = await read(...editions);

    expect(statusCode).toBe(502);
    expect(body.code).toBe('UPSTREAM_SOURCE_INVALID');
  });

  it('refuses contradictory editions identically whatever order they arrive in', async () => {
    const one = await read(outgoing, rival, arriving);
    const other = await read(arriving, rival, outgoing);

    expect(one.statusCode).toBe(other.statusCode);
    expect(one.body.code).toBe(other.body.code);
  });

  it('leaks nothing about the provider in the refusal', async () => {
    const { body } = await read(outgoing, rival);

    expect(JSON.stringify(body)).not.toContain('koblenz-2026-rival');
    expect(JSON.stringify(body)).not.toContain('servicebetrieb.koblenz.de');
  });

  it('refuses before deciding anything, so no projection is serialized', async () => {
    const { body } = await read(outgoing, rival, arriving);

    expect(body.parity).toBeUndefined();
    expect(body.editions).toBeUndefined();
    expect(body.data).toBeUndefined();
  });

  /**
   * A table that contradicts itself, which is different in kind from two tables that disagree.
   *
   * Two editions disagreeing about a day is a contradiction between documents, and ADR 0008 answers it
   * by withholding that day — the disagreement is disclosed. One table disagreeing with itself leaves
   * nothing to withhold against and no basis for choosing: this calculation takes the first matching
   * row and the installed AR-009 client takes the last, so one response put two different dates on two
   * screens and reversing the array swapped them.
   */
  it('refuses a self-contradicting table identically in either row order', async () => {
    const rows = [
      { nominalDate: '2026-12-26', actualDate: '2026-12-25', reason: 'A' },
      { nominalDate: '2026-12-26', actualDate: '2026-12-24', reason: 'B' },
    ];
    const one = await read({ ...outgoing, replacements: rows });
    const other = await read({ ...outgoing, replacements: [...rows].reverse() });

    expect(one.statusCode).toBe(502);
    expect(other.body).toEqual(one.body);
  });

  it('refuses it at both independent transport boundaries too', () => {
    const contradicting = {
      ...outgoing,
      replacements: [
        { nominalDate: '2026-12-26', actualDate: '2026-12-25', reason: 'A' },
        { nominalDate: '2026-12-26', actualDate: '2026-12-24', reason: 'B' },
      ],
    };
    const body = {
      providerId: 'koblenz-servicebetrieb',
      cityId: 'koblenz',
      editions: [contradicting],
      checkedAt: '2026-12-18T08:00:00.000Z',
    };

    // The HTTP client and the worker contract keep their own copies, by design: neither depends on
    // the domain. All three have to agree about what is unusable.
    expect(CurrentClientSchema.safeParse(body).success).toBe(false);
    expect(HouseholdCollectionRulesSchema.safeParse(body).success).toBe(false);
  });

  it('answers an empty edition array as unusable provider data, not as our own fault', async () => {
    const { statusCode, body } = await read();

    expect(statusCode).toBe(502);
    expect(body.code).toBe('UPSTREAM_SOURCE_INVALID');
  });

  it('is the same judgement the domain schema makes', () => {
    const parsed = HouseholdCollectionRulesSchema.safeParse({
      providerId: 'koblenz-servicebetrieb',
      cityId: 'koblenz',
      editions: [outgoing, rival, arriving],
      checkedAt: '2026-12-18T08:00:00.000Z',
    });

    expect(parsed.success).toBe(false);
  });
});

describe('a provider result the contract can represent', () => {
  it('serves the two published editions, whose tables legitimately overlap on one day', async () => {
    const { statusCode, body } = await read(outgoing, arriving);

    expect(statusCode).toBe(200);
    expect(body.data.editions.map((e: { editionId: string }) => e.editionId)).toEqual([
      'koblenz-2026',
      'koblenz-2027',
    ]);
  });

  it('serves a table that restates one row identically, which is not a conflict', async () => {
    const restated = {
      ...outgoing,
      replacements: [
        { nominalDate: '2026-12-21', actualDate: '2026-12-19', reason: 'Weihnachten I' },
        { nominalDate: '2026-12-21', actualDate: '2026-12-19', reason: 'Weihnachten I' },
      ],
    };
    const { statusCode, body } = await read(restated, arriving);

    expect(statusCode).toBe(200);
    expect(body.data.editions[0].replacements).toHaveLength(2);
  });

  it('serves a future edition beside them', async () => {
    const { statusCode, body } = await read(outgoing, arriving, future);

    expect(statusCode).toBe(200);
    expect(body.data.editions).toHaveLength(3);
  });

  it('serves a non-contiguous record, because a gap is a real answer', async () => {
    const { statusCode, body } = await read(outgoing, future);

    expect(statusCode).toBe(200);
    expect(body.data.editions).toHaveLength(2);
  });

  it('answers two permutations of one valid record identically', async () => {
    const one = await read(outgoing, arriving, future);
    const other = await read(future, outgoing, arriving);

    expect(one.statusCode).toBe(200);
    expect(other.body).toEqual(one.body);
  });

  /**
   * The link between this route and the compatibility proof that lives in the extension workspace.
   *
   * The frozen AR-009 validator, calculator and alarm can only be driven where `schedule-format` is a
   * dependency, which this app deliberately is not. Those tests therefore build the response with
   * `legacyHouseholdProjection`; this assertion is what makes that the *real* response rather than a
   * stand-in — the body this route serves is that function's output, byte for byte.
   */
  it('serves exactly what the domain projection produces, which is what the frozen tests consume', async () => {
    const editions = [outgoing, arriving];
    const rules = {
      providerId: 'koblenz-servicebetrieb' as const,
      cityId: 'koblenz' as const,
      editions,
      checkedAt: '2026-12-18T08:00:00.000Z' as const,
    };
    const { body } = await read(...editions);

    expect(body.data).toEqual(legacyHouseholdProjection(rules, new Date(rules.checkedAt)));
  });

  it('carries a published row whose landing falls past the projected window', async () => {
    const crossing = {
      ...outgoing,
      replacements: [
        { nominalDate: '2026-12-26', actualDate: '2026-12-27', reason: 'Weihnachten II' },
      ],
    };
    const { statusCode, body } = await read(crossing);

    expect(statusCode).toBe(200);
    expect(body.data.coverage).toEqual({ from: '2026-01-01', to: '2026-12-26' });
    /*
     * Dropping it would not withhold the 26th from an AR-009 client — it would tell it the operator
     * collects normally that day, which is the opposite of what the table says.
     */
    expect(body.data.replacements).toContainEqual({
      nominalDate: '2026-12-26',
      actualDate: '2026-12-27',
      reason: 'Weihnachten II',
    });
  });

  it('omits the projection when the editions disagree about the operator’s time zone', async () => {
    const elsewhere = { ...arriving, source: { ...source, timeZone: 'UTC' } };
    const { statusCode, body } = await read(outgoing, elsewhere);

    expect(statusCode).toBe(200);
    expect(body.data.editions).toHaveLength(2);
    // Nothing an AR-009 client could act on, which is what it already does with an unreadable answer.
    expect(body.data.coverage).toBeUndefined();
    expect(body.data.parity).toBeUndefined();
    expect(FrozenClientSchema.safeParse(body.data).success).toBe(false);
  });

  it('is read by both the frozen AR-009 client and the current one', async () => {
    const { body } = await read(outgoing, arriving);

    expect(FrozenClientSchema.safeParse(body.data).success).toBe(true);
    expect(CurrentClientSchema.safeParse(body.data).success).toBe(true);
  });
});
