import { describe, expect, it } from 'vitest';
import { HouseholdRulesSchema } from './household-rules';

/**
 * The HTTP boundary's own copy of the ambiguity invariants.
 *
 * It is a separate copy from the domain's on purpose — a client validates what arrived over the wire
 * without trusting the server that sent it — so it needs its own tests. A copy that drifted would be
 * invisible: both still parse, and only the bin on screen differs.
 */
const edition = (over: Record<string, unknown> = {}) => ({
  editionId: 'fixture-2026',
  weekYear: 2026,
  coverage: { from: '2026-01-01', to: '2027-01-03' },
  replacementAuthority: { from: '2025-12-27', to: '2026-12-26' },
  parity: { even: 'bio', odd: 'residual' },
  replacements: [],
  source: {
    name: 'Fixture operator',
    attribution: 'Fixture operator, Teststadt',
    landingPageUrl: 'https://example.test/',
    replacementsSourceUrl: 'https://example.test/table.jpg',
    parityRuleSourceUrl: 'https://example.test/',
    timeZone: 'Europe/Berlin',
  },
  revision: '2026.1',
  announcementsReviewedThrough: '2026-09-23',
  checks: { table: 'verified', parityRule: 'verified', tableLink: 'verified' },
  verification: 'verified',
  ...over,
});

const arriving = edition({
  editionId: 'fixture-2027',
  weekYear: 2027,
  coverage: { from: '2027-01-04', to: '2027-12-26' },
  replacementAuthority: { from: '2026-12-26', to: '2027-12-26' },
  parity: { even: 'residual', odd: 'bio' },
  revision: '2027.1',
});

const parse = (...editions: readonly unknown[]) =>
  HouseholdRulesSchema.safeParse({
    providerId: 'fixture-provider',
    cityId: 'teststadt',
    editions,
    checkedAt: '2026-12-18T08:00:00.000Z',
  });

describe('household rules read from the API', () => {
  it('accepts two consecutive editions, in either order', () => {
    expect(parse(edition(), arriving).success).toBe(true);
    expect(parse(arriving, edition()).success).toBe(true);
  });

  it('refuses two editions claiming one ISO week-year', () => {
    expect(parse(edition(), edition({ editionId: 'fixture-2026-b' })).success).toBe(false);
  });

  it('refuses them reordered as well', () => {
    expect(parse(edition({ editionId: 'fixture-2026-b' }), edition()).success).toBe(false);
  });

  it('refuses a replacement outside the range its own table answers for', () => {
    expect(
      parse(
        edition({
          replacements: [
            { nominalDate: '2027-01-01', actualDate: '2027-01-02', reason: 'Neujahr' },
          ],
        }),
      ).success,
    ).toBe(false);
  });

  it('refuses a coverage window that runs backwards', () => {
    expect(parse(edition({ coverage: { from: '2027-01-03', to: '2026-01-01' } })).success).toBe(
      false,
    );
  });

  /*
   * Closure review of Phase 3 revision 2, finding 1: a household calculation becomes a curbside instruction, so its
   * rule may name only a bin a household puts out. Changing one value to a drop-off category turned hazardous waste
   * into "put it out tonight".
   */
  it.each([
    'hazardous',
    'small_electronics',
    'paper',
    'yellow_bag',
    'green_waste',
    'christmas_tree',
  ])('refuses a parity rule naming %s, which is not a household bin', (wasteType) => {
    expect(parse(edition({ parity: { even: wasteType, odd: 'residual' } }), arriving).success).toBe(
      false,
    );
    expect(
      parse(edition(), edition({ ...arriving, parity: { even: 'bio', odd: wasteType } })).success,
    ).toBe(false);
  });

  it('keeps both bins on either parity', () => {
    expect(parse(edition({ parity: { even: 'residual', odd: 'bio' } }), arriving).success).toBe(
      true,
    );
  });

  it('refuses a response carrying no editions at all', () => {
    expect(parse().success).toBe(false);
  });

  /**
   * The deprecated AR-009 projection travels at the top level of the same response. A client that
   * reads editions must ignore it rather than carry it onward: the extension's own worker contract is
   * strict, and an extra member there is a defect rather than a newer contract.
   */
  it('strips the deprecated single-edition projection instead of forwarding it', () => {
    const result = HouseholdRulesSchema.safeParse({
      providerId: 'fixture-provider',
      cityId: 'teststadt',
      editions: [edition(), arriving],
      checkedAt: '2026-12-18T08:00:00.000Z',
      coverage: { from: '2026-01-01', to: '2026-12-26' },
      parity: { even: 'bio', odd: 'residual' },
      replacements: [],
      source: edition().source,
      revision: '2026.1',
      announcementsReviewedThrough: '2026-09-23',
      checks: { table: 'verified', parityRule: 'verified', tableLink: 'verified' },
      verification: 'verified',
    });

    expect(result.success).toBe(true);
    expect(result.success && Object.keys(result.data).sort()).toEqual([
      'checkedAt',
      'cityId',
      'editions',
      'providerId',
    ]);
  });

  it('refuses a malformed edition rather than dropping it', () => {
    expect(parse(edition({ weekYear: '2026' })).success).toBe(false);
    expect(parse(edition({ replacementAuthority: null })).success).toBe(false);
    expect(parse('not an edition').success).toBe(false);
  });
});
