import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing';
import { OFFICIAL_AREA_ID, OFFICIAL_PROVIDER_ID, schedule } from '@/src/test/fixtures';
import { answerOf } from '@/src/test/schedule-store';
import { toCacheKey } from './cache-key';
import { join, type Knowledge, observe } from './schedule-knowledge';
import {
  emptyGuard,
  FOLDED_WRITER,
  type Guard,
  guardKeyOf,
  MAX_GUARD_COMPONENTS,
  readGuard,
  UNREADABLE_GUARD,
  withComponent,
  writeGuard,
} from './schedule-tombstone';

/**
 * The guard item's own format (revision 6): what it accepts from storage, how it is written and removed, and how its
 * components stay bounded. What a guard *means* — a withdrawal identity that voids every record without its barrier, and
 * components that are joined into the record — is decided by the schedule store and tested there
 * (`schedule-cache.test.ts`), across failures (`closure-v5.test.ts`) and end to end (`reconciliation.test.ts`).
 *
 * Replaces the revision 5 suite for the whole-map marker record (`readMarkers`, `writeMarkers`, `isWithdrawal`); the
 * mapping of each of its cases is recorded in the revision 6 report.
 */

const ORIGIN = 'http://127.0.0.1:3000';
const PARTS = { origin: ORIGIN, providerId: OFFICIAL_PROVIDER_ID, serviceAreaId: OFFICIAL_AREA_ID };
const ITEM = `schedule-tombstones:${toCacheKey(PARTS)}`;
const NOW = new Date('2026-03-01T09:00:00.000Z');

const KNOWLEDGE: Knowledge = observe(answerOf(schedule()), NOW);

const everything = (): boolean => true;

const written = (guard: Partial<Guard> = {}): Guard => ({ ...emptyGuard(PARTS), ...guard });

const raw = (value: unknown) => fakeBrowser.storage.local.set({ [ITEM]: value });

const fold = (components: readonly Knowledge[]): Knowledge | undefined =>
  components.reduce<Knowledge | undefined>((known, next) => join(known, next), undefined);

afterEach(() => {
  vi.restoreAllMocks();
  fakeBrowser.reset();
});

describe('readGuard', () => {
  it('reads nothing when nothing was recorded', async () => {
    expect(await readGuard(PARTS, everything)).toBeUndefined();
  });

  it('reads back a withdrawal and a component as written', async () => {
    const guard = written({
      withdrawal: { id: 'withdrawal-1' },
      components: [{ writer: 'worker-a', knowledge: KNOWLEDGE }],
    });

    await writeGuard(PARTS, guard);

    expect(await readGuard(PARTS, everything)).toEqual(guard);
  });

  it('is one item per area, so another area or another origin reads nothing', async () => {
    await writeGuard(PARTS, written({ withdrawal: { id: 'withdrawal-1' } }));

    expect(Object.keys(await fakeBrowser.storage.local.get(null))).toEqual([ITEM]);
    expect(guardKeyOf(PARTS)).toBe(`local:${ITEM}`);
    expect(
      await readGuard({ ...PARTS, serviceAreaId: 'koblenz-oberwerth' }, everything),
    ).toBeUndefined();
    expect(
      await readGuard({ ...PARTS, origin: 'https://api.example.test' }, everything),
    ).toBeUndefined();
  });

  /**
   * A guard is only ever written to protect. One that is present and cannot be trusted is therefore read as the
   * strongest thing a guard can say — a withdrawal — never as nothing (closure review of revision 5, findings 1–3).
   */
  it.each([
    [
      'contradicts the identity it is filed under',
      { ...written(), serviceAreaId: 'somewhere-else' },
    ],
    ['names a member the schema does not', { ...written(), reason: 'unpersisted' }],
    ['is of an unknown version', { ...written(), version: 2 }],
    ['is not an object at all', 'corrupt'],
    [
      'holds more components than its bound',
      written({
        components: Array.from({ length: MAX_GUARD_COMPONENTS + 1 }, (_unused, index) => ({
          writer: `worker-${index}`,
          knowledge: KNOWLEDGE,
        })),
      }),
    ],
    [
      'holds a component that is not knowledge',
      { ...written(), components: [{ writer: 'a', knowledge: {} }] },
    ],
  ])('reads a guard that %s as a withdrawal', async (_case, value) => {
    await raw(value);

    expect(await readGuard(PARTS, everything)).toEqual(
      written({ withdrawal: { id: UNREADABLE_GUARD } }),
    );
  });

  it('reads a guard whose component the store refuses as a withdrawal, and one it accepts as written', async () => {
    const guard = written({ components: [{ writer: 'worker-a', knowledge: KNOWLEDGE }] });

    await writeGuard(PARTS, guard);

    expect(await readGuard(PARTS, () => false)).toEqual(
      written({ withdrawal: { id: UNREADABLE_GUARD } }),
    );
    expect(await readGuard(PARTS, everything)).toEqual(guard);
  });

  it('rejects when storage refuses the read, so "unknown" is never read as "nothing recorded"', async () => {
    vi.spyOn(fakeBrowser.storage.local, 'get').mockRejectedValue(new Error('read refused'));

    await expect(readGuard(PARTS, everything)).rejects.toThrow();
  });
});

describe('writeGuard', () => {
  it('removes the item when the guard says nothing, rather than keeping an empty one', async () => {
    await writeGuard(PARTS, written({ withdrawal: { id: 'withdrawal-1' } }));
    await writeGuard(PARTS, written());

    expect(await fakeBrowser.storage.local.get(null)).toEqual({});

    await writeGuard(PARTS, written({ withdrawal: { id: 'withdrawal-1' } }));
    await writeGuard(PARTS, undefined);

    expect(await fakeBrowser.storage.local.get(null)).toEqual({});
  });

  it('rejects when storage refuses the write or the removal', async () => {
    vi.spyOn(fakeBrowser.storage.local, 'set').mockRejectedValue(new Error('write refused'));
    vi.spyOn(fakeBrowser.storage.local, 'remove').mockRejectedValue(new Error('write refused'));

    await expect(writeGuard(PARTS, written({ withdrawal: { id: 'w' } }))).rejects.toThrow();
    await expect(writeGuard(PARTS, written())).rejects.toThrow();
  });
});

describe('withComponent', () => {
  it('replaces the writer’s own component and keeps every other writer’s', () => {
    const later = observe(answerOf(schedule({ retrievedAt: '2026-03-01T08:30:00.000Z' })), NOW);
    const guard = withComponent(
      withComponent(written(), 'worker-a', KNOWLEDGE, fold),
      'worker-b',
      KNOWLEDGE,
      fold,
    );

    expect(withComponent(guard, 'worker-a', later, fold).components).toEqual([
      { writer: 'worker-b', knowledge: KNOWLEDGE },
      { writer: 'worker-a', knowledge: later },
    ]);
  });

  it('keeps a withdrawal it is given', () => {
    expect(
      withComponent(written({ withdrawal: { id: 'withdrawal-1' } }), 'worker-a', KNOWLEDGE, fold)
        .withdrawal,
    ).toEqual({ id: 'withdrawal-1' });
  });

  it(`never grows past ${MAX_GUARD_COMPONENTS} components: one more folds them all into one nobody owns`, () => {
    let guard = written();

    for (let index = 0; index < MAX_GUARD_COMPONENTS; index += 1) {
      guard = withComponent(guard, `worker-${index}`, KNOWLEDGE, fold);
    }

    expect(guard.components).toHaveLength(MAX_GUARD_COMPONENTS);

    const folded = withComponent(guard, 'worker-last', KNOWLEDGE, (components) => {
      expect(components).toHaveLength(MAX_GUARD_COMPONENTS + 1);

      return fold(components);
    });

    expect(folded.components).toEqual([{ writer: FOLDED_WRITER, knowledge: fold([KNOWLEDGE]) }]);
  });
});
