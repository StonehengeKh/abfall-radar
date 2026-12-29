import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing';
import {
  acceptReminder,
  forgetAcceptedReminder,
  MAX_SHOWN_REMINDERS,
  recordReminderShown,
  toReminderKey,
  wasReminderShown,
} from './reminder-state';
import { resetWorkerMemory } from './worker-memory';

const A = 'koblenz-neuendorf';
const B = 'koblenz-lay';

const stored = async () => fakeBrowser.storage.local.get(['shown-reminders', 'last-reminder']);

/** Each day of December 2026 and onwards, as `YYYY-MM-DD`. */
const day = (offset: number): string =>
  new Date(Date.UTC(2026, 11, 1 + offset)).toISOString().slice(0, 10);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the mornings already announced', () => {
  it('keeps one morning per area across a switch and a restart (finding G)', async () => {
    // Revision 3 kept one key for every area: A, then B, overwrote A's morning, and a restarted worker announced A again.
    await recordReminderShown(toReminderKey(A, '2026-12-21'));
    await recordReminderShown(toReminderKey(B, '2026-12-21'));
    resetWorkerMemory();

    expect(await wasReminderShown(toReminderKey(A, '2026-12-21'))).toBe(true);
    expect(await wasReminderShown(toReminderKey(B, '2026-12-21'))).toBe(true);
    expect(await wasReminderShown(toReminderKey(A, '2026-12-22'))).toBe(false);
  });

  it('still honours the single morning an earlier build recorded, and keeps writing it', async () => {
    await fakeBrowser.storage.local.set({ 'last-reminder': toReminderKey(A, '2026-12-21') });

    expect(await wasReminderShown(toReminderKey(A, '2026-12-21'))).toBe(true);

    await recordReminderShown(toReminderKey(B, '2026-12-22'));

    expect(await stored()).toEqual({
      'shown-reminders': [toReminderKey(B, '2026-12-22'), toReminderKey(A, '2026-12-21')],
      'last-reminder': toReminderKey(B, '2026-12-22'),
    });
  });

  it('keeps the newest mornings by date, at most the bound, whatever order they were recorded in', async () => {
    const keys = Array.from({ length: MAX_SHOWN_REMINDERS + 6 }, (_, index) =>
      toReminderKey(A, day(index)),
    );

    // Newest first, then the oldest last: the bound drops by date, not by arrival.
    for (const key of [...keys].reverse()) {
      await recordReminderShown(key);
    }

    const { 'shown-reminders': list } = await stored();

    expect(list).toHaveLength(MAX_SHOWN_REMINDERS);
    expect(list).toEqual([...keys].reverse().slice(0, MAX_SHOWN_REMINDERS));
    resetWorkerMemory();
    // The oldest morning was recorded last, so the legacy key still names it; the next oldest is gone from both.
    expect(await wasReminderShown(keys[0] ?? '')).toBe(true);
    expect(await wasReminderShown(keys[1] ?? '')).toBe(false);
    expect(await wasReminderShown(keys.at(-1) ?? '')).toBe(true);
  });

  it('ignores a list that does not validate rather than trusting part of it', async () => {
    await fakeBrowser.storage.local.set({ 'shown-reminders': [toReminderKey(A, '2026-12-21'), 7] });

    expect(await wasReminderShown(toReminderKey(A, '2026-12-21'))).toBe(false);
  });

  it('answers from memory for a morning accepted but not recorded, and records it once storage recovers', async () => {
    const key = toReminderKey(A, '2026-12-21');
    const set = vi.spyOn(fakeBrowser.storage.local, 'set').mockRejectedValue(new Error('refused'));

    acceptReminder(key);
    await expect(recordReminderShown(key)).rejects.toThrow();

    expect(await wasReminderShown(key)).toBe(true);

    set.mockRestore();

    // The next ask retries the record, best effort, and this time storage takes it.
    expect(await wasReminderShown(key)).toBe(true);
    expect((await stored())['shown-reminders']).toEqual([key]);
  });

  it('forgets a morning whose notification the browser refused, so a later alarm still reminds', async () => {
    const key = toReminderKey(A, '2026-12-21');

    acceptReminder(key);
    forgetAcceptedReminder(key);

    expect(await wasReminderShown(key)).toBe(false);
  });

  it('cannot carry an unrecorded morning across a restart: delivery stays at least once', async () => {
    const key = toReminderKey(A, '2026-12-21');

    vi.spyOn(fakeBrowser.storage.local, 'set').mockRejectedValue(new Error('refused'));
    acceptReminder(key);
    await expect(recordReminderShown(key)).rejects.toThrow();
    resetWorkerMemory();

    expect(await wasReminderShown(key)).toBe(false);
  });
});
