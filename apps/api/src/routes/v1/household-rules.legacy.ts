/**
 * The v1 compatibility projection, as this route serves it.
 *
 * The derivation itself lives in `@abfall-radar/domain`: which single edition a consumer that cannot
 * see editions may be shown, and over what period, is a rule about the published rules rather than
 * about HTTP. Keeping it there is what lets the *consumer* side prove the projection safe against the
 * frozen AR-009 calculator, which is the only proof that matters — a response that validates says
 * nothing about whether the dates an installed client computes from it are ones this backend stands
 * behind.
 *
 * This module is the route's seam onto that rule, and it narrows the domain's structural result to the
 * response schema's own type.
 */
import { type HouseholdCollectionRules, legacyHouseholdProjection } from '@abfall-radar/domain';
import type { HouseholdRules } from './household-rules.schemas';

export { legacyEditionFor, safeWindowOf } from '@abfall-radar/domain';

export const toHouseholdRulesResponse = (
  rules: HouseholdCollectionRules,
  asOf: Date,
): HouseholdRules => legacyHouseholdProjection(rules, asOf) as HouseholdRules;
