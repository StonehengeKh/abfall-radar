import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach } from 'vitest';
import { fakeBrowser } from 'wxt/testing';
import { resetWorkerMemory } from '@/src/storage/worker-memory';

// Every test starts from an empty in-memory extension: no stored settings, no cache entry, no alarm.
// Without this, a migration or cache test would inherit whatever the previous one wrote.
beforeEach(() => {
  fakeBrowser.reset();
  // And the worker memory that outlives storage — unrecorded schedule decisions, unrecovered withdrawals, accepted
  // mornings, withdrawal epochs — which a real worker starts without too. Through the registry, so this file
  // imports no storage module itself.
  resetWorkerMemory();
});

// Registered explicitly because vitest globals are off, so Testing Library cannot install its own
// automatic cleanup. Without it, rendered trees accumulate and a query that should find one control finds
// one per preceding test.
afterEach(() => {
  cleanup();
});
