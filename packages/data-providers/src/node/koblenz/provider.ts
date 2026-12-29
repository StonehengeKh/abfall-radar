import type { District } from '@abfall-radar/domain';
import {
  type OfficialScheduleProvider,
  type ServiceAreaSource,
  SourceFailureError,
} from '../../source';
import { type Clock, type FetchLike, systemClock, systemFetch } from '../dependencies';
import { createOfficialScheduleReader, type OfficialScheduleReader } from '../official-schedule';
import {
  KOBLENZ_CITY_ID,
  KOBLENZ_CITY_NAME,
  KOBLENZ_PROVIDER_ID,
  KOBLENZ_PROVIDER_NAME,
  koblenzServiceAreas,
  koblenzUnavailableAreas,
} from './manifest';
import { koblenzSummaryMapping } from './summary-mapping';

/**
 * The `koblenz-servicebetrieb` adapter: the generic official-schedule reader composed with Koblenz data.
 *
 * All Koblenz-specific knowledge lives in this folder — the manifest and the summary table. Retrieval,
 * caching, parsing, normalization and the reconciliation of concurrent editions are manifest-driven and
 * carry no municipal name or year, so a second municipality is a new folder rather than a change to the
 * ingestion machinery, and a new year is new manifest data rather than a change to any code.
 */

export interface KoblenzProviderOptions {
  readonly reader?: OfficialScheduleReader;
  readonly fetch?: FetchLike;
  readonly clock?: Clock;
}

const toDistrict = (area: ServiceAreaSource): District => ({
  id: area.serviceAreaId,
  cityId: KOBLENZ_CITY_ID,
  city: area.locality,
  // Official naming wins. The identifier coinciding with a demo district is a consequence of the area
  // genuinely being called Stadtmitte; service areas are namespaced by provider, so the two never
  // collide and the demo entry is left exactly as it is.
  name: area.areaName,
  providerId: area.providerId,
});

/**
 * Every official area this provider serves, in the operator's own alphabetical order.
 *
 * An area the operator lists but publishes no calendar for is present **without** a manifest, which is
 * what makes the API report it as `unavailable`. Omitting it would imply the municipality does not
 * serve it, and giving it a neighbouring area's manifest would present one district's collection days
 * as another's.
 */
const koblenzDistricts: readonly District[] = [
  ...koblenzServiceAreas.map(toDistrict),
  ...koblenzUnavailableAreas.map((area) => ({
    id: `${KOBLENZ_CITY_ID}-${area.slug}`,
    cityId: KOBLENZ_CITY_ID,
    city: KOBLENZ_CITY_NAME,
    name: area.areaName,
    providerId: KOBLENZ_PROVIDER_ID,
  })),
].sort((left, right) => left.name.localeCompare(right.name, 'de'));

export const createKoblenzScheduleProvider = ({
  reader: committed,
  fetch: fetchImpl = systemFetch,
  clock = systemClock,
}: KoblenzProviderOptions = {}): OfficialScheduleProvider => {
  const reader =
    committed ??
    createOfficialScheduleReader({
      fetch: fetchImpl,
      clock,
      mapping: koblenzSummaryMapping,
    });

  const findServiceArea = (serviceAreaId: string): ServiceAreaSource | undefined =>
    koblenzServiceAreas.find((area) => area.serviceAreaId === serviceAreaId);

  return {
    id: KOBLENZ_PROVIDER_ID,
    name: KOBLENZ_PROVIDER_NAME,

    async getDistricts() {
      return [...koblenzDistricts];
    },

    findServiceArea,

    async getCollectionSchedule(serviceAreaId, range) {
      const area = findServiceArea(serviceAreaId);

      if (area === undefined) {
        // Unreachable through the HTTP surface, which resolves the area first. Guarded anyway so a
        // direct caller cannot retrieve an area this provider does not serve.
        throw new SourceFailureError('event-invalid');
      }

      return reader.read(area, range);
    },
  };
};
