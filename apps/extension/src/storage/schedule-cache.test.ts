import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing';
import { z } from 'zod';
import {
  curbsideEvent,
  mobileDropOffEvent,
  OFFICIAL_AREA_ID,
  OFFICIAL_PROVIDER_ID,
  schedule,
} from '@/src/test/fixtures';
import { answerOf, seedSchedule, storedSchedule } from '@/src/test/schedule-store';
import {
  CACHE_RETENTION_DAYS,
  readSchedule,
  recordAnswer,
  recordKeyOf,
  ScheduleRecordSchema,
  toCacheKey,
  withdrawSchedule,
} from './schedule-cache';
import { verdictOf } from './schedule-knowledge';
import { resetWorkerMemory } from './worker-memory';

const ORIGIN = 'http://127.0.0.1:3000';

const OTHER_ORIGIN = 'https://api.example.test';

const KEY_PARTS = {
  origin: ORIGIN,
  providerId: OFFICIAL_PROVIDER_ID,
  serviceAreaId: OFFICIAL_AREA_ID,
};

const NOW = new Date('2026-03-01T09:00:00.000Z');

const OTHER_AREA_FOR_IDENTITY = 'koblenz-oberwerth';

const daysLater = (days: number): Date => new Date(NOW.getTime() + days * 24 * 60 * 60 * 1000);

const RECORD_ITEM = 'schedule-cache:';
const GUARD_ITEM = 'schedule-tombstones:';

/** Every item under `prefix`, keyed by the area key after it: one item per area since revision 6. */
const itemsUnder = async (prefix: string): Promise<Record<string, unknown>> =>
  Object.fromEntries(
    Object.entries(await fakeBrowser.storage.local.get(null)).flatMap(([key, value]) =>
      key.startsWith(prefix) ? [[key.slice(prefix.length), value] as const] : [],
    ),
  );

const readRaw = (): Promise<Record<string, unknown>> => itemsUnder(RECORD_ITEM);

const readMarkersRaw = (): Promise<Record<string, unknown>> => itemsUnder(GUARD_ITEM);

/** What an entry seeded by its schedule says: an area's identity, a payload, and the client's observation stamp. */
const SeededEntrySchema = z.object({
  origin: z.string(),
  providerId: z.string(),
  serviceAreaId: z.string(),
  storedAt: z.string(),
  schedule: z.looseObject({
    servedRange: z.object({ from: z.string(), to: z.string() }),
    events: z.array(z.looseObject({ date: z.string() })),
    provenance: z.unknown(),
    evidence: z.array(z.looseObject({ id: z.string() })),
  }),
});

const nextDay = (date: string): string =>
  new Date(Date.parse(`${date}T00:00:00.000Z`) + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

/**
 * The revision 6 record a client would hold had it observed `entry.schedule` at `entry.storedAt`: one witness, and a
 * fresh claim over every calendar for each served day and each event's day — **unvalidated**, exactly as written, so a
 * test can put on disk what no current build would write and see the read refuse it.
 */
const recordOf = (value: unknown): unknown => {
  const parsed = SeededEntrySchema.safeParse(value);

  if (!parsed.success) {
    return value;
  }

  const { schedule: payload, storedAt, ...identity } = parsed.data;
  const dates = new Set(payload.events.map((event) => event.date));

  for (let date = payload.servedRange.from; date <= payload.servedRange.to; date = nextDay(date)) {
    dates.add(date);
  }

  return {
    version: 4,
    ...identity,
    knowledge: {
      witnesses: [
        { evidence: payload.evidence, provenance: payload.provenance, observedAt: storedAt },
      ],
      days: [...dates].toSorted().map((date) => ({
        date,
        claims: [
          {
            witness: 0,
            basis: payload.evidence.map((edition) => edition.id),
            state: 'fresh',
            events: payload.events.filter((event) => event.date === date),
          },
        ],
      })),
    },
  };
};

/**
 * Writes records straight to disk, one item per area key, bypassing the store. An entry given as a schedule
 * (`{ ...identity, schedule, storedAt }`) is written as the record that observation would leave (`recordOf`); anything
 * else is written as it is.
 */
const seed = async (entries: Record<string, unknown>): Promise<void> => {
  await fakeBrowser.storage.local.set(
    Object.fromEntries(
      Object.entries(entries).map(([key, value]) => [`${RECORD_ITEM}${key}`, recordOf(value)]),
    ),
  );
};

/** Writes the whole-map items released builds kept, which revision 6 never reads. */
const seedLegacy = async (items: {
  readonly cache?: unknown;
  readonly tombstones?: unknown;
}): Promise<void> => {
  await fakeBrowser.storage.local.set({
    ...(items.cache === undefined ? {} : { 'schedule-cache': items.cache }),
    ...(items.tombstones === undefined ? {} : { 'schedule-tombstones': items.tombstones }),
  });
};

/** Puts two unusable records on disk, so the next read has something to evict. */
const seedForeignAndExpired = async (): Promise<void> => {
  await seed({
    [toCacheKey({ ...KEY_PARTS, origin: OTHER_ORIGIN })]: {
      origin: OTHER_ORIGIN,
      providerId: OFFICIAL_PROVIDER_ID,
      serviceAreaId: OFFICIAL_AREA_ID,
      schedule: schedule(),
      storedAt: NOW.toISOString(),
    },
    'broken-key': { origin: ORIGIN, nonsense: true },
  });
};

/** How many witnesses on disk still carry a declaration, and how many events any claim still states. */
const statementsOnDisk = (records: Record<string, unknown>) => {
  const parsed = z
    .record(
      z.string(),
      z.looseObject({
        knowledge: z.looseObject({
          witnesses: z.array(z.looseObject({ provenance: z.unknown().optional() })),
          days: z.array(
            z.looseObject({ claims: z.array(z.looseObject({ events: z.array(z.unknown()) })) }),
          ),
        }),
      }),
    )
    .parse(records);
  const knowledge = Object.values(parsed).map((record) => record.knowledge);

  return {
    provenance: knowledge
      .flatMap((known) => known.witnesses)
      .filter((witness) => witness.provenance !== undefined).length,
    events: knowledge.flatMap((known) =>
      known.days.flatMap((day) => day.claims.flatMap((claim) => claim.events)),
    ).length,
  };
};

/** Whether a storage key belongs to the store `name` (its per-area items). */
const isOf = (key: string, name: string): boolean => key === name || key.startsWith(`${name}:`);

/** Refuses every write naming `key` until the returned function is called. One spy, so refusals compose by key. */
const refusing = (() => {
  const refused = new Set<string>();

  return (key: string) => {
    if (!vi.isMockFunction(fakeBrowser.storage.local.set)) {
      refused.clear();

      const original = fakeBrowser.storage.local.set.bind(fakeBrowser.storage.local);

      const remove = fakeBrowser.storage.local.remove.bind(fakeBrowser.storage.local);

      vi.spyOn(fakeBrowser.storage.local, 'set').mockImplementation(async (items) => {
        if (Object.keys(items).some((name) => [...refused].some((key) => isOf(name, key)))) {
          throw new Error('write refused');
        }

        return original(items);
      });
      // A guard that says nothing any more is removed rather than written: refused the same way.
      vi.spyOn(fakeBrowser.storage.local, 'remove').mockImplementation(async (keys) => {
        const named = Array.isArray(keys) ? keys : [keys];

        if (named.some((name) => [...refused].some((key) => isOf(name, key)))) {
          throw new Error('write refused');
        }

        return remove(keys);
      });
    }

    refused.add(key);

    return () => {
      refused.delete(key);
    };
  };
})();

/** Refuses every read naming `key` until the returned function is called. */
const refuseReads = (key: string) => {
  const original = fakeBrowser.storage.local.get.bind(fakeBrowser.storage.local);
  let active = true;

  vi.spyOn(fakeBrowser.storage.local, 'get').mockImplementation(async (keys) => {
    if (active && JSON.stringify(keys ?? null).includes(key)) {
      throw new Error('read refused');
    }

    return original(keys);
  });

  return () => {
    active = false;
  };
};

/** What the store says about one day of the area: the verdict kind, and what a presentable day holds. */
const dayOf = async (date: string, now: Date = NOW, parts = KEY_PARTS) => {
  const state = await readSchedule(parts, now);

  if (state.kind !== 'present') {
    return state.kind;
  }

  const verdict = verdictOf(state.knowledge, date);

  return verdict.kind === 'presentable'
    ? verdict.statement.events.map((event) => event.wasteType)
    : verdict.kind;
};

/** The schedule fixture's paper on the 10th, cancelled by a later reading of the same calendar. */
const PAPER = schedule();
const CANCELLED = schedule({
  retrievedAt: '2026-03-01T08:30:00.000Z',
  events: [mobileDropOffEvent('2026-03-21')],
});

afterEach(() => {
  vi.restoreAllMocks();
  fakeBrowser.reset();
});

describe('recordAnswer', () => {
  it('stores a validated answer with this client’s own observation time', async () => {
    expect((await seedSchedule({ ...KEY_PARTS, schedule: schedule(), now: NOW })).kind).toBe(
      'recorded',
    );

    const entry = await storedSchedule(KEY_PARTS, NOW);

    expect(entry?.storedAt).toBe(NOW.toISOString());
    // Distinct from the server's retrieval time, which is preserved untouched.
    expect(entry?.provenance.retrievedAt).toBe('2026-03-01T08:14:02.000Z');
  });

  it('lets a newer retrieval supersede an older one entirely', async () => {
    await seedSchedule({ ...KEY_PARTS, schedule: schedule(), now: NOW });

    const newer = schedule({ retrievedAt: '2026-03-02T08:00:00.000Z' });
    const result = await seedSchedule({ ...KEY_PARTS, schedule: newer, now: daysLater(1) });

    expect(result.kind === 'recorded' && result.knowledge?.witnesses).toHaveLength(1);
    expect((await storedSchedule(KEY_PARTS, daysLater(1)))?.provenance.retrievedAt).toBe(
      '2026-03-02T08:00:00.000Z',
    );
  });

  it('does not let an upstream-stale answer displace a newer recorded one', async () => {
    const newer = schedule({ retrievedAt: '2026-03-02T08:00:00.000Z' });

    await seedSchedule({ ...KEY_PARTS, schedule: newer, now: NOW });

    const older = schedule({ retrievedAt: '2026-02-28T08:00:00.000Z', freshness: 'stale' });

    await seedSchedule({ ...KEY_PARTS, schedule: older, now: daysLater(1) });

    const entry = await storedSchedule(KEY_PARTS, daysLater(1));

    expect(entry?.provenance.retrievedAt).toBe('2026-03-02T08:00:00.000Z');
    expect(entry?.provenance.freshness).toBe('fresh');
  });

  // Changed expectation in revision 5: two answers from the same retrievals are one witness, and the same collections
  // read once fresh and once stale are presented as stale — never fresher than their parts. Earlier revisions let the
  // later of the two overwrite the earlier and presented it as fresh.
  it('reads equal retrievals that agree as one witness, presented no fresher than either', async () => {
    await seedSchedule({ ...KEY_PARTS, schedule: schedule({ freshness: 'stale' }), now: NOW });

    const result = await seedSchedule({ ...KEY_PARTS, schedule: schedule(), now: daysLater(1) });

    expect(result.kind === 'recorded' && result.knowledge?.witnesses).toHaveLength(1);
    expect((await storedSchedule(KEY_PARTS, daysLater(1)))?.provenance.freshness).toBe('stale');
  });

  it('records the days two equally evidenced answers disagree on, and presents neither side of them', async () => {
    await seedSchedule({ ...KEY_PARTS, schedule: schedule({ events: [] }), now: NOW });
    await seedSchedule({ ...KEY_PARTS, schedule: schedule(), now: daysLater(1) });

    expect(await dayOf('2026-03-10', daysLater(1))).toBe('disputed');
    expect(await dayOf('2026-03-21', daysLater(1))).toBe('disputed');

    const presented = await storedSchedule(KEY_PARTS, daysLater(1));

    expect(presented?.servedRange).toEqual({ from: '2026-03-01', to: '2026-03-09' });
    expect(presented?.events).toEqual([]);
    expect(presented?.uncovered).toEqual([
      { from: '2026-03-10', to: '2026-03-10', state: 'invalid' },
      { from: '2026-03-11', to: '2026-03-20', state: 'fresh' },
      { from: '2026-03-21', to: '2026-03-21', state: 'invalid' },
      { from: '2026-03-22', to: '2026-05-30', state: 'fresh' },
    ]);
  });

  it('keeps entries for different areas side by side', async () => {
    await seedSchedule({ ...KEY_PARTS, schedule: schedule(), now: NOW });
    await seedSchedule({
      ...KEY_PARTS,
      serviceAreaId: 'koblenz-oberwerth',
      // That area's own events: an entry whose events name a different area is not usable at all.
      schedule: schedule({ serviceAreaId: 'koblenz-oberwerth' }),
      now: NOW,
    });

    expect(Object.keys(await readRaw())).toHaveLength(2);
  });

  it('stores the answer unfiltered, so a later differently overlapping request finds everything', async () => {
    await seedSchedule({ ...KEY_PARTS, schedule: schedule(), now: NOW });

    const entry = await storedSchedule(KEY_PARTS, NOW);

    expect(entry?.events).toHaveLength(2);
    expect({ from: entry?.days.at(0), to: entry?.days.at(-1) }).toEqual({
      from: '2026-03-01',
      to: '2026-05-30',
    });
  });

  // Changed expectation (revision 6): one version 4 record item per area instead of a version 3 entry in one map.
  it('writes the version 4 record under its own item, and nothing the schema does not name', async () => {
    await seedSchedule({ ...KEY_PARTS, schedule: schedule(), now: NOW });

    const items = await fakeBrowser.storage.local.get(null);

    expect(Object.keys(items)).toEqual([recordKeyOf(KEY_PARTS).slice('local:'.length)]);

    const record = ScheduleRecordSchema.parse(items[`${RECORD_ITEM}${toCacheKey(KEY_PARTS)}`]);

    expect(record).toMatchObject({ version: 4, ...KEY_PARTS });
    expect('barrier' in record).toBe(false);
    expect('knowledge' in record ? record.knowledge.witnesses : []).toHaveLength(1);
  });
});

describe('a newer answer about fewer days', () => {
  const narrow = (from: string, to: string, events = PAPER.events.slice(0, 0)) =>
    recordAnswer({
      ...KEY_PARTS,
      answer: {
        ...answerOf(schedule({ retrievedAt: '2026-03-01T08:30:00.000Z', events })),
        periods: [{ from, to, state: 'fresh' }],
        events,
      },
      now: NOW,
    });

  it('leaves what only the older retrieval said unpresented, until an answer as new covers it again', async () => {
    await seedSchedule({ ...KEY_PARTS, schedule: PAPER, now: NOW });
    await narrow('2026-03-11', '2026-03-12', [curbsideEvent('2026-03-11')]);

    // The paper on the 10th may have moved to the 11th, or the 11th may be a second one: the answers are the same bytes.
    expect(await dayOf('2026-03-10')).toBe('unknown');
    expect(await dayOf('2026-03-11')).toEqual(['paper']);

    resetWorkerMemory();

    expect(await dayOf('2026-03-10')).toBe('unknown');

    // The product's next ordinary request covers the window again.
    await seedSchedule({ ...KEY_PARTS, schedule: CANCELLED, now: NOW });

    expect(await dayOf('2026-03-10')).toEqual([]);
    expect(await dayOf('2026-03-21')).toEqual(['hazardous']);
  });
});

describe('a decision storage refuses to keep', () => {
  it('stands in this worker, and its retrieval protects disk across a restart', async () => {
    await seedSchedule({ ...KEY_PARTS, schedule: PAPER, now: NOW });

    const allow = refusing('schedule-cache');
    const result = await seedSchedule({ ...KEY_PARTS, schedule: CANCELLED, now: NOW });

    expect(result).toMatchObject({ kind: 'recorded', durable: false });
    expect(await dayOf('2026-03-10')).toEqual([]);

    allow();
    resetWorkerMemory();

    // Disk still holds the paper, and this worker's guard component holds the decision that cancelled it. Changed
    // expectation (revision 6): the component is the decision as stated, not a veil, so a restarted worker presents
    // the cancellation itself rather than nothing.
    expect(Object.keys(await readMarkersRaw())).toEqual([toCacheKey(KEY_PARTS)]);
    expect(await dayOf('2026-03-10')).toEqual([]);
  });

  // Changed expectation (revision 6): areas no longer share one item, so another area's write leaves this area's guard
  // alone; the next operation on this area folds the guard into its record and removes it.
  it('is persisted with the next operation on the area storage accepts, which removes the guard', async () => {
    await seedSchedule({ ...KEY_PARTS, schedule: PAPER, now: NOW });

    const allow = refusing('schedule-cache');

    await seedSchedule({ ...KEY_PARTS, schedule: CANCELLED, now: NOW });
    allow();
    // Any later accepted write, here another area's.
    await seedSchedule({
      ...KEY_PARTS,
      serviceAreaId: OTHER_AREA_FOR_IDENTITY,
      schedule: schedule({ serviceAreaId: OTHER_AREA_FOR_IDENTITY }),
      now: NOW,
    });
    resetWorkerMemory();

    expect(Object.keys(await readMarkersRaw())).toEqual([toCacheKey(KEY_PARTS)]);
    expect(await dayOf('2026-03-10')).toEqual([]);
    expect(await readMarkersRaw()).toEqual({});

    resetWorkerMemory();

    expect(await dayOf('2026-03-10')).toEqual([]);
  });

  // Changed expectation (revision 6): the guard holds the decision itself, so even an older answer's write folds it into
  // the record — the cancellation survives, where revision 5 could only keep the day unknown.
  it('after a restart, is folded into the record by the next durable write of the area, even of an older answer', async () => {
    await seedSchedule({ ...KEY_PARTS, schedule: PAPER, now: NOW });

    const allow = refusing('schedule-cache');

    await seedSchedule({ ...KEY_PARTS, schedule: CANCELLED, now: NOW });
    allow();
    resetWorkerMemory();

    // An unrelated older answer for the area: disk now carries the protecting retrieval itself.
    await seedSchedule({ ...KEY_PARTS, schedule: PAPER, now: NOW });

    expect(await readMarkersRaw()).toEqual({});

    resetWorkerMemory();

    expect(await dayOf('2026-03-10')).toEqual([]);
  });

  // Replaces the revision 5 marker-retention case: a guard has no stamp of its own; its components' knowledge expires
  // like the record's, so a decision kept only in the guard stops presenting after retention and blocks what it blocked.
  it('expires with retention when only the guard holds it, presenting nothing it said', async () => {
    const guardOnly = async () => {
      fakeBrowser.reset();
      resetWorkerMemory();
      await seedSchedule({ ...KEY_PARTS, schedule: PAPER, now: NOW });

      const allow = refusing('schedule-cache');

      await seedSchedule({ ...KEY_PARTS, schedule: CANCELLED, now: NOW });
      allow();
      resetWorkerMemory();

      expect(Object.keys(await readMarkersRaw())).toEqual([toCacheKey(KEY_PARTS)]);
    };

    // Within retention the guard's decision presents: the cancellation of the 10th.
    await guardOnly();

    expect(await dayOf('2026-03-10', daysLater(CACHE_RETENTION_DAYS))).toEqual([]);

    // Past it, neither the decision nor what it superseded presents.
    await guardOnly();

    const past = daysLater(CACHE_RETENTION_DAYS + 1);

    expect(await dayOf('2026-03-10', past)).not.toEqual([]);
    expect(await dayOf('2026-03-10', past)).not.toEqual(['paper']);
  });

  it('with every store refusing, a restarted worker has only what disk held (the limit of any storage design)', async () => {
    await seedSchedule({ ...KEY_PARTS, schedule: PAPER, now: NOW });

    const allowCache = refusing('schedule-cache');
    const allowMarkers = refusing('schedule-tombstones');

    await seedSchedule({ ...KEY_PARTS, schedule: CANCELLED, now: NOW });
    allowCache();
    allowMarkers();
    resetWorkerMemory();

    expect(await dayOf('2026-03-10')).toEqual(['paper']);
  });
});

describe('a read storage refuses', () => {
  it('decides nothing and presents nothing, keeps the answer, and decides it with the next readable operation', async () => {
    await seedSchedule({ ...KEY_PARTS, schedule: PAPER, now: NOW });

    const recover = refuseReads('schedule-cache');

    expect((await seedSchedule({ ...KEY_PARTS, schedule: CANCELLED, now: NOW })).kind).toBe(
      'unreadable',
    );
    expect(await readSchedule(KEY_PARTS, NOW)).toEqual({ kind: 'unknown' });

    recover();

    expect(await dayOf('2026-03-10')).toEqual([]);

    resetWorkerMemory();

    expect(await dayOf('2026-03-10')).toEqual([]);
  });
});

describe('withdrawal generations', () => {
  it('withholds the area from the moment it is withdrawn and refuses answers requested before', async () => {
    await seedSchedule({ ...KEY_PARTS, schedule: PAPER, now: NOW });

    const withdrawing = withdrawSchedule(KEY_PARTS, NOW);

    expect(await readSchedule(KEY_PARTS, NOW)).toMatchObject({ kind: 'withdrawn' });
    expect(await withdrawing).toBe(true);
    expect(
      await recordAnswer({
        ...KEY_PARTS,
        answer: answerOf(PAPER),
        now: NOW,
        isCurrent: () => false,
      }),
    ).toEqual({ kind: 'superseded' });
    // Changed expectation (revision 6): the record is overwritten by the withdrawal rather than removed.
    expect(await readRaw()).toEqual({
      [toCacheKey(KEY_PARTS)]: { version: 4, ...KEY_PARTS, withdrawn: expect.any(String) },
    });
  });

  // Carried over from revision 4 (`evictCacheEntry`: "leaves another area’s entry alone", "is a no-op when nothing is
  // stored"); behaviour unchanged.
  it('leaves another area’s entry alone', async () => {
    const OTHER = { ...KEY_PARTS, serviceAreaId: 'koblenz-oberwerth' };

    await seedSchedule({ ...KEY_PARTS, schedule: PAPER, now: NOW });
    await seedSchedule({
      ...OTHER,
      schedule: schedule({ serviceAreaId: OTHER.serviceAreaId }),
      now: NOW,
    });
    await withdrawSchedule(KEY_PARTS, NOW);

    expect(await storedSchedule(OTHER, NOW)).toBeDefined();
    expect(await storedSchedule(KEY_PARTS, NOW)).toBeUndefined();
  });

  it('withdraws an area nothing is stored for without failing, and withholds it', async () => {
    expect(await withdrawSchedule(KEY_PARTS, NOW)).toBe(true);
    expect(await readSchedule(KEY_PARTS, NOW)).toMatchObject({ kind: 'withdrawn' });
  });

  /** The withdrawal identity the area's guard records, if any. */
  const guardWithdrawal = async (): Promise<string | undefined> =>
    z
      .looseObject({ withdrawal: z.object({ id: z.string() }).optional() })
      .optional()
      .parse((await readMarkersRaw())[toCacheKey(KEY_PARTS)])?.withdrawal?.id;

  // Changed expectation (revision 6, finding 7): a history begins after a withdrawal *identity*, not a counted generation.
  it('starts a new history with the first durable answer, behind a barrier naming the withdrawal it follows', async () => {
    await seedSchedule({ ...KEY_PARTS, schedule: PAPER, now: NOW });
    await withdrawSchedule(KEY_PARTS, NOW);

    const withdrawal = await guardWithdrawal();

    expect(withdrawal).toBeDefined();
    expect(await seedSchedule({ ...KEY_PARTS, schedule: CANCELLED, now: NOW })).toMatchObject({
      kind: 'recorded',
      durable: true,
      recovered: true,
    });

    const record = ScheduleRecordSchema.parse((await readRaw())[toCacheKey(KEY_PARTS)]);

    expect('barrier' in record && record.barrier).toBe(withdrawal);
    expect(await readMarkersRaw()).toEqual({});

    resetWorkerMemory();

    expect(await dayOf('2026-03-10')).toEqual([]);
  });

  it('gives every withdrawal an identity of its own, so an older recovery cannot pass for a newer one', async () => {
    await seedSchedule({ ...KEY_PARTS, schedule: PAPER, now: NOW });
    await withdrawSchedule(KEY_PARTS, NOW);

    const first = await guardWithdrawal();

    await seedSchedule({ ...KEY_PARTS, schedule: CANCELLED, now: NOW });
    await withdrawSchedule(KEY_PARTS, NOW);

    const second = await guardWithdrawal();

    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
    expect((await readRaw())[toCacheKey(KEY_PARTS)]).toMatchObject({ withdrawn: second });
  });

  it('keeps a restarted worker withholding an entry whose eviction storage refused', async () => {
    await seedSchedule({ ...KEY_PARTS, schedule: PAPER, now: NOW });

    const allow = refusing('schedule-cache');

    expect(await withdrawSchedule(KEY_PARTS, NOW)).toBe(false);
    allow();
    resetWorkerMemory();

    expect(Object.keys(await readRaw())).toEqual([toCacheKey(KEY_PARTS)]);
    expect(await readSchedule(KEY_PARTS, NOW)).toMatchObject({ kind: 'withdrawn' });
  });

  it('treats the recovery as current when the withdrawal marker cannot be removed', async () => {
    await seedSchedule({ ...KEY_PARTS, schedule: PAPER, now: NOW });
    await withdrawSchedule(KEY_PARTS, NOW);

    const allow = refusing('schedule-tombstones');

    await seedSchedule({ ...KEY_PARTS, schedule: CANCELLED, now: NOW });
    allow();
    resetWorkerMemory();

    expect(Object.keys(await readMarkersRaw())).toEqual([toCacheKey(KEY_PARTS)]);
    expect(await dayOf('2026-03-10')).toEqual([]);
  });

  /** The record and guard a refused recovery leaves, written directly: `record` withdrawn by one id, `guard` by another. */
  const refusedRecovery = async (record: string | undefined, guard: string) => {
    await seedSchedule({ ...KEY_PARTS, schedule: CANCELLED, now: NOW });

    const stored = ScheduleRecordSchema.parse((await readRaw())[toCacheKey(KEY_PARTS)]);
    const knowledge = 'knowledge' in stored ? stored.knowledge : undefined;

    await fakeBrowser.storage.local.clear();

    if (record !== undefined) {
      await seed({ [toCacheKey(KEY_PARTS)]: { version: 4, ...KEY_PARTS, withdrawn: record } });
    }

    await fakeBrowser.storage.local.set({
      [`${GUARD_ITEM}${toCacheKey(KEY_PARTS)}`]: {
        version: 1,
        ...KEY_PARTS,
        withdrawal: { id: guard },
        components: [{ writer: 'an-earlier-worker', knowledge }],
      },
    });
    resetWorkerMemory();
  };

  it.each([
    ['withdrawn by the same withdrawal', 'withdrawal-1'],
    ['absent', undefined],
  ])(
    'recovers from the guard’s component when the record is %s, and makes it durable',
    async (_case, record) => {
      await refusedRecovery(record, 'withdrawal-1');

      expect(await dayOf('2026-03-10')).toEqual([]);
      expect(await readMarkersRaw()).toEqual({});
      expect((await readRaw())[toCacheKey(KEY_PARTS)]).toMatchObject({ barrier: 'withdrawal-1' });

      resetWorkerMemory();

      expect(await dayOf('2026-03-21')).toEqual(['hazardous']);
    },
  );

  it('never recovers from a component when the record names another withdrawal, which may be newer', async () => {
    // The guard write of a later withdrawal was refused, so the guard still holds the earlier history's component.
    await refusedRecovery('withdrawal-2', 'withdrawal-1');

    expect(await readSchedule(KEY_PARTS, NOW)).toEqual({ kind: 'withdrawn' });
  });

  it('never recovers from a component beside a guard that could not be parsed', async () => {
    await fakeBrowser.storage.local.set({ [`${GUARD_ITEM}${toCacheKey(KEY_PARTS)}`]: 'corrupt' });

    expect(await readSchedule(KEY_PARTS, NOW)).toEqual({ kind: 'withdrawn' });
  });

  // Changed expectation (revision 6): the R5 case forged a later generation number; identities cannot be ordered, so
  // what is checked is that only the barrier naming the guard's own withdrawal belongs to the current history.
  it.each([
    ['names another withdrawal', 'withdrawal-9', 'withdrawn'],
    ['names no withdrawal at all', undefined, 'withdrawn'],
    ['names the guard’s withdrawal', 'withdrawal-2', 'present'],
  ])('reads a record whose barrier %s as %s', async (_case, barrier, expected) => {
    await seedSchedule({ ...KEY_PARTS, schedule: PAPER, now: NOW });

    const record = ScheduleRecordSchema.parse((await readRaw())[toCacheKey(KEY_PARTS)]);

    await seed({
      [toCacheKey(KEY_PARTS)]: { ...record, ...(barrier === undefined ? {} : { barrier }) },
    });
    await fakeBrowser.storage.local.set({
      [`${GUARD_ITEM}${toCacheKey(KEY_PARTS)}`]: {
        version: 1,
        ...KEY_PARTS,
        withdrawal: { id: 'withdrawal-2' },
        components: [],
      },
    });
    resetWorkerMemory();

    expect((await readSchedule(KEY_PARTS, NOW)).kind).toBe(expected);
  });
});

/**
 * Changed expectations (revision 6, ADR 0008 migration correction): the released whole-map items are **never read**.
 * A released entry carries neither declared collection modes nor per-calendar evidence, so it cannot be ordered against
 * anything this build records; converting it would invent the evidence the model rests on. Both maps are removed with
 * the first store operation of a worker, and a removal storage refuses costs nothing, because they are never read.
 */
describe('items of earlier builds', () => {
  const RELEASED_ENTRY = { ...KEY_PARTS, schedule: PAPER, storedAt: NOW.toISOString() };
  const RELEASED_MARKER = { ...KEY_PARTS, invalidatedAt: NOW.toISOString(), token: 1 };

  it('drops a released entry: nothing is presented from it, and its map is removed', async () => {
    await seedLegacy({ cache: { [toCacheKey(KEY_PARTS)]: RELEASED_ENTRY } });

    expect(await readSchedule(KEY_PARTS, NOW)).toEqual({ kind: 'present' });
    expect(await storedSchedule(KEY_PARTS, NOW)).toBeUndefined();
    expect(await fakeBrowser.storage.local.get(null)).toEqual({});
  });

  it('drops a revision 3 entry with disputed days, and a version 2 entry, the same way', async () => {
    await seedLegacy({
      cache: {
        [toCacheKey(KEY_PARTS)]: {
          ...RELEASED_ENTRY,
          disputed: [{ date: '2026-03-10', evidence: PAPER.evidence }],
        },
        [toCacheKey({ ...KEY_PARTS, serviceAreaId: OTHER_AREA_FOR_IDENTITY })]: {
          version: 2,
          ...KEY_PARTS,
          serviceAreaId: OTHER_AREA_FOR_IDENTITY,
          days: [],
          evidence: PAPER.evidence,
        },
      },
    });

    expect(await dayOf('2026-03-10')).toBe('unknown');
    expect(await dayOf('2026-03-21')).toBe('unknown');
    expect(await fakeBrowser.storage.local.get(null)).toEqual({});
  });

  it.each([
    ['a released withdrawal record', {}],
    [
      'a revision 4 record of an unrecorded decision, naming nothing it protects',
      { reason: 'unpersisted' },
    ],
  ])('removes %s, whose map protected only entries that are dropped too', async (_case, extra) => {
    await seedLegacy({
      cache: { [toCacheKey(KEY_PARTS)]: RELEASED_ENTRY },
      tombstones: { [toCacheKey(KEY_PARTS)]: { ...RELEASED_MARKER, ...extra } },
    });

    expect(await readSchedule(KEY_PARTS, NOW)).toEqual({ kind: 'present' });
    expect(await fakeBrowser.storage.local.get(null)).toEqual({});
  });

  it('never lets a released entry speak beside a current record, and removes the map with the first write', async () => {
    await seedLegacy({
      cache: {
        [toCacheKey(KEY_PARTS)]: {
          ...RELEASED_ENTRY,
          schedule: schedule({ events: [curbsideEvent('2026-03-12', 'bio')] }),
        },
      },
    });
    await seedSchedule({ ...KEY_PARTS, schedule: PAPER, now: NOW });

    expect(await dayOf('2026-03-12')).toEqual([]);
    expect(Object.keys(await fakeBrowser.storage.local.get(null))).toEqual([
      `${RECORD_ITEM}${toCacheKey(KEY_PARTS)}`,
    ]);
  });

  it('serves the area when storage refuses to remove the released maps, and tries again in the next worker', async () => {
    await seedLegacy({ cache: { [toCacheKey(KEY_PARTS)]: RELEASED_ENTRY } });

    const remove = vi
      .spyOn(fakeBrowser.storage.local, 'remove')
      .mockRejectedValue(new Error('refused'));

    expect((await seedSchedule({ ...KEY_PARTS, schedule: PAPER, now: NOW })).kind).toBe('recorded');
    expect(await dayOf('2026-03-10')).toEqual(['paper']);

    remove.mockRestore();
    resetWorkerMemory();

    expect(await dayOf('2026-03-10')).toEqual(['paper']);
    expect('schedule-cache' in (await fakeBrowser.storage.local.get(null))).toBe(false);
  });
});

describe('retention', () => {
  it('forgets a witness seven days after it was last observed', async () => {
    await seedSchedule({ ...KEY_PARTS, schedule: PAPER, now: NOW });

    expect(await dayOf('2026-03-10', daysLater(CACHE_RETENTION_DAYS))).toEqual(['paper']);
    expect(await dayOf('2026-03-10', new Date(daysLater(CACHE_RETENTION_DAYS).getTime() + 1))).toBe(
      'unknown',
    );
  });

  it('never presents a day by forgetting the witness that disputed it', async () => {
    const left = schedule({
      evidence: [
        { id: 'calendar-2026', retrievedAt: '2026-03-01T08:00:00.000Z' },
        { id: 'calendar-2027', retrievedAt: '2026-03-01T07:00:00.000Z' },
      ],
    });
    const right = schedule({
      events: [],
      evidence: [
        { id: 'calendar-2026', retrievedAt: '2026-03-01T07:00:00.000Z' },
        { id: 'calendar-2027', retrievedAt: '2026-03-01T08:00:00.000Z' },
      ],
    });

    await seedSchedule({ ...KEY_PARTS, schedule: left, now: NOW });
    await seedSchedule({ ...KEY_PARTS, schedule: right, now: daysLater(3) });

    expect(await dayOf('2026-03-10', daysLater(3))).toBe('disputed');
    // The first witness is forgotten; the second is not allowed to decide the day it disputed alone. Changed expectation
    // (revision 6): the forgotten witness keeps a withheld claim, so the day reads as unverified rather than unknown.
    expect(await dayOf('2026-03-10', daysLater(8))).toBe('unverified');
  });
});

describe('toCacheKey', () => {
  it('keys an entry by origin, provider, and area', () => {
    expect(toCacheKey(KEY_PARTS)).toBe(
      'http://127.0.0.1:3000|koblenz-servicebetrieb|koblenz-stadtmitte',
    );
  });

  it('gives two origins two different keys for the same area', () => {
    // Data retrieved from a development API must never be presented under a different configured origin.
    expect(toCacheKey(KEY_PARTS)).not.toBe(toCacheKey({ ...KEY_PARTS, origin: OTHER_ORIGIN }));
  });
});

describe('readSchedule', () => {
  it('returns nothing when no entry was ever stored', async () => {
    expect(await storedSchedule(KEY_PARTS, NOW)).toBeUndefined();
  });

  it('returns nothing for another area of the same provider', async () => {
    await seedSchedule({ ...KEY_PARTS, schedule: schedule(), now: NOW });

    expect(
      await storedSchedule({ ...KEY_PARTS, serviceAreaId: 'koblenz-oberwerth' }, NOW),
    ).toBeUndefined();
  });

  it('never reuses an entry across origins', async () => {
    await seedSchedule({ ...KEY_PARTS, schedule: schedule(), now: NOW });

    expect(await storedSchedule({ ...KEY_PARTS, origin: OTHER_ORIGIN }, NOW)).toBeUndefined();
  });

  // Changed expectation (revision 6): records are per item, so this origin's read never opens another origin's record —
  // it neither uses nor evicts it. Its size is bounded by its own witnesses (ADR 0008, bounded storage).
  it('neither uses nor touches a record belonging to another origin', async () => {
    await seedSchedule({ ...KEY_PARTS, origin: OTHER_ORIGIN, schedule: schedule(), now: NOW });

    const before = await fakeBrowser.storage.local.get(null);

    expect(await storedSchedule(KEY_PARTS, NOW)).toBeUndefined();
    expect(await fakeBrowser.storage.local.get(null)).toEqual(before);
  });

  it('keeps an entry inside its retention window', async () => {
    await seedSchedule({ ...KEY_PARTS, schedule: schedule(), now: NOW });

    expect(await storedSchedule(KEY_PARTS, daysLater(CACHE_RETENTION_DAYS))).toBeDefined();
  });

  // Changed expectation (revision 6): past retention a witness loses everything it stated but keeps its retrievals, so
  // it can still supersede and block (finding 5). The record shrinks to that; nothing in it can be presented.
  it('keeps nothing presentable past the retention window, only the retrievals that still block', async () => {
    await seedSchedule({ ...KEY_PARTS, schedule: schedule(), now: NOW });

    const wellPast = daysLater(CACHE_RETENTION_DAYS + 1);

    expect(await storedSchedule(KEY_PARTS, wellPast)).toBeUndefined();
    expect(statementsOnDisk(await readRaw())).toEqual({ provenance: 0, events: 0 });
  });

  it('evicts an entry that no longer validates', async () => {
    await seed({ [toCacheKey(KEY_PARTS)]: { origin: ORIGIN, nonsense: true } });

    expect(await storedSchedule(KEY_PARTS, NOW)).toBeUndefined();
    expect(await readRaw()).toEqual({});
  });

  it('tolerates a stored cache that is not an object at all', async () => {
    await seed('corrupt' as unknown as Record<string, unknown>);

    expect(await storedSchedule(KEY_PARTS, NOW)).toBeUndefined();
  });

  // Changed expectation (revision 6): an unusable item under another key is never read, so it is neither evicted nor
  // able to affect this area; this area's own record is still read and used.
  it('reads only its own area’s item: an unusable item beside it is left alone and changes nothing', async () => {
    await seedSchedule({ ...KEY_PARTS, schedule: schedule(), now: NOW });
    const raw = await readRaw();

    await seed({
      ...raw,
      'stale-key': { origin: ORIGIN, broken: true },
      [toCacheKey({ ...KEY_PARTS, origin: OTHER_ORIGIN })]: {
        origin: OTHER_ORIGIN,
        providerId: OFFICIAL_PROVIDER_ID,
        serviceAreaId: OFFICIAL_AREA_ID,
        schedule: schedule(),
        storedAt: NOW.toISOString(),
      },
    });

    expect(await storedSchedule(KEY_PARTS, NOW)).toBeDefined();
    expect(Object.keys(await readRaw()).toSorted()).toEqual(
      [
        toCacheKey(KEY_PARTS),
        'stale-key',
        toCacheKey({ ...KEY_PARTS, origin: OTHER_ORIGIN }),
      ].toSorted(),
    );
  });
});

describe('concurrent mutations', () => {
  const OTHER_AREA = 'koblenz-oberwerth';

  const otherParts = { ...KEY_PARTS, serviceAreaId: OTHER_AREA };

  it('preserves both entries when two writes for different keys run concurrently', async () => {
    // Every mutation is read-modify-write over the whole record. Unserialized, both writes read the same
    // base and the second one silently discards the first — a stored schedule vanishing because a different
    // area was refreshed at the same moment.
    await Promise.all([
      seedSchedule({ ...KEY_PARTS, schedule: schedule(), now: NOW }),
      seedSchedule({
        ...otherParts,
        schedule: schedule({ serviceAreaId: OTHER_AREA }),
        now: NOW,
      }),
    ]);

    expect(await storedSchedule(KEY_PARTS, NOW)).toBeDefined();
    expect(await storedSchedule(otherParts, NOW)).toBeDefined();
    expect(Object.keys(await readRaw())).toHaveLength(2);
  });

  it('preserves both entries when many writes for different keys run concurrently', async () => {
    const areas = ['a-one', 'a-two', 'a-three', 'a-four', 'a-five'];

    await Promise.all(
      areas.map((serviceAreaId) =>
        seedSchedule({
          ...KEY_PARTS,
          serviceAreaId,
          schedule: schedule({ serviceAreaId }),
          now: NOW,
        }),
      ),
    );

    expect(Object.keys(await readRaw())).toHaveLength(areas.length);
  });

  it('does not lose an unrelated entry when a write and an eviction run concurrently', async () => {
    await seedSchedule({
      ...otherParts,
      schedule: schedule({ serviceAreaId: OTHER_AREA }),
      now: NOW,
    });

    await Promise.all([
      seedSchedule({ ...KEY_PARTS, schedule: schedule(), now: NOW }),
      withdrawSchedule(otherParts, NOW),
    ]);

    // Whichever order they ran in, the write's own entry survives and only the evicted key is gone.
    expect(await storedSchedule(KEY_PARTS, NOW)).toBeDefined();
    expect(await storedSchedule(otherParts, NOW)).toBeUndefined();
  });

  it('does not lose an unrelated entry when an eviction and a write of a third key interleave', async () => {
    await seedSchedule({ ...KEY_PARTS, schedule: schedule(), now: NOW });
    await seedSchedule({
      ...otherParts,
      schedule: schedule({ serviceAreaId: OTHER_AREA }),
      now: NOW,
    });

    await Promise.all([
      withdrawSchedule(otherParts, NOW),
      seedSchedule({
        ...KEY_PARTS,
        serviceAreaId: 'a-third',
        schedule: schedule({ serviceAreaId: 'a-third' }),
        now: NOW,
      }),
    ]);

    expect(await storedSchedule(KEY_PARTS, NOW)).toBeDefined();
    expect(await storedSchedule({ ...KEY_PARTS, serviceAreaId: 'a-third' }, NOW)).toBeDefined();
    expect(await storedSchedule(otherParts, NOW)).toBeUndefined();
  });

  it('does not lose an entry when a read-eviction pass and a write run concurrently', async () => {
    // A read can rewrite the record too, when it drops something unusable, so it is serialized as well.
    await seedForeignAndExpired();

    await Promise.all([
      storedSchedule(KEY_PARTS, NOW),
      seedSchedule({
        ...otherParts,
        schedule: schedule({ serviceAreaId: OTHER_AREA }),
        now: NOW,
      }),
    ]);

    expect(await storedSchedule(otherParts, NOW)).toBeDefined();
  });

  it('keeps serving later mutations after one has failed', async () => {
    // An invalid clock makes the observation stamp unrepresentable, so this mutation rejects inside the queue. A tail
    // that adopted that rejection would block every later operation permanently.
    await expect(
      seedSchedule({ ...KEY_PARTS, schedule: schedule(), now: new Date(Number.NaN) }),
    ).rejects.toThrow();

    expect((await seedSchedule({ ...KEY_PARTS, schedule: schedule(), now: NOW })).kind).toBe(
      'recorded',
    );
    expect(await storedSchedule(KEY_PARTS, NOW)).toBeDefined();
    await expect(withdrawSchedule(KEY_PARTS, NOW)).resolves.toBe(true);
    expect(await storedSchedule(KEY_PARTS, NOW)).toBeUndefined();
  });

  it('keeps serving mutations queued behind a failing one', async () => {
    const [failed, written] = await Promise.allSettled([
      seedSchedule({ ...KEY_PARTS, schedule: schedule(), now: new Date(Number.NaN) }),
      seedSchedule({
        ...otherParts,
        schedule: schedule({ serviceAreaId: OTHER_AREA }),
        now: NOW,
      }),
    ]);

    expect(failed?.status).toBe('rejected');
    expect(written?.status).toBe('fulfilled');
    expect(await storedSchedule(otherParts, NOW)).toBeDefined();
  });
});

describe('a persisted record whose identity contradicts its key', () => {
  /**
   * Persisted storage is untrusted: it survives upgrades, and nothing stops a corrupted write from filing a
   * record under a key that disagrees with its own contents. A lookup would otherwise be handed a different
   * area's schedule — official-looking dates for somewhere the user never chose.
   */
  /**
   * A record whose **only** defect is the override under test.
   *
   * The schedule follows whichever area the record claims, so overriding `serviceAreaId` produces a record
   * that is internally consistent and merely filed under the wrong key. Without that, the override introduced
   * two defects at once and the test could pass for the wrong reason.
   */
  const recordFor = (overrides: Record<string, unknown>) => {
    const claimedArea =
      typeof overrides.serviceAreaId === 'string' ? overrides.serviceAreaId : OFFICIAL_AREA_ID;

    return {
      origin: ORIGIN,
      providerId: OFFICIAL_PROVIDER_ID,
      serviceAreaId: OFFICIAL_AREA_ID,
      schedule: schedule({ serviceAreaId: claimedArea }),
      storedAt: NOW.toISOString(),
      ...overrides,
    };
  };

  it('rejects a record whose serviceAreaId does not derive its key', async () => {
    await seed({ [toCacheKey(KEY_PARTS)]: recordFor({ serviceAreaId: 'somewhere-else' }) });

    expect(await storedSchedule(KEY_PARTS, NOW)).toBeUndefined();
  });

  it('rejects a record whose providerId does not derive its key', async () => {
    await seed({ [toCacheKey(KEY_PARTS)]: recordFor({ providerId: 'another-betrieb' }) });

    expect(await storedSchedule(KEY_PARTS, NOW)).toBeUndefined();
  });

  it('rejects a record found under this origin’s key while naming another origin', async () => {
    // The origin half of the same invariant, and the case the existing foreign-origin test does not reach:
    // there the record sat under the foreign key, so the lookup missed it anyway. Here it is filed under
    // exactly the requested key, so only its declared identity gives it away.
    await seed({ [toCacheKey(KEY_PARTS)]: recordFor({ origin: OTHER_ORIGIN }) });

    expect(await storedSchedule(KEY_PARTS, NOW)).toBeUndefined();
    expect(await readRaw()).toEqual({});
  });

  it('never reuses a record across origins even when both sides agree on the area', async () => {
    // Filed under another origin's key and naming that origin: consistent in itself, but not this origin's
    // data, so a lookup here must not see it.
    await seed({
      [toCacheKey({ ...KEY_PARTS, origin: OTHER_ORIGIN })]: recordFor({ origin: OTHER_ORIGIN }),
    });

    expect(await storedSchedule(KEY_PARTS, NOW)).toBeUndefined();
  });

  it('evicts a mismatched record rather than leaving it to be read again', async () => {
    await seed({ [toCacheKey(KEY_PARTS)]: recordFor({ serviceAreaId: 'somewhere-else' }) });

    await storedSchedule(KEY_PARTS, NOW);

    expect(await readRaw()).toEqual({});
  });

  it('keeps a record whose identity does derive its key', async () => {
    // The mirror image: proof the check rejects contradictions rather than everything.
    await seed({ [toCacheKey(KEY_PARTS)]: recordFor({}) });

    expect(await storedSchedule(KEY_PARTS, NOW)).toBeDefined();
  });

  it('evicts a mismatched record while preserving a valid sibling', async () => {
    // Composition with the ordinary eviction pass: a contradictory record is dropped, and the other area's
    // perfectly good entry is not collateral damage.
    const siblingParts = { ...KEY_PARTS, serviceAreaId: OTHER_AREA_FOR_IDENTITY };

    await seed({
      [toCacheKey(KEY_PARTS)]: recordFor({ serviceAreaId: OTHER_AREA_FOR_IDENTITY }),
      [toCacheKey(siblingParts)]: recordFor({ serviceAreaId: OTHER_AREA_FOR_IDENTITY }),
    });

    expect(await storedSchedule(KEY_PARTS, NOW)).toBeUndefined();
    expect(Object.keys(await readRaw())).toEqual([toCacheKey(siblingParts)]);
    expect(await storedSchedule(siblingParts, NOW)).toBeDefined();
  });
});

/**
 * An entry is usable only when its **contents** agree with its identity, not merely when every member is
 * well shaped.
 *
 * This is where "untrusted input" stops being theoretical. The record survives upgrades, it may have been
 * written by a build whose validation was weaker than today's, and a partial or corrupted write can combine
 * one area's identity with another's events. Each contradiction below is a path by which a schedule would
 * cross a provider, area, or date boundary — and the cache is the layer where nothing downstream re-checks.
 *
 * Every case drops the **whole** entry. Filtering the offending events would leave something that looks like a
 * complete schedule for its range while being assembled from a record already known to be inconsistent.
 */
describe('a persisted entry whose contents contradict its identity', () => {
  const OTHER_AREA = 'koblenz-oberwerth';

  /** Writes a raw record directly, bypassing the store, as an older build's leftovers would appear. */
  const seedRaw = async (schedulePayload: unknown): Promise<void> => {
    await seed({
      [toCacheKey(KEY_PARTS)]: {
        origin: ORIGIN,
        providerId: OFFICIAL_PROVIDER_ID,
        serviceAreaId: OFFICIAL_AREA_ID,
        schedule: schedulePayload,
        storedAt: NOW.toISOString(),
      },
    });
  };

  it('evicts an entry whose only event belongs to another service area', async () => {
    await seedRaw(schedule({ events: [curbsideEvent('2026-03-10', 'paper', OTHER_AREA)] }));

    expect(await storedSchedule(KEY_PARTS, NOW)).toBeUndefined();
    expect(await readRaw()).toEqual({});
  });

  it('evicts the whole entry when one event among valid ones belongs to another area', async () => {
    // Not filtered down to the events that match: one foreign event makes the set untrustworthy, and the
    // remainder would be presented as this area's complete schedule for the served range.
    await seedRaw(
      schedule({
        events: [
          curbsideEvent('2026-03-10'),
          curbsideEvent('2026-03-17', 'paper', OTHER_AREA),
          curbsideEvent('2026-03-24'),
        ],
      }),
    );

    expect(await storedSchedule(KEY_PARTS, NOW)).toBeUndefined();
    expect(await readRaw()).toEqual({});
  });

  /** Records the fixture through the store, then lets `change` alter the raw record on disk. */
  const tamper = async (
    change: (days: { date: string; claims: Record<string, unknown>[] }[]) => void,
  ) => {
    await seedSchedule({ ...KEY_PARTS, schedule: schedule(), now: NOW });

    const record = z
      .looseObject({
        knowledge: z.looseObject({
          days: z.array(z.looseObject({ date: z.string(), claims: z.array(z.looseObject({})) })),
        }),
      })
      .parse((await readRaw())[toCacheKey(KEY_PARTS)]);

    change(record.knowledge.days);
    await seed({ [toCacheKey(KEY_PARTS)]: record });
  };

  // Changed expectation (revision 6): a record has no served range of its own — each claim is about one day — so the R5
  // "event outside the served range" cases become an event filed under a day it is not on.
  it('evicts a record holding an event under a day it is not on', async () => {
    await tamper((days) => {
      const claim = days.find((day) => day.date === '2026-03-11')?.claims[0];

      if (claim !== undefined) {
        claim.events = [curbsideEvent('2026-03-10')];
      }
    });

    expect(await storedSchedule(KEY_PARTS, NOW)).toBeUndefined();
    expect(await readRaw()).toEqual({});
  });

  it('evicts a record holding an event on a day its witness did not read', async () => {
    await tamper((days) => {
      const claim = days.find((day) => day.date === '2026-03-10')?.claims[0];

      if (claim !== undefined) {
        claim.state = 'not_published';
      }
    });

    expect(await storedSchedule(KEY_PARTS, NOW)).toBeUndefined();
    expect(await readRaw()).toEqual({});
  });

  it('keeps events exactly on both served-range boundaries', async () => {
    // The range is closed, so the first and last day are inside it rather than edge cases to discard.
    await seedRaw(
      schedule({
        servedRange: { from: '2026-03-01', to: '2026-05-30' },
        events: [curbsideEvent('2026-03-01'), curbsideEvent('2026-05-30')],
      }),
    );

    expect((await storedSchedule(KEY_PARTS, NOW))?.events).toHaveLength(2);
  });

  it('evicts an entry served beyond the validity window its own provenance declares', async () => {
    // The requested range is clamped into that window before any request, so an entry claiming to have been
    // served past it describes something that could not have happened.
    await seedRaw(schedule({ servedRange: { from: '2026-03-01', to: '2027-06-30' }, events: [] }));

    expect(await storedSchedule(KEY_PARTS, NOW)).toBeUndefined();
  });

  it('evicts an entry whose served range is inverted', async () => {
    // Every intersection against it is empty, which would render as "no collection scheduled".
    await seedRaw(schedule({ servedRange: { from: '2026-05-30', to: '2026-03-01' }, events: [] }));

    expect(await storedSchedule(KEY_PARTS, NOW)).toBeUndefined();
  });

  it('keeps a fully consistent entry, so the checks reject contradictions rather than everything', async () => {
    await seedRaw(schedule());

    const entry = await storedSchedule(KEY_PARTS, NOW);

    expect(entry).toBeDefined();
    expect(entry?.events).toHaveLength(2);
    expect(entry?.events.every((event) => event.serviceAreaId === OFFICIAL_AREA_ID)).toBe(true);
  });

  it('drops a contradictory entry without touching a consistent sibling', async () => {
    const siblingParts = { ...KEY_PARTS, serviceAreaId: OTHER_AREA };

    await seed({
      [toCacheKey(KEY_PARTS)]: {
        origin: ORIGIN,
        providerId: OFFICIAL_PROVIDER_ID,
        serviceAreaId: OFFICIAL_AREA_ID,
        schedule: schedule({ events: [curbsideEvent('2026-03-10', 'paper', OTHER_AREA)] }),
        storedAt: NOW.toISOString(),
      },
      [toCacheKey(siblingParts)]: {
        origin: ORIGIN,
        providerId: OFFICIAL_PROVIDER_ID,
        serviceAreaId: OTHER_AREA,
        schedule: schedule({ serviceAreaId: OTHER_AREA }),
        storedAt: NOW.toISOString(),
      },
    });

    expect(await storedSchedule(KEY_PARTS, NOW)).toBeUndefined();
    expect(await storedSchedule(siblingParts, NOW)).toBeDefined();
    expect(Object.keys(await readRaw())).toEqual([toCacheKey(siblingParts)]);
  });
});

/**
 * A persisted entry has to be official municipal data, checked independently of the boundary that accepted it.
 *
 * The transport now refuses a demo provider and any event that is not `municipal_ics`, but a record on disk may
 * have been written by a build that did not — or altered since. A cached demo or hand-entered event is the most
 * damaging thing this extension could present: it appears under the operator's name, with their attribution, and
 * a reminder built from it tells someone to act on a date nobody published.
 */
describe('a persisted entry that is not official municipal data', () => {
  /** Writes a raw record directly, bypassing the store, as an older build's leftovers would appear. */
  const seedRaw = async (schedulePayload: unknown): Promise<void> => {
    await seed({
      [toCacheKey(KEY_PARTS)]: {
        origin: ORIGIN,
        providerId: OFFICIAL_PROVIDER_ID,
        serviceAreaId: OFFICIAL_AREA_ID,
        schedule: schedulePayload,
        storedAt: NOW.toISOString(),
      },
    });
  };

  /** A curbside event whose source is under test. */
  const eventFrom = (source: string) => ({
    ...curbsideEvent('2026-03-10'),
    source,
  });

  it('evicts an entry whose only event is demo data', async () => {
    await seedRaw({ ...schedule({ events: [] }), events: [eventFrom('demo')] });

    expect(await storedSchedule(KEY_PARTS, NOW)).toBeUndefined();
    expect(await readRaw()).toEqual({});
  });

  it('evicts an entry whose only event was entered by a person', async () => {
    await seedRaw({ ...schedule({ events: [] }), events: [eventFrom('user_rule')] });

    expect(await storedSchedule(KEY_PARTS, NOW)).toBeUndefined();
  });

  it('evicts the whole entry when one event among municipal ones is not official', async () => {
    // Not filtered: the remainder would be presented as the complete official schedule for the served range.
    await seedRaw({
      ...schedule({ events: [] }),
      events: [curbsideEvent('2026-03-10'), eventFrom('demo'), curbsideEvent('2026-03-24', 'bio')],
    });

    expect(await storedSchedule(KEY_PARTS, NOW)).toBeUndefined();
    expect(await readRaw()).toEqual({});
  });

  it('keeps an entry whose every event is municipal, so the check rejects contradictions rather than everything', async () => {
    await seedRaw(schedule());

    const entry = await storedSchedule(KEY_PARTS, NOW);

    expect(entry).toBeDefined();
    expect(entry?.events.every((event) => event.source === 'municipal_ics')).toBe(true);
  });

  it('evicts an entry holding an inverted drop-off window', async () => {
    // The domain refuses an inverted window by throwing, and the adapter runs during rendering and inside the
    // alarm handler — so it has to be refused here, on the way out of storage.
    const inverted = {
      ...mobileDropOffEvent('2026-03-21'),
      timing: {
        kind: 'time_window' as const,
        startsAt: '2026-03-21T12:00:00Z',
        endsAt: '2026-03-21T10:00:00Z',
        timeZone: 'Europe/Berlin',
      },
    };

    await seedRaw({ ...schedule({ events: [] }), events: [inverted] });

    expect(await storedSchedule(KEY_PARTS, NOW)).toBeUndefined();
  });

  it('keeps an entry whose drop-off window ends exactly when it starts', async () => {
    // Inclusive, matching the domain: a zero-length window stays representable.
    const zeroLength = {
      ...mobileDropOffEvent('2026-03-21'),
      timing: {
        kind: 'time_window' as const,
        startsAt: '2026-03-21T10:00:00Z',
        endsAt: '2026-03-21T10:00:00Z',
        timeZone: 'Europe/Berlin',
      },
    };

    await seedRaw({ ...schedule({ events: [] }), events: [zeroLength] });

    expect(await storedSchedule(KEY_PARTS, NOW)).toBeDefined();
  });
});

/**
 * A persisted entry carrying an unusable link or a contradictory window is evicted.
 *
 * Both are checked independently of the HTTP boundary that first accepted the response, because a record on disk
 * may have been written by a build with weaker validation — and the link is rendered as an `href` while the window
 * is what every range derivation depends on.
 */
describe('a persisted entry whose provenance cannot be trusted', () => {
  const seedRaw = async (provenanceOverrides: Record<string, unknown>): Promise<void> => {
    const base = schedule();

    await seed({
      [toCacheKey(KEY_PARTS)]: {
        origin: ORIGIN,
        providerId: OFFICIAL_PROVIDER_ID,
        serviceAreaId: OFFICIAL_AREA_ID,
        schedule: { ...base, provenance: { ...base.provenance, ...provenanceOverrides } },
        storedAt: NOW.toISOString(),
      },
    });
  };

  it.each([
    ['a javascript: link', 'javascript:alert(1)'],
    ['a data: link', 'data:text/html,<script>alert(1)</script>'],
    ['a file: link', 'file:///etc/passwd'],
    ['an ftp: link', 'ftp://servicebetrieb.koblenz.de/'],
    ['a blob: link', 'blob:https://servicebetrieb.koblenz.de/1'],
    ['a credential-bearing link', 'https://user:secret@servicebetrieb.koblenz.de/'],
    ['a malformed link', 'not a url'],
  ])('evicts an entry carrying %s', async (_reason, landingPageUrl) => {
    await seedRaw({ landingPageUrl });

    expect(await storedSchedule(KEY_PARTS, NOW)).toBeUndefined();
    expect(await readRaw()).toEqual({});
  });

  it('keeps an entry whose link is an ordinary https address', async () => {
    await seedRaw({ landingPageUrl: 'https://servicebetrieb.koblenz.de/termine' });

    expect(await storedSchedule(KEY_PARTS, NOW)).toBeDefined();
  });

  it('evicts an entry whose declared validity window is inverted', async () => {
    // Every intersection against it would be empty, which reads as the source publishing nothing.
    await seedRaw({ validity: { from: '2026-12-31', to: '2026-01-01' } });

    expect(await storedSchedule(KEY_PARTS, NOW)).toBeUndefined();
  });

  it('evicts an entry whose served range reaches beyond its declared window', async () => {
    // The default fixture serves 2026-03-01..2026-05-30, so a window ending in April contradicts it.
    await seedRaw({ validity: { from: '2026-01-01', to: '2026-04-30' } });

    expect(await storedSchedule(KEY_PARTS, NOW)).toBeUndefined();
  });

  it('keeps an entry whose served range sits exactly on its window boundaries', async () => {
    await seedRaw({ validity: { from: '2026-03-01', to: '2026-05-30' } });

    expect(await storedSchedule(KEY_PARTS, NOW)).toBeDefined();
  });
});

/**
 * An entry cannot have been stored later than the moment it is read.
 *
 * The age was computed as `now - storedAt` and compared only against the upper bound, so a future timestamp gave a
 * *negative* age and passed as comfortably fresh. The stamp comes from the client's own clock, so a device that
 * was running ahead when the entry was written and has since been corrected leaves exactly that — and the entry
 * would then survive the whole retention window plus however far ahead the clock had been.
 *
 * The clock is injected throughout, so none of this depends on the machine running the test.
 */
describe('an entry whose stored time is in the future', () => {
  /** Writes a raw record with a chosen `storedAt`, bypassing the write path's own clock. */
  const seedStoredAt = async (storedAt: Date): Promise<void> => {
    await seed({
      [toCacheKey(KEY_PARTS)]: {
        origin: ORIGIN,
        providerId: OFFICIAL_PROVIDER_ID,
        serviceAreaId: OFFICIAL_AREA_ID,
        schedule: schedule(),
        storedAt: storedAt.toISOString(),
      },
    });
  };

  it('accepts a timestamp exactly equal to now', async () => {
    // Stored this instant, which is the freshest an entry can be — so the future check is strict.
    await seedStoredAt(NOW);

    expect(await storedSchedule(KEY_PARTS, NOW)).toBeDefined();
  });

  // Changed expectation (revision 6): a stamp outside retention in either direction expires the witness, which keeps its
  // retrievals and nothing it stated (see "retention"), rather than evicting the record.
  it('presents nothing for a timestamp one millisecond in the future, keeping no statement of it', async () => {
    await seedStoredAt(new Date(NOW.getTime() + 1));

    expect(await storedSchedule(KEY_PARTS, NOW)).toBeUndefined();
    expect(statementsOnDisk(await readRaw())).toEqual({ provenance: 0, events: 0 });
  });

  it('evicts a timestamp far in the future', async () => {
    await seedStoredAt(daysLater(365));

    expect(await storedSchedule(KEY_PARTS, NOW)).toBeUndefined();
  });

  it('evicts an entry once the clock is moved backwards after it was stored', async () => {
    // The real sequence: the device wrote the entry while its clock was ahead, then the clock was corrected.
    await seedSchedule({ ...KEY_PARTS, schedule: schedule(), now: daysLater(3) });

    expect(await storedSchedule(KEY_PARTS, daysLater(3))).toBeDefined();
    expect(await storedSchedule(KEY_PARTS, NOW)).toBeUndefined();
  });

  it('does not let a future entry block a later valid write', async () => {
    await seedStoredAt(daysLater(10));

    expect((await seedSchedule({ ...KEY_PARTS, schedule: schedule(), now: NOW })).kind).toBe(
      'recorded',
    );

    const entry = await storedSchedule(KEY_PARTS, NOW);

    expect(entry?.storedAt).toBe(NOW.toISOString());
  });

  it('restores nothing for a future entry, so nothing can be displayed or reminded about', async () => {
    await seedStoredAt(daysLater(1));

    // The one read every surface and the reminder go through.
    expect(await storedSchedule(KEY_PARTS, NOW)).toBeUndefined();
  });

  it('keeps an ordinary entry inside the retention window', async () => {
    // The mirror image, so the checks above cannot pass by everything being evicted.
    await seedSchedule({ ...KEY_PARTS, schedule: schedule(), now: NOW });

    expect(await storedSchedule(KEY_PARTS, daysLater(6))).toBeDefined();
  });

  it('keeps an entry exactly at the retention boundary and evicts one past it', async () => {
    await seedSchedule({ ...KEY_PARTS, schedule: schedule(), now: NOW });

    // Inclusive at the upper bound, unchanged by the future check.
    expect(await storedSchedule(KEY_PARTS, daysLater(CACHE_RETENTION_DAYS))).toBeDefined();

    await seedSchedule({ ...KEY_PARTS, schedule: schedule(), now: NOW });

    expect(
      await storedSchedule(KEY_PARTS, new Date(daysLater(CACHE_RETENTION_DAYS).getTime() + 1)),
    ).toBeUndefined();
  });
});

/**
 * A place name that is not canonical makes a persisted entry unusable.
 *
 * The cache validates with the message contract's payload schema, which reuses the domain's location rule, so an
 * entry carrying an untrimmed name fails validation exactly as a live response does. It matters because storage
 * outlives the build that wrote it: an entry written before the rule existed must be evicted rather than restored
 * for ever, and never silently trimmed into something the domain would then accept.
 */
describe('a persisted entry whose drop-off location is not canonical', () => {
  const seedWithLocationName = async (name: string): Promise<void> => {
    const entry = {
      origin: ORIGIN,
      providerId: OFFICIAL_PROVIDER_ID,
      serviceAreaId: OFFICIAL_AREA_ID,
      schedule: schedule({ events: [{ ...mobileDropOffEvent('2026-03-10'), location: { name } }] }),
      storedAt: NOW.toISOString(),
    };

    await seed({ [toCacheKey(entry)]: entry });
  };

  it.each([
    ['leading whitespace', ' Rizzastraße'],
    ['trailing whitespace', 'Rizzastraße '],
    ['whitespace at both ends', ' Rizzastraße '],
    ['nothing but whitespace', '   '],
    ['nothing at all', ''],
  ])('is never restored, for %s', async (_reason, name) => {
    await seedWithLocationName(name);

    expect(await storedSchedule(KEY_PARTS, NOW)).toBeUndefined();
  });

  it('is evicted rather than left to be rejected again on every read', async () => {
    // Eviction on read is what bounds the store. An entry that failed validation but stayed would be re-parsed
    // and re-rejected for as long as it sat there.
    await seedWithLocationName(' Rizzastraße ');

    await storedSchedule(KEY_PARTS, NOW);

    expect(await readRaw()).toEqual({});
  });

  it('is not trimmed into something acceptable', async () => {
    // The failure mode a normalizing validator would produce: a place quietly filed under a second spelling.
    await seedWithLocationName(' Rizzastraße ');

    const restored = await storedSchedule(KEY_PARTS, NOW);

    expect(restored).toBeUndefined();
    expect(JSON.stringify(await readRaw())).not.toContain('Rizzastraße');
  });

  it('leaves a canonical drop-off entry perfectly usable', async () => {
    // The counterweight: the rule refuses the wrong spellings without refusing drop-offs.
    await seedWithLocationName('Rizzastraße Ecke Südallee');

    const restored = await storedSchedule(KEY_PARTS, NOW);

    expect(restored).toBeDefined();
    expect(JSON.stringify(restored)).toContain('Rizzastraße Ecke Südallee');
  });
});

/**
 * A persisted entry whose events contradict its own coverage declaration is withheld.
 *
 * The transport boundary refuses such a response now, but storage outlives the build that wrote it: an entry
 * persisted before that check existed comes back through this schema on every read, and it is the last remaining
 * path by which a collection the source disclaims could reach the dashboard or a reminder.
 */
describe('a persisted entry whose events contradict its coverage', () => {
  const seedWithCoverage = async (coverage: string[]): Promise<void> => {
    const stored = schedule({ events: [curbsideEvent('2026-03-10', 'paper')] });
    const entry = {
      origin: ORIGIN,
      providerId: OFFICIAL_PROVIDER_ID,
      serviceAreaId: OFFICIAL_AREA_ID,
      schedule: {
        ...stored,
        provenance: {
          ...stored.provenance,
          coverage,
          collectionModes: coverage.map((wasteType) => ({ wasteType, modes: ['curbside'] })),
        },
      },
      storedAt: NOW.toISOString(),
    };

    await seed({ [toCacheKey(entry)]: entry });
  };

  it('is never restored', async () => {
    await seedWithCoverage(['bio']);

    expect(await storedSchedule(KEY_PARTS, NOW)).toBeUndefined();
  });

  it('is evicted rather than re-rejected on every read', async () => {
    await seedWithCoverage(['bio']);

    await storedSchedule(KEY_PARTS, NOW);

    expect(await readRaw()).toEqual({});
  });

  it('is restored normally when its coverage does declare the type', async () => {
    // The counterweight: the rule withholds a contradiction, not every entry.
    await seedWithCoverage(['paper', 'bio']);

    expect(await storedSchedule(KEY_PARTS, NOW)).toBeDefined();
  });
});

/**
 * Two schedules for one area, ordered calendar by calendar, and what is stored when one arrives. Each row is worked out
 * by hand from the evidence and the collections the two name; nothing is derived from the function under test.
 *
 * Revision 3 of Phase 3 replaced `orderSchedules` (closure review of revision 2, finding 3). Changed expectations,
 * each a row below: a calendar one side lacks now counts as older than any retrieval, so "newer while naming fewer
 * calendars" and "no calendar in common" are incomparable rather than newer, and are decided by comparing what they
 * say; and what revision 2 answered with a merged consensus or by keeping the stored entry is now a recorded dispute.
 */
