import { describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing';
import { OFFICIAL_AREA_ID, OFFICIAL_PROVIDER_ID, schedule } from '@/src/test/fixtures';
import { seedSchedule, storedSchedule } from '@/src/test/schedule-store';
import { acceptReminder, wasReminderShown } from './reminder-state';
import { withdrawSchedule } from './schedule-cache';
import { advanceWithdrawalEpoch, withdrawalEpoch } from './withdrawal-epoch';
import { resetWorkerMemory } from './worker-memory';

/**
 * Each module holding worker memory registers its own reset when it loads, and the test setup — standing in for a
 * restarted worker — drops them through the registry alone. A module that forgot to register would keep its memory
 * across that "restart" without any test noticing, so every holder is pinned here.
 */
describe('the worker memory registry', () => {
  const KEY_PARTS = {
    origin: 'http://127.0.0.1:3000',
    providerId: OFFICIAL_PROVIDER_ID,
    serviceAreaId: OFFICIAL_AREA_ID,
  };

  it('drops the withdrawal epochs', () => {
    advanceWithdrawalEpoch(KEY_PARTS);
    expect(withdrawalEpoch(KEY_PARTS)).toBe(1);

    resetWorkerMemory();

    expect(withdrawalEpoch(KEY_PARTS)).toBe(0);
  });

  it('drops the memory of a submitted morning', async () => {
    // Asking about an accepted morning retries its record, which would then survive in storage — so the morning that
    // is asked about is a control, and the one that is reset is never asked about first.
    acceptReminder('control');
    acceptReminder('morning');

    resetWorkerMemory();

    expect(await wasReminderShown('morning')).toBe(false);

    acceptReminder('control');

    expect(await wasReminderShown('control')).toBe(true);
  });

  it('drops the memory of a withdrawal storage refused', async () => {
    const now = new Date('2026-03-01T09:00:00.000Z');

    await seedSchedule({ ...KEY_PARTS, schedule: schedule(), now });

    // Storage refuses the withdrawal's marker and eviction, so the entry stays on disk and only this worker's memory
    // withholds it.
    const refused = vi
      .spyOn(fakeBrowser.storage.local, 'set')
      .mockRejectedValue(new Error('storage unavailable'));

    expect(await withdrawSchedule(KEY_PARTS, now)).toBe(false);
    refused.mockRestore();
    expect(await storedSchedule(KEY_PARTS, now)).toBeUndefined();

    resetWorkerMemory();

    // The restarted worker reads what storage holds, which the refused eviction never reached.
    expect(await storedSchedule(KEY_PARTS, now)).toBeDefined();
  });
});
