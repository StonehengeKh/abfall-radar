import { storage } from 'wxt/utils/storage';
import { z } from 'zod';
import { SchedulePayloadSchema } from '@/src/messaging/contract';
import { type CacheKeyParts, toCacheKey } from './cache-key';
import {
  expire,
  isWellFormed,
  join,
  type Knowledge,
  KnowledgeSchema,
  observe,
  repairSpillovers,
  retainWindow,
  type ScheduleAnswer,
} from './schedule-knowledge';
import {
  emptyGuard,
  type Guard,
  guardKeyOf,
  readGuard,
  UNREADABLE_GUARD,
  withComponent,
  writeGuard,
} from './schedule-tombstone';
import { registerWorkerMemory } from './worker-memory';

export {
  CACHE_RETENTION_DAYS,
  CACHE_RETENTION_MS,
  type CacheKeyParts,
  toCacheKey,
} from './cache-key';
export type { Knowledge, ScheduleAnswer } from './schedule-knowledge';

/**
 * One worker, one serialized read/decide/write operation. The ordinary commit is
 * one record write. A guard may hold an uncommitted decision, a withdrawal or
 * both. Resolve the pair identically on restore and refresh. Neither item is
 * assumed to be atomic with its sibling or with in-memory state.
 */
const RECORD_PREFIX = 'local:schedule-cache:' as const;

/** The released whole-map items. Never read — their entries cannot be ordered — and removed once per worker. */
const LEGACY_KEYS = ['local:schedule-cache', 'local:schedule-tombstones'] as const;

const IdentitySchema = {
  version: z.literal(4),
  origin: z.string().min(1),
  providerId: z.string().min(1),
  serviceAreaId: z.string().min(1),
};

/** Strict, like every persisted schema: an unexpected member is a defect, not a newer contract. */
export const ScheduleRecordSchema = z.union([
  z.strictObject({
    ...IdentitySchema,
    /** The withdrawal this history began after; absent for an area whose guard never withdrew it. */
    barrier: z.string().min(1).optional(),
    replaces: z.string().min(1).optional(),
    detached: z.literal(true).optional(),
    knowledge: KnowledgeSchema,
  }),
  z.strictObject({
    ...IdentitySchema,
    /** Withdrawn by the withdrawal with this identity. */
    withdrawn: z.string().min(1),
    floor: KnowledgeSchema.optional(),
  }),
]);

export type ScheduleRecord = z.infer<typeof ScheduleRecordSchema>;

export const recordKeyOf = (parts: CacheKeyParts): `local:${string}` =>
  `${RECORD_PREFIX}${toCacheKey(parts)}`;

/** What the record says, once parsed and checked: nothing, a withdrawal, or a history. `invalid` is read as nothing. */
type RecordView =
  | { readonly kind: 'absent' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'withdrawn'; readonly id: string; readonly floor?: Knowledge }
  | {
      readonly kind: 'history';
      readonly detached?: true;
      readonly replaces?: string;
      readonly barrier?: string;
      readonly knowledge: Knowledge;
    };

/**
 * Whether a history's contents agree with its identity and with what each witness declared. Persisted storage is
 * untrusted; a contradiction drops the whole record, because repairing it would mean inventing which half was right.
 */
const isSelfConsistent = (parts: CacheKeyParts, knowledge: Knowledge): boolean =>
  isWellFormed(knowledge) &&
  knowledge.days.every((day) =>
    day.claims.every((claim) => {
      const witness = knowledge.witnesses[claim.witness];

      if (witness === undefined || witness.provenance === undefined) {
        // Opaque and expired witnesses state nothing; `isWellFormed` holds them to withheld claims.
        return claim.events.length === 0;
      }

      const { validity } = witness.provenance;

      return (
        day.date >= validity.from &&
        day.date <= validity.to &&
        claim.events.every(
          (event) =>
            event.serviceAreaId === parts.serviceAreaId &&
            // Official municipal data only, checked independently of the boundary that first accepted it.
            event.source === 'municipal_ics',
        ) &&
        // The same schedule rules the message boundary applies: declared types and modes, product policy, windows.
        SchedulePayloadSchema.safeParse({
          events: claim.events,
          provenance: witness.provenance,
          servedRange: validity,
          evidence: witness.evidence,
        }).success
      );
    }),
  );

/** The record, parsed. Rejects when storage refuses the read; a record that does not hold up is `invalid`. */
const readRecord = async (parts: CacheKeyParts): Promise<RecordView> => {
  // A plain read: a defined item would add a read of its own on first use, outside the caller's retry.
  const raw = await storage.getItem<unknown>(recordKeyOf(parts));

  if (raw === null) {
    return { kind: 'absent' };
  }

  const parsed = ScheduleRecordSchema.safeParse(raw);

  if (
    !parsed.success ||
    parsed.data.origin !== parts.origin ||
    parsed.data.providerId !== parts.providerId ||
    parsed.data.serviceAreaId !== parts.serviceAreaId
  ) {
    return { kind: 'invalid' };
  }

  if ('withdrawn' in parsed.data) {
    const { withdrawn: id, floor } = parsed.data;
    return {
      kind: 'withdrawn',
      id,
      ...(floor && isWellFormed(floor) && floor.witnesses.every((w) => w.opaque) ? { floor } : {}),
    };
  }

  return isSelfConsistent(parts, parsed.data.knowledge)
    ? {
        kind: 'history',
        ...(parsed.data.detached ? { detached: true as const } : {}),
        ...(parsed.data.replaces === undefined ? {} : { replaces: parsed.data.replaces }),
        ...(parsed.data.barrier === undefined ? {} : { barrier: parsed.data.barrier }),
        knowledge: parsed.data.knowledge,
      }
    : { kind: 'invalid' };
};

/** Removes a record that does not hold up, so it is not parsed again on every read. Harmless to fail: it is ignored. */
const evictInvalid = async (parts: CacheKeyParts, record: RecordView): Promise<void> => {
  if (record.kind !== 'invalid') {
    return;
  }

  try {
    await storage.removeItem(recordKeyOf(parts));
  } catch {
    // Ignored either way.
  }
};

const historyRecord = (
  parts: CacheKeyParts,
  barrier: string | undefined,
  knowledge: Knowledge,
): ScheduleRecord => ({
  version: 4,
  origin: parts.origin,
  providerId: parts.providerId,
  serviceAreaId: parts.serviceAreaId,
  ...(barrier === undefined ? {} : { barrier }),
  knowledge,
});

/**
 * Writes a history. Answers whether storage accepted it. Knowledge is never emptied by combining — a witness goes only
 * when another remains — so `undefined` means there was nothing to write, and nothing is.
 */
const writeHistory = async (
  parts: CacheKeyParts,
  barrier: string | undefined,
  knowledge: Knowledge | undefined,
  replaces?: string,
  detached = false,
): Promise<boolean> => {
  if (knowledge === undefined) {
    return true;
  }

  try {
    await storage.setItem(recordKeyOf(parts), {
      ...historyRecord(parts, barrier, knowledge),
      ...(detached ? { detached: true } : {}),
      ...(replaces !== undefined && replaces !== barrier ? { replaces } : {}),
    });

    return true;
  } catch {
    return false;
  }
};

const withdrawnRecord = (parts: CacheKeyParts, id: string): ScheduleRecord => ({
  version: 4,
  origin: parts.origin,
  providerId: parts.providerId,
  serviceAreaId: parts.serviceAreaId,
  withdrawn: id,
});

/** One read with a single bounded retry: a transient refusal costs one more attempt, a persistent one is reported. */
const attempt = async <Value>(
  read: () => Promise<Value>,
): Promise<{ readonly ok: true; readonly value: Value } | { readonly ok: false }> => {
  for (let tries = 0; tries < 2; tries += 1) {
    try {
      return { ok: true, value: await read() };
    } catch {
      // Tried once more, then reported.
    }
  }

  return { ok: false };
};

/**
 * Serializes every operation of the store. The tail is kept non-rejecting, so one failed operation cannot block every
 * later one.
 */
let tail: Promise<void> = Promise.resolve();

const serialize = <Result>(operation: () => Promise<Result>): Promise<Result> => {
  const result = tail.then(operation);

  tail = result.then(
    () => undefined,
    () => undefined,
  );

  return result;
};

/** Knowledge this worker decided and the record does not hold, by key: real, and of the area's current history. */
const pending = new Map<string, Knowledge>();

// At most the last expanded foreground view, for equal-version checks on
// the next page. Never a source for restores or alarms. Only a disagreement
// can make a transient date relevant to durable storage.
let expansion: { key: string; knowledge: Knowledge } | undefined;

/**
 * Areas this worker withdrew and has not recovered durably, with the withdrawal's identity. Set synchronously when a
 * withdrawal begins, so nothing started afterwards can present the area.
 */
const withdrawnHere = new Map<string, string>();

/** This worker's identity in the guards it writes. A restarted worker is another writer. */
let writer = crypto.randomUUID();

/** Whether this worker has removed the released whole-map items yet. */
let legacyRemoved = false;

/** For tests only: forgets this module's memory, which outlives one test's `fakeBrowser.reset()`. */
export const resetScheduleCacheMemory = (): void => {
  pending.clear();
  expansion = undefined;
  epochs.clear();
  withdrawnHere.clear();
  writer = crypto.randomUUID();
  legacyRemoved = false;
  tail = Promise.resolve();
};

registerWorkerMemory(resetScheduleCacheMemory);

/** Whether this worker withdrew the area and has not recovered it durably. Synchronous. */
export const isWithdrawnHere = (parts: CacheKeyParts): boolean =>
  withdrawnHere.has(toCacheKey(parts));

const removeLegacy = async (): Promise<void> => {
  if (legacyRemoved) {
    return;
  }

  legacyRemoved = true;

  try {
    await storage.removeItems([...LEGACY_KEYS]);
  } catch {
    // Harmless: they are never read.
  }
};

// A withdrawal replaces the epoch synchronously. An old continuation can only
// finish its in-flight write, never populate or clear the new epoch's memory.
const epochs = new Map<string, string>();

const combine = (...values: (Knowledge | undefined)[]) =>
  values.reduce((known, next) => (next === undefined ? known : join(known, next)), undefined);

/** No positive content survives a blind quarantine. Keep ordering evidence even
 * across an immediate restart followed by an older but otherwise valid answer. */
const veto = (value: Knowledge): Knowledge => ({
  ...value,
  witnesses: value.witnesses.map(({ observedAt, evidence }) => ({
    observedAt,
    evidence,
    opaque: true,
  })),
  days: value.days.map(({ date, claims }) => ({
    date,
    claims: claims.map(({ witness, basis }) => ({ witness, basis, state: 'withheld', events: [] })),
  })),
});

/** Admission and recovery use the same test. A guard left behind by a
 * record-only withdrawal is older, even after restart and failed cleanup.
 * Conversely a guard-only withdrawal voids an earlier record. In a split
 * withdrawal neither side can prove the other side's positives. */
const resolveHistory = (key: string, record: RecordView, guard: Guard | undefined, now: Date) => {
  const here = withdrawnHere.get(key);
  // A complete commit names a mismatched barrier it superseded. A
  // subsequent withdrawal has a fresh identity and can never match it.
  const ignored =
    record.kind === 'history' &&
    record.replaces !== undefined &&
    record.replaces === guard?.withdrawal?.id;
  const marker = ignored ? undefined : guard?.withdrawal?.id;
  const recorded =
    record.kind === 'history'
      ? record.barrier
      : record.kind === 'withdrawn'
        ? record.id
        : undefined;
  // Name the original, unwithdrawn lineage too. Otherwise a guard-only
  // recovery cannot prove that it replaced a record without a barrier.
  const parent = record.kind === 'history' ? (recorded ?? 'original') : recorded;
  const guardReplacedRecord = guard?.replaces !== undefined && guard.replaces === parent;
  const barrier =
    here ??
    (record.kind === 'withdrawn' && !guardReplacedRecord ? record.id : (marker ?? recorded));
  const history =
    record.kind === 'history' && record.barrier === barrier && marker !== UNREADABLE_GUARD;
  const linked =
    !ignored &&
    marker === barrier &&
    marker !== UNREADABLE_GUARD &&
    (record.kind === 'absent' || recorded === barrier || guardReplacedRecord);
  const components = linked
    ? combine(...(guard?.components ?? []).map((c) => c.knowledge))
    : undefined;
  const withdrawn =
    here !== undefined || (!history && barrier !== undefined && components === undefined);
  // Combine linked decisions before retention can erase one side of an identity conflict.
  const disk = combine(
    history ? record.knowledge : undefined,
    components,
    record.kind === 'withdrawn' ? record.floor : undefined,
    ignored ? undefined : guard?.floor,
    // A one-sided quarantine can leave earlier, stronger decisions on
    // the opposite side. They can still veto, never grant permission.
    guard?.floor && !history && record.kind === 'history' ? veto(record.knowledge) : undefined,
    record.kind === 'withdrawn' && record.floor && !linked
      ? combine(...(guard?.components ?? []).map((c) => veto(c.knowledge)))
      : undefined,
    // If a write to the only readable item raced a split withdrawal,
    // it may contain a newer cancellation. Never import unlinked positives.
    !linked && guard?.detached
      ? combine(...guard.components.map((c) => veto(c.knowledge)))
      : undefined,
    !history && record.kind === 'history' && record.detached ? veto(record.knowledge) : undefined,
  );
  const knowledge = expire(combine(disk, pending.get(key)), now);
  return {
    barrier,
    parent,
    knowledge,
    withdrawn,
    recovering: here !== undefined || (!history && barrier !== undefined),
    dirty: pending.has(key) || guard !== undefined || knowledge !== disk,
  };
};

const clearGuard = async (parts: CacheKeyParts, guard: Guard | undefined) => {
  if (!guard) return;
  try {
    await writeGuard(parts, undefined);
  } catch {
    // An unremoved guard is still subject to the same linkage check.
  }
};

const saveGuard = async (parts: CacheKeyParts, guard: Guard): Promise<boolean> => {
  try {
    await writeGuard(parts, guard);
    return true;
  } catch {
    return false;
  }
};

/** Preserve a readable side. Only if neither side can take a safe merge
 * write a blind withdrawal with a negative ordering floor. */
const protectUnreadable = async (
  parts: CacheKeyParts,
  record: RecordView | undefined,
  guard: Guard | undefined,
  known: Knowledge,
  now: Date,
  current: () => boolean,
) => {
  const key = toCacheKey(parts);
  const here = withdrawnHere.get(key);
  if (record) {
    const barrier =
      here ??
      (record.kind === 'history'
        ? record.barrier
        : record.kind === 'withdrawn'
          ? record.id
          : undefined);
    const base =
      record.kind === 'history' && record.barrier === barrier
        ? record.knowledge
        : record.kind === 'withdrawn'
          ? record.floor
          : undefined;
    if (
      await writeHistory(
        parts,
        barrier,
        combine(expire(base, now), known),
        record.kind === 'history' ? record.replaces : undefined,
        true,
      )
    )
      return;
  } else if (guard) {
    const own = guard.components.find((c) => c.writer === writer);
    const next = withComponent(guard, writer, combine(own?.knowledge, known) ?? known, (values) =>
      combine(...values),
    );
    if (await saveGuard(parts, { ...next, detached: true })) return;
  }
  if (!current()) return;
  const id = crypto.randomUUID();
  const floor = veto(
    combine(
      known,
      record?.kind === 'history'
        ? record.knowledge
        : record?.kind === 'withdrawn'
          ? record.floor
          : undefined,
      guard?.floor,
      ...(guard?.components ?? []).map((c) => c.knowledge),
    ) ?? known,
  );
  if (expansion?.key === key) expansion = undefined;
  withdrawnHere.set(key, id);
  pending.set(key, floor);
  await persistWithdrawal(parts, id, floor);
};

/** What is known about one area right now, combined from its record, its guard and this worker's memory. */
export type AreaState =
  | { readonly kind: 'present'; readonly knowledge?: Knowledge }
  | { readonly kind: 'withdrawn' };

/** What a read of one area answers. `unknown`: something needed could not be read, so nothing may be presented. */
export type ScheduleRead = AreaState | { readonly kind: 'unknown' };

const readPair = async (parts: CacheKeyParts) => {
  await removeLegacy();
  const record = await attempt(() => readRecord(parts));
  const guard = await attempt(() => readGuard(parts, (k) => isSelfConsistent(parts, k)));
  return { record, guard };
};

const readHeld = async (parts: CacheKeyParts, now: Date): Promise<ScheduleRead> => {
  const key = toCacheKey(parts);
  if (withdrawnHere.has(key)) return { kind: 'withdrawn' };
  const epoch = epochs.get(key);
  const { record, guard } = await readPair(parts);
  if (!guard.ok || !record.ok) return { kind: 'unknown' };
  await evictInvalid(parts, record.value);
  const view = resolveHistory(key, record.value, guard.value, now);
  if (view.withdrawn || epochs.get(key) !== epoch) return { kind: 'withdrawn' };
  const { knowledge, barrier } = view;
  if (
    knowledge &&
    view.dirty &&
    (await writeHistory(parts, barrier, knowledge, guard.value?.withdrawal?.id)) &&
    epochs.get(key) === epoch
  ) {
    pending.delete(key);
    await clearGuard(parts, guard.value);
  }
  if (epochs.get(key) !== epoch) return { kind: 'withdrawn' };
  return knowledge ? { kind: 'present', knowledge } : { kind: 'present' };
};

/** Reads one area's state. */
export const readSchedule = (parts: CacheKeyParts, now: Date): Promise<ScheduleRead> =>
  serialize(() => readHeld(parts, now));

/** Reads one area's state from inside `holdingCache`, where `readSchedule` would wait for the caller itself. */
export type HeldScheduleReader = (parts: CacheKeyParts, now: Date) => Promise<ScheduleRead>;

/**
 * Runs `task` while no other operation of this worker can change the store, with a reader that does not wait for
 * itself. The reminder reads the day it reminds about, re-reads the settings and creates the notification inside one
 * hold. Keep the task short: every store operation waits for it.
 */
export const holdingCache = <Result>(
  task: (read: HeldScheduleReader) => Promise<Result>,
): Promise<Result> => serialize(() => task(readHeld));

export type RecordResult =
  /** A withdrawal of the area began after the answer was requested: it may not be recorded or delivered. */
  | { readonly kind: 'superseded' }
  /** Storage could not be read; the answer is kept in memory and guarded where it could be, and nothing is presented. */
  | { readonly kind: 'unreadable' }
  | {
      readonly kind: 'recorded';
      readonly knowledge?: Knowledge;
      /** Whether the record accepted the write. Only a durable answer may be delivered, or recover a withdrawal. */
      readonly durable: boolean;
      /** Whether the area was withdrawn when the answer was combined: this answer started its new history. */
      readonly recovered: boolean;
    };

export interface RecordAnswerInput extends CacheKeyParts {
  /** Browsing can answer a larger range than reminders need offline. */
  readonly retainThrough?: string;
  readonly answer: ScheduleAnswer;
  readonly now: Date;
  /**
   * Asked inside the hold, before anything is combined and again after storage was read: `false` once a withdrawal of
   * the area began after the answer was requested. Defaults to always current.
   */
  readonly isCurrent?: () => boolean;
}

/**
 * Combines a validated answer into what is known about its area, inside the store's hold, and persists the result.
 * Only an answer that passed transport validation reaches here.
 */
export const recordAnswer = (input: RecordAnswerInput): Promise<RecordResult> => {
  const { origin, providerId, serviceAreaId, now } = input;
  const parts = { origin, providerId, serviceAreaId };
  const key = toCacheKey(parts);
  const epoch = epochs.get(key);
  const current = () => epochs.get(key) === epoch && (input.isCurrent?.() ?? true);
  return serialize(async (): Promise<RecordResult> => {
    if (!current()) return { kind: 'superseded' };
    const { record, guard } = await readPair(parts);
    if (!current()) return { kind: 'superseded' };
    const answer = observe(input.answer, now);
    const previousPage =
      input.retainThrough !== undefined && expansion?.key === key
        ? expire(expansion.knowledge, now)
        : undefined;
    const observed = combine(previousPage, answer) ?? answer;
    if (!record.ok || !guard.ok) {
      const known = combine(expire(pending.get(key), now), observed) ?? observed;
      pending.set(key, known);
      await protectUnreadable(
        parts,
        record.ok ? record.value : undefined,
        guard.ok ? (guard.value ?? emptyGuard(parts)) : undefined,
        known,
        now,
        current,
      );
      return current() ? { kind: 'unreadable' } : { kind: 'superseded' };
    }
    const view = resolveHistory(key, record.value, guard.value, now);
    const checked = repairSpillovers(view.knowledge, input.answer, observed);
    const knowledge = combine(view.knowledge, checked) ?? checked;
    // Keep the version vector and every contested date. Only affirmative browsing
    // rows outside the ordinary reminder window are transient.
    const retained =
      input.retainThrough === undefined ? knowledge : retainWindow(knowledge, input.retainThrough);
    const durable = await writeHistory(parts, view.barrier, retained, guard.value?.withdrawal?.id);
    if (!current()) return { kind: 'superseded' };
    if (durable) {
      if (input.retainThrough !== undefined) expansion = { key, knowledge };
      withdrawnHere.delete(key);
      pending.delete(key);
      await clearGuard(parts, guard.value);
    } else {
      // Keep the entire joined decision, including any cross-date veto. One
      // component suffices when both reads succeeded.
      pending.set(key, knowledge);
      await saveGuard(parts, {
        ...emptyGuard(parts),
        ...(view.barrier === undefined ? {} : { withdrawal: { id: view.barrier } }),
        ...(view.parent !== undefined && view.barrier !== undefined && view.parent !== view.barrier
          ? { replaces: view.parent }
          : {}),
        components: [{ writer, knowledge }],
      });
    }
    return current()
      ? { kind: 'recorded', knowledge, durable, recovered: view.recovering }
      : { kind: 'superseded' };
  });
};

/**
 * Withdraws one area: this worker presents nothing for it from now on, synchronously; then, inside the hold, a fresh
 * withdrawal identity is written to the record and to the guard — blind, so no unreadable item can stop it. Either
 * write alone withdraws the area for a restarted worker: the record by saying so, the guard by voiding any record that
 * does not carry the identity as its barrier.
 *
 * Best-effort on disk, never on memory: answers whether both writes were accepted, and the caller carries on either way.
 */
export const withdrawSchedule = (parts: CacheKeyParts, _now: Date): Promise<boolean> => {
  const key = toCacheKey(parts);
  const id = crypto.randomUUID();

  // Before anything is awaited: nothing this worker starts from here on presents the area or keeps its old decisions.
  epochs.set(key, id);
  if (expansion?.key === key) expansion = undefined;
  withdrawnHere.set(key, id);
  pending.delete(key);

  return serialize(async () => {
    await removeLegacy();

    pending.delete(key);
    return persistWithdrawal(parts, id);
  });
};

const persistWithdrawal = async (parts: CacheKeyParts, id: string, floor?: Knowledge) => {
  const protection = floor === undefined ? {} : { floor };
  const record = { ...withdrawnRecord(parts, id), ...protection };
  const guard: Guard = { ...emptyGuard(parts), ...protection, withdrawal: { id } };

  try {
    await storage.setItems([
      { key: recordKeyOf(parts), value: record },
      { key: guardKeyOf(parts), value: guard },
    ]);

    return true;
  } catch {
    // Each on its own, so one refused item does not cost the other.
  }

  let recorded = true;
  let guarded = true;

  try {
    await storage.setItem(recordKeyOf(parts), record);
  } catch {
    recorded = false;
  }

  try {
    await writeGuard(parts, guard);
  } catch {
    guarded = false;
  }

  return recorded && guarded;
};
