import { Pool } from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { headHints, ReadBusy } from './read-budget';
import type { Head, Scope } from './store';

const pool = new Pool();
const key = (n: number): Scope => ({ provider: 'test-provider', scope: `area:${n}` });
const keys = Array.from({ length: 34 }, (_, i) => key(i));
// Stub only the SQL result. The request queue, clock, hints and promises are real.
const head = (scope: string): Head => ({
  generation: 1,
  version: 1,
  completedAt: '2027-01-01T00:00:00Z',
  acceptedAt: '2027-01-01T00:00:00Z',
  declaration: null,
  resources: [],
  fingerprint: 'a'.repeat(64),
  state: { scope },
});

afterEach(() => {
  vi.useRealTimers();
});

describe('schedule read batches', () => {
  it('isolates a failed cold statement, retains successful scopes and coalesces retries', async () => {
    const batches: string[][] = [];
    let broken = true;
    const load = headHints(pool, {
      query: async (_, lookups) => {
        const cold = lookups.filter((x) => !x.previous).map((x) => x.key.scope);
        batches.push(cold);
        if (broken && cold.includes('area:11')) throw Error('interrupted statement');
        return lookups.map(
          ({ previous, key }) =>
            () =>
              previous ?? head(key.scope),
        );
      },
    });
    const requests = () => keys.map((k) => load(pool, k));
    const first = await Promise.allSettled(requests());
    const lost = first.filter((r) => r.status === 'rejected').length;
    expect(first[11]?.status).toBe('rejected');
    expect(lost).toBeLessThanOrEqual(6);
    expect(batches.every((b) => b.length <= 6)).toBe(true);
    batches.length = 0;
    broken = false;
    const [a, b] = await Promise.all([Promise.all(requests()), Promise.all(requests())]);
    expect(a.map((h) => h?.state)).toEqual(keys.map(({ scope }) => ({ scope })));
    expect(b).toEqual(a);
    expect(batches.flat()).toHaveLength(lost);
  });
  it('rechecks authority after a long idle period without transferring immutable publications again', async () => {
    vi.useFakeTimers({ toFake: ['performance'] });
    let cold = 0,
      checks = 0,
      offline = false;
    const load = headHints(pool, {
      query: async (_, lookups) => {
        checks++;
        if (offline) throw Error('offline');
        return lookups.map(({ key, previous }) => () => {
          if (!previous) cold++;
          return previous ?? head(key.scope);
        });
      },
    });
    const original = await load(pool, key(1));
    vi.advanceTimersByTime(86400000);
    expect(await load(pool, key(1))).toBe(original);
    expect(cold).toBe(1);
    offline = true;
    await expect(load(pool, key(1))).rejects.toThrow('offline');
    expect(checks).toBe(3);
  });
  it('discards expired work without letting late arrivals join a stalled statement', async () => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
    let calls = 0;
    const load = headHints(pool, {
      query: async (_, lookups) => {
        if (++calls === 1) await new Promise((resolve) => setTimeout(resolve, 3500));
        return lookups.map(
          ({ key }) =>
            () =>
              head(key.scope),
        );
      },
    });
    const first = Promise.all(keys.map((k) => load(pool, k)));
    await vi.advanceTimersByTimeAsync(1);
    const late = expect(load(pool, key(0))).rejects.toBeInstanceOf(ReadBusy);
    await vi.advanceTimersByTimeAsync(1500);
    await late;
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(2200);
    expect(await first).toHaveLength(keys.length);
    expect(calls).toBe(6);
  });

  it('keeps an absolute read deadline even as individual slices progress', async () => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
    let calls = 0;
    const load = headHints(pool, {
      query: async (_, lookups) => {
        calls++;
        await new Promise((resolve) => setTimeout(resolve, 1300));
        return lookups.map(
          ({ key }) =>
            () =>
              head(key.scope),
        );
      },
    });
    const result = Promise.allSettled(keys.map((k) => load(pool, k)));
    await vi.advanceTimersByTimeAsync(6000);
    const settled = await result;
    expect(settled.filter((x) => x.status === 'fulfilled')).toHaveLength(24);
    expect(
      settled.slice(24).every((x) => x.status === 'rejected' && x.reason instanceof ReadBusy),
    ).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toBe(5);
  });

  it('limits a simultaneous change of all publication fingerprints and never returns the old head', async () => {
    let generation = 1;
    const payloads: number[] = [];
    const load = headHints(pool, {
      query: async (_, lookups) => {
        let transfers = 0;
        const rows = lookups.map(({ key, previous, checkOnly }) => {
          if (previous?.generation === generation) return () => previous;
          if (checkOnly) return null;
          transfers++;
          return () => ({ ...head(key.scope), generation });
        });
        payloads.push(transfers);
        return rows;
      },
    });
    const burst = () => Promise.all(keys.map((k) => load(pool, k)));
    await burst();
    payloads.length = 0;
    generation++;
    const rows = await burst();
    expect(rows.every((x) => x?.generation === 2)).toBe(true);
    expect(payloads).toEqual([6, 6, 6, 6, 6, 4]);
  });

  it('evicts the least recently confirmed scope, skips oversized heads and separates providers', async () => {
    const misses: string[] = [];
    const load = headHints(pool, {
      query: async (_, lookups) =>
        lookups.map(({ key, previous }) => () => {
          if (previous) return previous;
          misses.push(`${key.provider}/${key.scope}`);
          const value = head(key.scope);
          if (key.scope === 'area:99') value.state = 'x'.repeat(512 * 1024);
          return value;
        }),
    });
    await Promise.all(Array.from({ length: 48 }, (_, i) => load(pool, key(i))));
    misses.length = 0;
    await load(pool, key(0));
    await load(pool, { ...key(0), provider: 'other' });
    await load(pool, key(99));
    await load(pool, key(99));
    await load(pool, key(0));
    await load(pool, key(1));
    expect(misses).toEqual([
      'other/area:0',
      'test-provider/area:99',
      'test-provider/area:99',
      'test-provider/area:1',
    ]);
  });
});
