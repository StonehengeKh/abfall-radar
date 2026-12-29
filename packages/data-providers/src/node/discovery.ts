import type { CollectionSourceManifest } from '../source';

// A rolling URL may be reviewed for a second edition. A listing match
// attests exactly one identity even when both manifests share a path.
export const catalogueKey = (e: CollectionSourceManifest) =>
  JSON.stringify([e.providerId, e.serviceAreaId, e.editionId, e.calendarUrl]);

/** Only reviewed adapters may provide targets. A discovered link is evidence
 * for comparison, never a new calendar manifest or a caller-selected URL. */
export type ReadDocument = (
  url: string,
  media: 'text/html' | 'application/json',
) => Promise<string>;
export interface DiscoveryResult {
  matched: string[];
  incomplete?: boolean;
  conflicts?: string[];
  issues: string[];
  evidence: string[];
}
export interface DiscoverySource {
  id: string;
  url: string;
  cadence: 'discovery' | 'daily';
  catalogue?: boolean;
  // Successful checks may still require editorial decisions. Failures and
  // parser uncertainty are never advisory.
  advisory?: boolean;
  unconditional?: boolean;
  // The small projection is all the adapter needs from a validated 304.
  parse: (document: string) => string[];
  inspect: (
    projection: readonly string[],
    read: ReadDocument,
    unresolved?: readonly string[],
    previousProjection?: readonly string[],
  ) => Promise<DiscoveryResult>;
}
export class DiscoveryProblem extends Error {}
