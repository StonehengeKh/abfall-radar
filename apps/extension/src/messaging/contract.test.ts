import { describe, expect, it } from 'vitest';
import { HouseholdRulesSummarySchema } from './contract';

/**
 * The worker boundary's own copy of the ambiguity invariants.
 *
 * A value crossing it has already been validated once at the HTTP boundary. Revalidating is this
 * repository's standing position, and it is load-bearing here: the popup turns this into dates and
 * the alarm turns them into notifications, so an ambiguity that slipped through would not surface as
 * an error anywhere — only as a different bin announced the evening before.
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
  HouseholdRulesSummarySchema.safeParse({
    providerId: 'fixture-provider',
    cityId: 'teststadt',
    editions,
    checkedAt: '2026-12-18T08:00:00.000Z',
  });

describe('the household rules a worker hands the popup', () => {
  it('accepts two consecutive editions, in either order', () => {
    expect(parse(edition(), arriving).success).toBe(true);
    expect(parse(arriving, edition()).success).toBe(true);
  });

  it('refuses two editions claiming one ISO week-year, either way round', () => {
    const rival = edition({
      editionId: 'fixture-2026-b',
      parity: { even: 'residual', odd: 'bio' },
    });

    expect(parse(edition(), rival).success).toBe(false);
    expect(parse(rival, edition()).success).toBe(false);
  });

  it('refuses the same edition identity twice', () => {
    expect(parse(edition(), edition({ weekYear: 2027 })).success).toBe(false);
  });

  it('refuses a replacement outside the range its own table accounts for', () => {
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

  it('accepts the row on the last day its table accounts for', () => {
    expect(
      parse(
        edition({
          replacements: [
            { nominalDate: '2026-12-25', actualDate: '2026-12-24', reason: 'Weihnachten' },
          ],
        }),
      ).success,
    ).toBe(true);
  });

  it('refuses a coverage window that runs backwards', () => {
    expect(parse(edition({ coverage: { from: '2027-01-03', to: '2026-01-01' } })).success).toBe(
      false,
    );
  });

  it('refuses an empty edition list, which would calculate nothing while reporting success', () => {
    expect(parse().success).toBe(false);
  });

  /**
   * Strict on purpose: the deprecated v1 projection must have been stripped by the HTTP client
   * before it reaches here, and an unexpected member is a defect rather than a newer contract.
   */
  it('refuses a summary still carrying the deprecated top-level projection', () => {
    expect(
      HouseholdRulesSummarySchema.safeParse({
        providerId: 'fixture-provider',
        cityId: 'teststadt',
        editions: [edition()],
        checkedAt: '2026-12-18T08:00:00.000Z',
        coverage: { from: '2026-01-01', to: '2026-12-26' },
      }).success,
    ).toBe(false);
  });

  it('refuses a malformed edition rather than dropping it', () => {
    expect(parse(edition({ replacementAuthority: undefined })).success).toBe(false);
    expect(parse(edition({ weekYear: 2026.5 })).success).toBe(false);
    expect(parse(null).success).toBe(false);
  });
});
