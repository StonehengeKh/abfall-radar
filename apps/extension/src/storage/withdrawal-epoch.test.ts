import { describe, expect, it } from 'vitest';
import {
  advanceWithdrawalEpoch,
  currentWithdrawalEpoch,
  noteWithdrawalStatus,
  withdrawalEpoch,
  withdrawalStatus,
  withdrawnSince,
} from './withdrawal-epoch';
import { resetWorkerMemory } from './worker-memory';

const AREA = { providerId: 'koblenz-servicebetrieb', serviceAreaId: 'koblenz-neuendorf' };
const OTHER = { providerId: 'koblenz-servicebetrieb', serviceAreaId: 'koblenz-lay' };

describe('the withdrawal epoch', () => {
  it('sees a withdrawal made after the run captured the epoch, and none made before', () => {
    advanceWithdrawalEpoch(AREA);

    const since = currentWithdrawalEpoch();

    // Withdrawn before the capture: not "since". The durable status, not the epoch, speaks for that one.
    expect(withdrawnSince(AREA, since)).toBe(false);

    advanceWithdrawalEpoch(AREA);

    expect(withdrawnSince(AREA, since)).toBe(true);
  });

  it('answers per area: withdrawing one area is not a withdrawal of another', () => {
    const since = currentWithdrawalEpoch();

    advanceWithdrawalEpoch(OTHER);

    expect(withdrawnSince(AREA, since)).toBe(false);
    expect(withdrawnSince(OTHER, since)).toBe(true);
    expect(withdrawalEpoch(AREA)).toBe(0);
    expect(withdrawalEpoch(OTHER)).toBe(currentWithdrawalEpoch());
  });

  it('is synchronous: a withdrawal is visible before anything it awaits', () => {
    const since = currentWithdrawalEpoch();

    // No await between the two lines: a guard right before an act cannot be overtaken by a microtask.
    advanceWithdrawalEpoch(AREA);
    expect(withdrawnSince(AREA, since)).toBe(true);
  });
});

describe('the withdrawal status', () => {
  it('distinguishes withdrawn, unknown and present, and starts present', () => {
    expect(withdrawalStatus(AREA)).toBe('present');

    advanceWithdrawalEpoch(AREA);

    expect(withdrawalStatus(AREA)).toBe('withdrawn');

    // An unreadable marker store is neither: it does not grant the permission withdrawal would, nor deny it.
    noteWithdrawalStatus(AREA, 'unknown');

    expect(withdrawalStatus(AREA)).toBe('unknown');

    noteWithdrawalStatus(AREA, 'present');

    expect(withdrawalStatus(AREA)).toBe('present');
    expect(withdrawalStatus(OTHER)).toBe('present');
  });

  it('lifting the status does not rewind the epoch, so a run that started before the withdrawal still stops', () => {
    const since = currentWithdrawalEpoch();

    advanceWithdrawalEpoch(AREA);
    noteWithdrawalStatus(AREA, 'present');

    expect(withdrawnSince(AREA, since)).toBe(true);
  });

  it('is worker memory: a restart forgets it, and storage has to speak for the area again', () => {
    advanceWithdrawalEpoch(AREA);
    resetWorkerMemory();

    expect(withdrawalStatus(AREA)).toBe('present');
    expect(currentWithdrawalEpoch()).toBe(0);
    expect(withdrawalEpoch(AREA)).toBe(0);
  });
});
