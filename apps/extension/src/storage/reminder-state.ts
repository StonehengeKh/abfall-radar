import { storage } from 'wxt/utils/storage';
import { z } from 'zod';
import { registerWorkerMemory } from './worker-memory';

/**
 * The mornings the extension already announced, so one area's morning is never announced twice.
 *
 * Owned by the reminder path rather than by the settings module, which keeps `./settings` free of any
 * storage API and makes the "one repository owns the settings item" rule testable.
 *
 * **Per area, not one key (revision 4 of Phase 3).** Revision 3 kept only the last morning shown, for any area. Switching
 * areas overwrote it, so a worker restarted after A, B and A again found only B recorded and announced A's morning a
 * second time (closure review of revision 3, finding G). The mornings now live in one bounded list, and the last one is
 * still written to the legacy key, so a build that only reads that key still finds the morning it would have recorded.
 */

const LAST_REMINDER_KEY = 'local:last-reminder' as const;
const SHOWN_REMINDERS_KEY = 'local:shown-reminders' as const;

/**
 * How many mornings are kept. A morning is only ever compared against runs for the same or the next few days, so the
 * oldest dates are dropped first; the bound holds even if nothing ever reads the list again.
 */
export const MAX_SHOWN_REMINDERS = 64;

const ShownRemindersSchema = z.array(z.string().min(1));

/**
 * Identifies one reminder: the district and the day it is about.
 *
 * Keyed on the **day** rather than on a collection, because one notification names everything due
 * that morning. Keying it on a collection meant that when the set changed between runs — an official
 * schedule that answered the first time and not the second, say — the leading collection changed, its
 * key had never been recorded, and the same morning was announced a second time.
 *
 * A collection that the operator *moves* still re-notifies: it then falls on a different day, which is a
 * different key.
 */
export const toReminderKey = (serviceAreaId: string, date: string): string =>
  `${serviceAreaId}:${date}`;

/** The day a key is about: its last ten characters, `YYYY-MM-DD`. */
const dayOf = (reminderKey: string): string => reminderKey.slice(-10);

/**
 * Mornings this worker has submitted a notification for, and which of them storage has not yet recorded.
 *
 * A morning is accepted synchronously immediately before the notification is created, inside the reminder's decision
 * hold, so a second alarm serialized behind it sees the acceptance however the durable record then fares (closure
 * review of revision 2, finding 7). A morning whose creation the browser refused is forgotten again, so a later alarm
 * still reminds. A morning found recorded in storage is accepted here too, so later runs of this worker need no read.
 * What this cannot carry is a worker that stops before the record is written: delivery across a restart stays at least
 * once, never exactly once.
 */
const accepted = new Set<string>();
const unrecorded = new Set<string>();

/** For tests only: forgets this module's memory, which outlives one test's `fakeBrowser.reset()`. */
export const resetReminderMemory = (): void => {
  accepted.clear();
  unrecorded.clear();
};

registerWorkerMemory(resetReminderMemory);

/**
 * Bounds `accepted` like the stored list: a key whose morning is far older than the newest one can no longer be asked
 * about, so this worker's memory does not grow with every morning of its lifetime.
 */
const pruneAccepted = (): void => {
  if (accepted.size <= MAX_SHOWN_REMINDERS) {
    return;
  }

  const keep = new Set(
    [...accepted]
      .toSorted((left, right) =>
        dayOf(right) < dayOf(left) ? -1 : dayOf(right) > dayOf(left) ? 1 : 0,
      )
      .slice(0, MAX_SHOWN_REMINDERS),
  );

  for (const key of accepted) {
    if (!keep.has(key) && !unrecorded.has(key)) {
      accepted.delete(key);
    }
  }
};

/** Marks a morning as submitted in this worker. Synchronous, so nothing can be interleaved before the submission. */
export const acceptReminder = (reminderKey: string): void => {
  accepted.add(reminderKey);
  unrecorded.add(reminderKey);
  pruneAccepted();
};

/** Undoes an acceptance whose submission the browser refused. */
export const forgetAcceptedReminder = (reminderKey: string): void => {
  accepted.delete(reminderKey);
  unrecorded.delete(reminderKey);
};

/** Both records in one storage read: the list, and the legacy key an earlier build wrote. */
const readShown = async (): Promise<{ readonly shown: string[]; readonly last: string | null }> => {
  const [last, list] = await storage.getItems([LAST_REMINDER_KEY, SHOWN_REMINDERS_KEY]);
  const parsed = ShownRemindersSchema.safeParse(list?.value);

  return {
    shown: parsed.success ? parsed.data : [],
    last: typeof last?.value === 'string' ? last.value : null,
  };
};

/**
 * Whether the morning was already announced: accepted by this worker, or recorded by any earlier one — in the list, or
 * as the single morning an earlier build recorded.
 *
 * A morning this worker accepted but could not record is recorded again here, best-effort, so a store that recovers
 * ends up holding it.
 */
export const wasReminderShown = async (reminderKey: string): Promise<boolean> => {
  if (accepted.has(reminderKey)) {
    if (unrecorded.has(reminderKey)) {
      try {
        await recordReminderShown(reminderKey);
      } catch {
        // Still accepted in memory; the next run tries again.
      }
    }

    return true;
  }

  const { shown, last } = await readShown();

  if (last === reminderKey || shown.includes(reminderKey)) {
    accepted.add(reminderKey);
    pruneAccepted();

    return true;
  }

  return false;
};

/**
 * Records a morning in the list and as the legacy last morning, in one storage write.
 *
 * The list keeps the newest `MAX_SHOWN_REMINDERS` mornings by date. Rejects when storage refuses either read or write;
 * the caller keeps the morning accepted in memory.
 */
export const recordReminderShown = async (reminderKey: string): Promise<void> => {
  const { shown, last } = await readShown();
  const merged = [...new Set([reminderKey, ...shown, ...(last === null ? [] : [last])])]
    .toSorted((left, right) =>
      dayOf(right) < dayOf(left) ? -1 : dayOf(right) > dayOf(left) ? 1 : 0,
    )
    .slice(0, MAX_SHOWN_REMINDERS);

  await storage.setItems([
    { key: SHOWN_REMINDERS_KEY, value: merged },
    { key: LAST_REMINDER_KEY, value: reminderKey },
  ]);
  unrecorded.delete(reminderKey);
};
