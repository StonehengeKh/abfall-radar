import { registerWorkerMemory } from './worker-memory';

/**
 * What this worker knows about areas being withdrawn: a synchronous fence for acting on a decision after it was taken,
 * and the area's last known withdrawal status.
 *
 * **The epoch.** Every withdrawal (`invalidateCachedSchedule`) advances one worker-wide counter synchronously, before
 * its first await, and stamps the area it withdrew with the new value. A reminder captures the counter **before it reads
 * the settings** and, immediately before creating the notification, asks whether its area was withdrawn after that
 * capture — with nothing awaited between the question and the act. Revision 3 captured a per-area epoch inside the
 * final hold, after the household rules had been fetched, so a withdrawal by the popup while the run waited for them
 * went unseen and a calculated bin was announced for an area that had just been withdrawn (closure review of revision
 * 3, finding C). Captured before the settings read, nothing the run decides precedes it; stamped per area, a withdrawal
 * of some other area does not cost this one its reminder.
 *
 * **The status.** `withdrawn` from the moment a withdrawal begins in this worker, or once a restore has read a durable
 * withdrawal recorded by an earlier one; `unknown` once a restore could not read the marker store; absent (`present`)
 * otherwise, including after a later answer for the area was stored durably and the withdrawal lifted. The reminder
 * gives no instruction — calculated or official — for an area whose status is not `present`. The gateway is the only
 * writer; the reminder learns it through the restore it already performs, so it needs no request of its own.
 *
 * Keyed by provider and area, not by API origin: one worker talks to one configured origin, and a withdrawal under any
 * key can only withhold, never deliver. In memory, so it cannot fail; a restarted worker starts empty and relies on the
 * durable marker, which every restore consults.
 */

export type WithdrawalStatus = 'present' | 'withdrawn' | 'unknown';

interface AreaParts {
  readonly providerId: string;
  readonly serviceAreaId: string;
}

let epoch = 0;
const withdrawnAt = new Map<string, number>();
const statuses = new Map<string, Exclude<WithdrawalStatus, 'present'>>();

const keyOf = (parts: AreaParts): string => `${parts.providerId}|${parts.serviceAreaId}`;

/** The worker-wide counter, captured by a run before it reads anything it decides from. */
export const currentWithdrawalEpoch = (): number => epoch;

/** Whether this area was withdrawn after `since` was captured. Synchronous, so it can guard an act directly. */
export const withdrawnSince = (parts: AreaParts, since: number): boolean =>
  (withdrawnAt.get(keyOf(parts)) ?? 0) > since;

/**
 * The epoch the area was last withdrawn at, `0` if never in this worker. Kept for the existing callers that compare two
 * readings; it changes exactly when `withdrawnSince` would start answering `true`.
 */
export const withdrawalEpoch = (parts: AreaParts): number => withdrawnAt.get(keyOf(parts)) ?? 0;

/** Called by the gateway synchronously, before anything a withdrawal awaits. */
export const advanceWithdrawalEpoch = (parts: AreaParts): void => {
  epoch += 1;
  withdrawnAt.set(keyOf(parts), epoch);
  statuses.set(keyOf(parts), 'withdrawn');
};

/** What this worker last learned about the area's withdrawal. */
export const withdrawalStatus = (parts: AreaParts): WithdrawalStatus =>
  statuses.get(keyOf(parts)) ?? 'present';

/** Recorded by the gateway whenever it reads the marker store for the area, or lifts a withdrawal. */
export const noteWithdrawalStatus = (parts: AreaParts, status: WithdrawalStatus): void => {
  if (status === 'present') {
    statuses.delete(keyOf(parts));
  } else {
    statuses.set(keyOf(parts), status);
  }
};

/** For tests only: forgets this module's memory, which outlives one test's `fakeBrowser.reset()`. */
export const resetWithdrawalEpochs = (): void => {
  epoch = 0;
  withdrawnAt.clear();
  statuses.clear();
};

registerWorkerMemory(resetWithdrawalEpochs);
