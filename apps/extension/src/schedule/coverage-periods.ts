import { z } from 'zod';

/**
 * The requested days a stored schedule does not present, with what the API said about each.
 *
 * The extension presents one contiguous window as the schedule, because the countdown, "no collection
 * scheduled", the cache intersection and the reminder's eligibility check are all built on one window being
 * complete. The days outside it travel with the schedule, so the popup can name them.
 */

export const CoverageStateSchema = z.enum([
  'fresh',
  'stale',
  'unavailable',
  'invalid',
  'not_published',
]);

export type CoverageState = z.infer<typeof CoverageStateSchema>;

export const UncoveredPeriodSchema = z
  .strictObject({ from: z.iso.date(), to: z.iso.date(), state: CoverageStateSchema })
  .refine(({ from, to }) => from <= to, {
    error: 'A period must not start after it ends.',
    path: ['to'],
  });

export type UncoveredPeriod = z.infer<typeof UncoveredPeriodSchema>;

/**
 * The window rule itself is shared with the website (`servedCoverageOf` in `@abfall-radar/schedule-format`);
 * what is the extension's own is the stored shape above, which a restored cache entry is validated against.
 */
