import type { CoveragePeriod } from '@abfall-radar/schedule-format';
import type { SchedulePayload } from '@/src/messaging/contract';
import {
  type CacheKeyParts,
  type RecordResult,
  readSchedule,
  recordAnswer,
  type ScheduleAnswer,
} from '@/src/storage/schedule-cache';
import { project } from '@/src/storage/schedule-knowledge';

/**
 * Test support for seeding and inspecting the schedule store with whole schedules, as the API would have answered
 * them.
 *
 * Production never turns a presented schedule back into an answer: a presentation is what is known, not what any one
 * retrieval stated, and feeding it back would let it count as evidence it never was (closure review of revision 4,
 * finding 3). A test that wants "the store holds this schedule" states the answer that put it there, and that is all
 * `answerOf` builds: the served window read as declared, every named gap as stated.
 */
export const answerOf = (schedule: SchedulePayload): ScheduleAnswer => {
  const gaps = (schedule.uncovered ?? []).map(
    (period): CoveragePeriod =>
      period.state === 'fresh' || period.state === 'stale'
        ? { ...period, state: 'unavailable' }
        : { ...period },
  );

  return {
    provenance: schedule.provenance,
    evidence: schedule.evidence,
    periods: [
      ...gaps.filter((period) => period.to < schedule.servedRange.from),
      { ...schedule.servedRange, state: schedule.provenance.freshness },
      ...gaps.filter((period) => period.from > schedule.servedRange.to),
    ],
    events: schedule.events,
  };
};

/**
 * Records `schedule` as the answer that produced it — or `answer` itself, for a test that states periods a schedule
 * cannot — exactly as the gateway records a validated response.
 */
export const seedSchedule = (
  input: CacheKeyParts & { readonly now: Date } & (
      | { readonly schedule: SchedulePayload }
      | { readonly answer: ScheduleAnswer }
    ),
): Promise<RecordResult> =>
  recordAnswer({
    origin: input.origin,
    providerId: input.providerId,
    serviceAreaId: input.serviceAreaId,
    answer: 'answer' in input ? input.answer : answerOf(input.schedule),
    now: input.now,
  });

/**
 * What the store would present for the area across every day it knows about, or `undefined` when the area is withdrawn,
 * unreadable, or nothing about it may be presented.
 */
export const storedSchedule = async (
  parts: CacheKeyParts,
  now: Date,
): Promise<
  (SchedulePayload & { readonly storedAt: string; readonly days: readonly string[] }) | undefined
> => {
  const state = await readSchedule(parts, now);

  if (state.kind !== 'present' || state.knowledge === undefined) {
    return undefined;
  }

  const first = state.knowledge.days[0]?.date;
  const last = state.knowledge.days.at(-1)?.date;

  if (first === undefined || last === undefined) {
    return undefined;
  }

  const projection = project(state.knowledge, { from: first, to: last });

  return projection.kind === 'presentable'
    ? { ...projection.schedule, storedAt: projection.storedAt, days: projection.days }
    : undefined;
};
