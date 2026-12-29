/**
 * The worker's in-memory state that outlives any one call: schedule decisions storage has not accepted,
 * mornings submitted but not yet recorded, and withdrawal epochs.
 *
 * A real service worker loses all of it on restart, and storage alone survives. Each module that holds such memory
 * registers how to drop it when it loads, so a restart can be stood in for without knowing — or importing — which of
 * those modules a given caller happened to load. A module that was never loaded holds nothing to drop.
 *
 * Deliberately free of imports: the test setup loads it for every test file, and pulling the storage modules in there
 * would load their whole graph for files that never use it.
 */
const resets = new Set<() => void>();

/** Registers how to drop one module's worker memory. Called once, at that module's top level. */
export const registerWorkerMemory = (reset: () => void): void => {
  resets.add(reset);
};

/** Drops every registered worker memory, as a restarted worker starts without it. */
export const resetWorkerMemory = (): void => {
  for (const reset of resets) {
    reset();
  }
};
