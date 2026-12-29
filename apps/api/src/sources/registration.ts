import {
  getKoblenzHouseholdRules,
  KOBLENZ_CITY_ID,
  KOBLENZ_EDITION_SOURCES,
  KOBLENZ_HOUSEHOLD_EDITIONS,
  KOBLENZ_PROVIDER_ID,
  KOBLENZ_SCHEDULE_PAGE_URL,
  koblenzDiscovery,
  koblenzServiceAreas,
  koblenzSummaryMapping,
} from '@abfall-radar/data-providers/node';

// Review and increase the corresponding serial with any definition change.
// These are release fences, never a sequence number for municipal evidence.
export const registration = {
  provider: KOBLENZ_PROVIDER_ID,
  calendarRevision: 1,
  watches: koblenzDiscovery,
  policy: {
    timeZone: 'Europe/Berlin',
    discoveryDays: 7,
    nearDays: 60,
    windows: [{ start: '12-01', end: '12-31' }],
    refreshMs: 3 * 3600000,
    admissionMs: 90 * 60000,
    householdRefreshMs: 90 * 60000,
    retryCapMs: 90 * 60000,
  },
  areas: koblenzServiceAreas,
  mapping: koblenzSummaryMapping,
  // Schema 001 stored full manifests but no normalization mapping.
  legacyMapping: 'f16a6befb416fddb937934da357de739823fb465f01089935f43c8215dca6a36',
  household: {
    revision: 1,
    page: KOBLENZ_SCHEDULE_PAGE_URL,
    verify: getKoblenzHouseholdRules,
    definition: {
      kind: 'household',
      providerId: KOBLENZ_PROVIDER_ID,
      cityId: KOBLENZ_CITY_ID,
      editions: KOBLENZ_HOUSEHOLD_EDITIONS,
      sources: KOBLENZ_EDITION_SOURCES,
    },
  },
} as const;
