import { SourceRevisionSchema } from '@abfall-radar/api-client';
import { compareTimestamps, sameRecord } from '@abfall-radar/domain';
import {
  browsingCoverageOf,
  type CoveragePeriod,
  precedesRevision,
  revisionVetoes,
  type SourceRevision,
  servedCoverageOf,
} from '@abfall-radar/schedule-format';
import { z } from 'zod';
import {
  type CollectionEventPayload,
  CollectionEventPayloadSchema,
  type SchedulePayload,
  type ScheduleProvenance,
  ScheduleProvenanceSchema,
} from '@/src/messaging/contract';
import type { CoverageState } from '@/src/schedule/coverage-periods';
import { CACHE_RETENTION_MS } from './cache-key';

/**
 * What the extension knows about one area's official schedule: the **witnesses** it observed and the **claims** each
 * made about each day. Pure — no storage, no clock of its own — so every rule below is checked on its own
 * (`schedule-knowledge.test.ts`) and every durable, guarded and in-memory copy combines the same way (ADR 0008,
 * revision 8).
 *
 * Snapshot membership is local to one provider process. Preserve the actual basis of each
 * claim, along with area-wide invalidation and any observed source revision vetoes. A
 * covering read still invalidates earlier claims outside its range: UIDs can move across files.
 *
 * Intermediate servers give only per-request evidence and sometimes a per-day basis. A smaller
 * basis can prove a correction but cannot limit which later observations cast doubt on an old date.
 * Incomparable and equal observations must agree before the worker can present a day.
 */
export const MAX_WITNESSES = 8;
// Distinct contradictory content can grow even with just one witness.
export const MAX_KNOWLEDGE_BYTES = 256 * 1024;
const fits = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value)).length <= MAX_KNOWLEDGE_BYTES;

export const EvidenceSchema = z
  .array(z.strictObject({ id: z.string().min(1), retrievedAt: z.iso.datetime() }))
  .min(1)
  .refine((evidence) => new Set(evidence.map((entry) => entry.id)).size === evidence.length, {
    message: 'Each calendar must be named once.',
  });

export type ScheduleEvidence = z.infer<typeof EvidenceSchema>;

/** A run of days whose answers share one basis, by calendar id. */
export interface BasisRun {
  readonly from: string;
  readonly to: string;
  readonly editions: readonly string[];
}

/**
 * One validated answer of the API, as the knowledge records it: every period of the requested range, every event on a
 * read day of it, and — from a server that names it — each day's basis.
 */
export interface ScheduleAnswer {
  readonly provenance: ScheduleProvenance;
  readonly evidence: ScheduleEvidence;
  /** The whole requested range, partitioned in order, exactly as the API stated it. */
  readonly periods: readonly CoveragePeriod[];
  readonly events: readonly CollectionEventPayload[];
  readonly basis?: readonly BasisRun[];
  readonly areaSnapshot?: true;
  readonly revisions?: readonly SourceRevision[];
  readonly spillovers?: readonly CollectionEventPayload[];
}

/**
 * What a claim states about one day: read (`fresh`/`stale`, with the whole of what was published for it), unreadable
 * (`invalid`), not published, or — for an opaque or expired witness — `withheld`: something was known and is not any
 * more. A day the API reported `unavailable` is no claim at all.
 */
const ClaimStateSchema = z.enum([
  'fresh',
  'stale',
  'invalid',
  'not_published',
  'withheld',
  'conflict',
]);

type ClaimState = z.infer<typeof ClaimStateSchema>;

/**
 * A witness. `opaque` marks a compaction or a guard's record of what storage refused (`schedule-cache`); an opaque
 * witness, and a real one past retention, has no provenance and only withheld claims.
 */
export const WitnessSchema = z.strictObject({
  evidence: EvidenceSchema,
  areaSnapshot: z.literal(true).optional(),
  // An older API cannot link an event in a missing file to one in a new file.
  versioned: z.literal(true).optional(),
  // A stale repair uses two real readings and has authority only on this date.
  repairedDay: z.iso.date().optional(),
  provenance: ScheduleProvenanceSchema.optional(),
  /** This client's clock when the witness was last observed. Bounds its retention and orders compaction. */
  observedAt: z.iso.datetime(),
  opaque: z.literal(true).optional(),
});

export type Witness = z.infer<typeof WitnessSchema>;

export const ClaimSchema = z.strictObject({
  /** Index into the knowledge's witnesses. */
  witness: z.number().int().nonnegative(),
  /** The calendars the claimed answer depends on, every one of them read by the witness. */
  basis: z.array(z.string().min(1)).min(1),
  state: ClaimStateSchema,
  /** Every collection on the day for a read state; none otherwise. */
  events: z.array(CollectionEventPayloadSchema),
});

export type Claim = z.infer<typeof ClaimSchema>;

export const DayKnowledgeSchema = z.strictObject({
  date: z.iso.date(),
  claims: z.array(ClaimSchema).min(1),
});

export type DayKnowledge = z.infer<typeof DayKnowledgeSchema>;

/** Strict, like every persisted schema. Structural consistency is checked by `isWellFormed`. */
export const KnowledgeSchema = z.strictObject({
  // Absolute size backstop. No day is usable until a strictly later answer arrives.
  blockedThrough: z.iso.datetime().optional(),
  // Once an independent day clears overflow, other bases still owe the same proof.
  floor: z.iso.datetime().optional(),
  revisions: z.array(SourceRevisionSchema.strict()).optional(),
  witnesses: z.array(WitnessSchema).min(1).max(MAX_WITNESSES),
  days: z.array(DayKnowledgeSchema),
});

export type Knowledge = z.infer<typeof KnowledgeSchema>;

export type EvidenceOrder = 'equal' | 'newer' | 'older' | 'incomparable';

/** `-1`, `0` or `1` for two retrievals at full precision; `undefined` when they cannot be ordered. */
const orderOf = (left: string, right: string): -1 | 0 | 1 | undefined => {
  const order = compareTimestamps(left, right);

  return order.ok ? order.order : undefined;
};

/**
 * How `incoming` relates to `stored` as whole vectors. A calendar one side names and the other does not counts as older
 * than any retrieval on the side that lacks it. Used for the whole-vector questions only — removal and the bound; a
 * claim is ordered by its basis alone.
 */
export const compareEvidence = (
  incoming: ScheduleEvidence,
  stored: ScheduleEvidence,
): EvidenceOrder => {
  const before = new Map(stored.map((edition) => [edition.id, edition.retrievedAt]));
  const after = new Map(incoming.map((edition) => [edition.id, edition.retrievedAt]));
  let newer = false;
  let older = false;

  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const was = before.get(id);
    const is = after.get(id);

    if (was === undefined) {
      newer = true;
    } else if (is === undefined) {
      older = true;
    } else {
      const order = orderOf(is, was);

      if (order === undefined) {
        return 'incomparable';
      }

      newer ||= order === 1;
      older ||= order === -1;
    }
  }

  return newer && older ? 'incomparable' : newer ? 'newer' : older ? 'older' : 'equal';
};

const retrievalOf = (witness: Witness, id: string): string | undefined =>
  witness.evidence.find((edition) => edition.id === id)?.retrievedAt;

/** Whether `v` read calendar `id` strictly later than `w` did. */
const newerOn = (v: Witness, w: Witness, id: string): boolean => {
  const is = retrievalOf(v, id);
  const was = retrievalOf(w, id);

  return is !== undefined && was !== undefined && orderOf(is, was) === 1;
};

/** Whether `v` read calendar `id` no earlier than `w` did. */
const atLeastOn = (v: Witness, w: Witness, id: string): boolean => {
  const is = retrievalOf(v, id);
  const was = retrievalOf(w, id);
  const order = is === undefined || was === undefined ? undefined : orderOf(is, was);

  return order === 0 || order === 1;
};

const advancesBasis = (v: Witness, w: Witness, basis: readonly string[]) =>
  basis.every((id) => atLeastOn(v, w, id)) && basis.some((id) => newerOn(v, w, id));

/** A new coordinate can change lineage, but merely remembering an extra
 * file outside the decision cannot break a tie on the consulted files. */
const advancesSnapshot = (v: Witness, w: Witness, consulted: ReadonlySet<string>): boolean =>
  w.evidence.every((edition) => atLeastOn(v, w, edition.id)) &&
  v.evidence.some(
    ({ id }) =>
      newerOn(v, w, id) ||
      (retrievalOf(w, id) === undefined && (!v.areaSnapshot || consulted.has(id))),
  );

/** Whether witness `v` supersedes a claim of witness `w` over `basis`. */
const supersedes = (
  v: Witness,
  w: Witness,
  basis: readonly string[],
  date: string,
  consulted: ReadonlySet<string>,
): boolean =>
  (!v.repairedDay || (date === v.repairedDay && !w.opaque)) &&
  v.opaque !== true &&
  (w.opaque === true
    ? basis.every((id) => newerOn(v, w, id))
    : advancesBasis(v, w, basis) || advancesSnapshot(v, w, consulted));

/** Everything a declaration states about its source, apart from when and how freshly it was read. */
const declarationOf = (provenance: ScheduleProvenance): string => {
  const {
    retrievedAt: _retrievedAt,
    freshness: _freshness,
    publication: _publication,
    ...declared
  } = provenance;

  return canonical(declared);
};

/** JSON with every object's keys in order: equal values give equal text whatever order they were built in. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, member: unknown) =>
    member !== null && typeof member === 'object' && !Array.isArray(member)
      ? Object.fromEntries(
          Object.entries(member).toSorted(([left], [right]) =>
            left < right ? -1 : left > right ? 1 : 0,
          ),
        )
      : member,
  );

const MILLISECONDS_PER_CALENDAR_DAY = 24 * 60 * 60 * 1000;

export const nextDate = (date: string): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + MILLISECONDS_PER_CALENDAR_DAY)
    .toISOString()
    .slice(0, 10);

const isRead = (state: ClaimState | CoverageState): state is 'fresh' | 'stale' =>
  state === 'fresh' || state === 'stale';

const byId = (left: CollectionEventPayload, right: CollectionEventPayload): number =>
  left.id < right.id ? -1 : left.id > right.id ? 1 : 0;

const byDate = <Dated extends { readonly date: string }>(left: Dated, right: Dated): number =>
  left.date < right.date ? -1 : left.date > right.date ? 1 : 0;

const sortedIds = (ids: Iterable<string>): string[] =>
  [...new Set(ids)].toSorted((left, right) => (left < right ? -1 : left > right ? 1 : 0));

const byCalendar = (evidence: ScheduleEvidence): ScheduleEvidence =>
  evidence
    .map((edition) => ({ id: edition.id, retrievedAt: edition.retrievedAt }))
    .toSorted((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));

/** Whether two claims about one day state the same — ignoring freshness, comparing every member of every record. */
const sameContent = (
  left: Pick<Claim, 'state' | 'events'>,
  right: Pick<Claim, 'state' | 'events'>,
): boolean => {
  if (isRead(left.state) !== isRead(right.state)) {
    return false;
  }

  if (!isRead(left.state) && left.state !== right.state) {
    return false;
  }

  const a = left.events.toSorted(byId);
  const b = right.events.toSorted(byId);

  return a.length === b.length && a.every((event, index) => sameRecord(event, b[index]));
};

/** A total order on witnesses that depends on nothing but their kind, retrievals and declaration. */
const witnessKey = (witness: Witness | undefined): string =>
  witness === undefined
    ? ''
    : JSON.stringify([
        witness.opaque === true,
        witness.repairedDay,
        byCalendar(witness.evidence).map((edition) => [
          edition.id,
          new Date(edition.retrievedAt).toISOString(),
        ]),
        witness.provenance === undefined ? null : declarationOf(witness.provenance),
      ]);

const later = (left: string, right: string): string => (orderOf(left, right) === -1 ? right : left);

/** The smaller of two values by their canonical JSON: a choice that does not depend on argument order. */
const canonicalMin = <Value>(left: Value, right: Value): Value =>
  canonical(right) < canonical(left) ? right : left;

/** Whether two witnesses are one: the same kind and retrievals, and the same declaration where both name one. */
const sameWitness = (left: Witness, right: Witness): boolean =>
  left.repairedDay === right.repairedDay &&
  (left.opaque === true) === (right.opaque === true) &&
  compareEvidence(left.evidence, right.evidence) === 'equal' &&
  (left.provenance === undefined ||
    right.provenance === undefined ||
    declarationOf(left.provenance) === declarationOf(right.provenance));

/**
 * One witness from two observations of it: the later stamp, and a provenance if either has one, chosen canonically.
 * When only one of them still states anything, its stamp is the one kept: an expired witness's stamp dates statements
 * it no longer has, and carried over — from a clock that ran ahead — it would expire the fresh ones at once.
 */
const mergeWitness = (left: Witness, right: Witness): Witness => {
  const speaking =
    (left.provenance === undefined) === (right.provenance === undefined)
      ? undefined
      : left.provenance === undefined
        ? right
        : left;
  const observedAt = speaking?.observedAt ?? later(left.observedAt, right.observedAt);
  const atLeft = left.observedAt === observedAt;
  const atRight = right.observedAt === observedAt;
  const newest = atLeft && atRight ? canonicalMin(left, right) : atRight ? right : left;
  const provenance =
    newest.provenance ??
    (left.provenance !== undefined && right.provenance !== undefined
      ? canonicalMin(left.provenance, right.provenance)
      : (left.provenance ?? right.provenance));

  return {
    evidence: byCalendar(canonicalMin(byCalendar(left.evidence), byCalendar(right.evidence))),
    ...(provenance === undefined ? {} : { provenance }),
    observedAt,
    ...(left.repairedDay ? { repairedDay: left.repairedDay } : {}),
    ...(left.versioned && right.versioned ? { versioned: true as const } : {}),
    ...(left.areaSnapshot || right.areaSnapshot ? { areaSnapshot: true as const } : {}),
    ...(left.opaque === true ? { opaque: true as const } : {}),
  };
};

/** A claim with its day: the working form every operation normalizes from. */
interface FlatClaim extends Claim {
  readonly date: string;
}

const flatten = (knowledge: Knowledge, offset = 0): FlatClaim[] =>
  knowledge.days.flatMap((day) =>
    day.claims.map((claim) => ({ ...claim, date: day.date, witness: claim.witness + offset })),
  );

/** The basis of each day of an answer: as the API named it, or — from an older server — every calendar it read. */
const basisResolver = (answer: ScheduleAnswer): ((date: string) => string[]) => {
  const read = new Set(answer.evidence.map((edition) => edition.id));
  const all = sortedIds(read);

  return (date) => {
    const run = answer.basis?.find((candidate) => candidate.from <= date && candidate.to >= date);
    const named = sortedIds((run?.editions ?? []).filter((id) => read.has(id)));

    // A day with no named basis is still ordered by every calendar the answer read, never by none.
    return named.length === 0 ? all : named;
  };
};

/**
 * What one answer says, as knowledge: one witness, and a claim for every day of the requested range that the API did not
 * report `unavailable`.
 */
export const observe = (answer: ScheduleAnswer, now: Date): Knowledge => {
  const byDay = new Map<string, CollectionEventPayload[]>();
  const basisOf = basisResolver(answer);

  for (const event of answer.events) {
    byDay.set(event.date, [...(byDay.get(event.date) ?? []), event]);
  }

  const days: DayKnowledge[] = [];

  for (const period of answer.periods) {
    if (period.state === 'unavailable') {
      continue;
    }

    const state: ClaimState = period.state;

    for (let date = period.from; date <= period.to; date = nextDate(date)) {
      days.push({
        date,
        claims: [
          {
            witness: 0,
            basis: basisOf(date),
            state,
            events: isRead(state) ? (byDay.get(date) ?? []).toSorted(byId) : [],
          },
        ],
      });
    }
  }

  const observed: Knowledge = {
    ...(answer.revisions ? { revisions: [...answer.revisions] } : {}),
    witnesses: [
      {
        evidence: byCalendar(answer.evidence),
        ...(answer.revisions ? { versioned: true as const } : {}),
        ...(answer.areaSnapshot ? { areaSnapshot: true as const } : {}),
        provenance: answer.provenance,
        observedAt: now.toISOString(),
      },
    ],
    days,
  };

  // A lone witness is never removed, so normalizing it only orders it.
  return normalize(observed) ?? observed;
};

/**
 * One claim per witness, day, basis and content; one opaque or withheld claim per witness and day, over the union of the
 * bases — which only makes it harder to supersede. Stated claims over different bases stay apart: superseding their
 * union would drop a claim one of them still keeps live.
 */
const mergeClaims = (claims: readonly FlatClaim[], witnesses: readonly Witness[]): FlatClaim[] => {
  const groups = new Map<string, FlatClaim[]>();

  for (const claim of claims) {
    const key = `${claim.date}/${claim.witness}`;
    const merged = groups.get(key) ?? [];
    groups.set(key, merged);
    const withheld = claim.state === 'withheld' || witnesses[claim.witness]?.opaque === true;
    const index = merged.findIndex((existing) =>
      withheld
        ? existing.state === 'withheld'
        : existing.state !== 'withheld' &&
          sameContent(existing, claim) &&
          sortedIds(existing.basis).join('\u0000') === sortedIds(claim.basis).join('\u0000'),
    );
    const existing = merged[index];
    const normalized: FlatClaim = withheld
      ? { ...claim, state: 'withheld', events: [], basis: sortedIds(claim.basis) }
      : { ...claim, basis: sortedIds(claim.basis), events: claim.events.toSorted(byId) };

    if (existing === undefined) {
      merged.push(normalized);
    } else {
      merged[index] = {
        ...existing,
        basis: sortedIds([...existing.basis, ...normalized.basis]),
        // The same collections read from a retained copy and from a fresh one: never fresher than its parts.
        state:
          existing.state === 'stale' || normalized.state === 'stale' ? 'stale' : existing.state,
      };
    }
  }

  return [...groups.values()].flat();
};

/** Whether witness `index` may go: nothing it claims is live, and another real witness read everything it read no earlier. */
const isRemovable = (
  index: number,
  witnesses: readonly Witness[],
  remaining: ReadonlySet<number>,
  claimed: ReadonlySet<number>,
): boolean => {
  const witness = witnesses[index];

  if (witness === undefined || claimed.has(index)) {
    return false;
  }

  return [...remaining].some((other) => {
    const candidate = witnesses[other];

    if (
      other === index ||
      candidate === undefined ||
      candidate.opaque === true ||
      candidate.repairedDay
    ) {
      return false;
    }

    const ids = witness.evidence.map((edition) => edition.id);

    if (witness.opaque === true) {
      return ids.every((id) => newerOn(candidate, witness, id));
    }

    if (!ids.every((id) => atLeastOn(candidate, witness, id))) {
      return false;
    }

    // An equal one replaces it only by a canonical choice, so exactly one of two equal witnesses stays.
    return (
      ids.some((id) => newerOn(candidate, witness, id)) ||
      claimed.has(other) ||
      witnessKey(candidate) < witnessKey(witness)
    );
  });
};

/**
 * A contradictory occurrence binds its dates together. Before either form can be
 * lost, place a veto from each participant on every affected date. Vetoes carry
 * no event, survive retention and folding and require real supersession. This
 * also protects a component that is later read separately after a failed write.
 */
const protectIdentities = (claims: FlatClaim[], witnesses: readonly Witness[]): FlatClaim[] => {
  const forms = new Map<string, FlatClaim[]>();
  for (const claim of claims)
    for (const event of claim.events) {
      const entries = forms.get(event.id) ?? [];
      entries.push(claim);
      forms.set(event.id, entries);
    }
  const vetoes = new Map<string, FlatClaim>();
  for (const entries of forms.values()) {
    const dates = new Set(entries.map((c) => c.date));
    if (dates.size < 2) continue;
    for (const witness of new Set(entries.map((c) => c.witness))) {
      const basis = witnesses[witness]?.evidence.map((e) => e.id);
      if (!basis) continue;
      for (const date of dates)
        vetoes.set(`${date}/${witness}`, { date, witness, basis, state: 'conflict', events: [] });
    }
  }
  if (!vetoes.size) return claims;
  return mergeClaims([...claims, ...vetoes.values()], witnesses);
};

/**
 * The canonical form every operation returns: witnesses merged, superseded claims dropped, removable witnesses gone,
 * the bound kept, and everything in a canonical order. `undefined` when no witness is left.
 */
const normalize = (knowledge: Knowledge): Knowledge | undefined => {
  if (knowledge.blockedThrough !== undefined) return knowledge;
  // One witness per kind, retrieval vector and declaration.
  const witnesses: Witness[] = [];
  const target = knowledge.witnesses.map((witness) => {
    const index = witnesses.findIndex((existing) => sameWitness(existing, witness));

    if (index === -1) {
      witnesses.push(witness);

      return witnesses.length - 1;
    }

    witnesses[index] = mergeWitness(witnesses[index] ?? witness, witness);

    return index;
  });
  const remapped = flatten(knowledge).flatMap((claim) => {
    const index = target[claim.witness];

    return index === undefined ? [] : [{ ...claim, witness: index }];
  });

  // Claims some real witness supersedes are dropped, whoever made them.
  const proof = revisionVetoes(knowledge.revisions ?? []);
  const limits = {
    ...(proof.revisions.length ? { revisions: proof.revisions } : {}),
    ...(knowledge.floor ? { floor: knowledge.floor } : {}),
  };
  const floor = knowledge.floor;
  const consulted = witnesses.map(() => new Set<string>());
  for (const claim of remapped) {
    for (const id of claim.basis) consulted[claim.witness]?.add(id);
  }
  const surviving = mergeClaims(remapped, witnesses).filter((claim) => {
    const own = witnesses[claim.witness];

    return (
      own !== undefined &&
      (!floor ||
        claim.basis.every((id) => {
          const stamp = retrievalOf(own, id);
          return stamp !== undefined && orderOf(stamp, floor) === 1;
        })) &&
      !witnesses.some(
        (other, index) =>
          index !== claim.witness &&
          supersedes(other, own, claim.basis, claim.date, consulted[index] ?? new Set()),
      )
    );
  });

  // Witnesses whose powers another one holds, until none is left to remove; tried in a canonical order.
  const live = protectIdentities(surviving, witnesses).map(
    (claim): FlatClaim =>
      claim.events.some((event) => proof.rejected.has(event.id))
        ? { ...claim, state: 'conflict', events: [] }
        : claim,
  );
  const claimed = new Set(live.map((claim) => claim.witness));
  const remaining = new Set(witnesses.map((_witness, index) => index));
  const candidates = [...remaining].toSorted((left, right) => {
    const a = witnessKey(witnesses[left]);
    const b = witnessKey(witnesses[right]);

    return a < b ? 1 : a > b ? -1 : 0;
  });
  let removed = true;

  while (removed) {
    removed = false;

    for (const index of candidates) {
      if (remaining.has(index) && isRemovable(index, witnesses, remaining, claimed)) {
        remaining.delete(index);
        removed = true;
      }
    }
  }

  if (remaining.size === 0) {
    return undefined;
  }

  if (remaining.size > MAX_WITNESSES) {
    return compact(witnesses, remaining, live, limits);
  }

  const result = {
    ...limits,
    ...canonicalForm(
      witnesses,
      remaining,
      live.filter((claim) => remaining.has(claim.witness)),
    ),
  };
  if (fits(result)) return result;

  // Dropping a subset of days would make their absence look like agreement.
  // Summarize the whole history as a veto, never as a synthesized answer.
  const latest = witnesses.flatMap((w) => w.evidence.map((e) => e.retrievedAt)).reduce(later);
  const ceiling = floor ? later(floor, latest) : latest;
  const barrier: Knowledge = {
    blockedThrough: ceiling,
    witnesses: [
      {
        opaque: true,
        observedAt: witnesses.map((w) => w.observedAt).reduce(later),
        evidence: [{ id: 'overflow', retrievedAt: ceiling }],
      },
    ],
    days: [],
  };
  return withVetoes(barrier, proof.revisions);
};

/**
 * Beyond the bound: every opaque witness and the least recently observed real ones become one opaque witness, leaving
 * `MAX_WITNESSES` in all. Its vector is the latest of theirs per calendar; per day, one withheld claim over the union of
 * the bases they claimed.
 */
const compact = (
  witnesses: readonly Witness[],
  remaining: ReadonlySet<number>,
  live: readonly FlatClaim[],
  limits: Pick<Knowledge, 'revisions' | 'floor'>,
): Knowledge | undefined => {
  const indices = [...remaining];
  const real = indices
    .filter((index) => witnesses[index]?.opaque !== true)
    .toSorted((left, right) => {
      const a = witnesses[left];
      const b = witnesses[right];
      const order = a === undefined || b === undefined ? 0 : orderOf(a.observedAt, b.observedAt);

      return order === undefined || order === 0 ? (witnessKey(a) < witnessKey(b) ? -1 : 1) : order;
    });
  const folded = new Set([
    ...indices.filter((index) => witnesses[index]?.opaque === true),
    ...real.slice(0, Math.max(0, real.length - (MAX_WITNESSES - 1))),
  ]);
  const vector = new Map<string, string>();
  let observedAt: string | undefined;

  for (const index of folded) {
    const witness = witnesses[index];

    if (witness === undefined) {
      continue;
    }

    observedAt =
      observedAt === undefined ? witness.observedAt : later(observedAt, witness.observedAt);

    for (const edition of witness.evidence) {
      const known = vector.get(edition.id);

      vector.set(
        edition.id,
        known === undefined ? edition.retrievedAt : later(known, edition.retrievedAt),
      );
    }
  }

  const kept = indices.filter((index) => !folded.has(index));
  const summary: Witness = {
    evidence: [...vector].map(([id, retrievedAt]) => ({ id, retrievedAt })),
    observedAt: observedAt ?? new Date(0).toISOString(),
    opaque: true,
  };
  const position = new Map(kept.map((index, order) => [index, order]));
  const claims: DayKnowledge[] = live.flatMap((claim): DayKnowledge[] => {
    const at = position.get(claim.witness);

    if (at !== undefined) {
      return [
        {
          date: claim.date,
          claims: [{ witness: at, basis: claim.basis, state: claim.state, events: claim.events }],
        },
      ];
    }

    return folded.has(claim.witness)
      ? [
          {
            date: claim.date,
            claims: [{ witness: kept.length, basis: claim.basis, state: 'withheld', events: [] }],
          },
        ]
      : [];
  });

  return normalize({
    ...limits,
    witnesses: [
      ...kept.flatMap((index) => {
        const witness = witnesses[index];

        return witness === undefined ? [] : [witness];
      }),
      summary,
    ],
    days: claims,
  });
};

/** Renumbers the remaining witnesses in their canonical order and groups the claims by day, in canonical order. */
const canonicalForm = (
  witnesses: readonly Witness[],
  remaining: ReadonlySet<number>,
  claims: readonly FlatClaim[],
): Knowledge => {
  const order = [...remaining].toSorted((left, right) => {
    const a = witnessKey(witnesses[left]);
    const b = witnessKey(witnesses[right]);

    return a < b ? -1 : a > b ? 1 : 0;
  });
  const position = new Map(order.map((index, at) => [index, at]));
  const byDay = new Map<string, Claim[]>();

  for (const claim of claims) {
    const at = position.get(claim.witness);

    if (at !== undefined) {
      byDay.set(claim.date, [
        ...(byDay.get(claim.date) ?? []),
        { witness: at, basis: claim.basis, state: claim.state, events: claim.events },
      ]);
    }
  }

  return {
    witnesses: order.flatMap((index) => {
      const witness = witnesses[index];

      return witness === undefined ? [] : [{ ...witness, evidence: byCalendar(witness.evidence) }];
    }),
    days: [...byDay]
      .map(([date, dayClaims]) => ({
        date,
        claims: dayClaims.toSorted((left, right) => {
          const a = canonical(left);
          const b = canonical(right);

          return a < b ? -1 : a > b ? 1 : 0;
        }),
      }))
      .toSorted(byDate),
  };
};

// Preserve negative source evidence through payload overflow whenever it
// fits by itself. An unbounded source history is outside this cache's remit.
const withVetoes = (barrier: Knowledge, revisions: SourceRevision[]) => {
  const protectedBarrier = { ...barrier, revisions };
  return revisions.length && fits(protectedBarrier) ? protectedBarrier : barrier;
};

/**
 * Combine the live evidence. Materialized disputes survive subsequent lossy operations.
 * A size quarantine is never merged as if it were an ordinary calendar.
 */
export const join = (
  left: Knowledge | undefined,
  right: Knowledge | undefined,
): Knowledge | undefined => {
  if (left === undefined) {
    return right === undefined ? undefined : normalize(right);
  }

  if (right === undefined) {
    return normalize(left);
  }

  if (left.blockedThrough !== undefined || right.blockedThrough !== undefined) {
    const [barrier, candidate] = left.blockedThrough === undefined ? [right, left] : [left, right];
    const ceiling = barrier.blockedThrough;
    if (ceiling === undefined) return undefined;
    const observations = [...(barrier.revisions ?? []), ...(candidate.revisions ?? [])];
    const { revisions } = revisionVetoes(observations);
    if (candidate.blockedThrough !== undefined)
      return withVetoes(
        orderOf(candidate.blockedThrough, ceiling) === 1 ? candidate : barrier,
        revisions,
      );
    const floor = candidate.floor ? later(candidate.floor, ceiling) : ceiling;
    const recovery = normalize({ ...candidate, revisions: observations, floor });
    return recovery?.days.length ? recovery : withVetoes(barrier, revisions);
  }
  const offset = left.witnesses.length;
  const floor =
    left.floor && right.floor ? later(left.floor, right.floor) : (left.floor ?? right.floor);

  return normalize({
    ...(floor ? { floor } : {}),
    revisions: [...(left.revisions ?? []), ...(right.revisions ?? [])],
    witnesses: [...left.witnesses, ...right.witnesses],
    days: [
      ...left.days,
      ...right.days.map((day) => ({
        date: day.date,
        claims: day.claims.map((claim) => ({ ...claim, witness: claim.witness + offset })),
      })),
    ],
  });
};

/**
 * When the declaring edition is down, a neighbour may explicitly move a
 * known collection into a previously read, empty day. Keep only that cached
 * day, under its original retention deadline and both actual dependencies.
 * A hint by itself, a matching category or a mere omission proves nothing.
 */
export const repairSpillovers = (
  prior: Knowledge | undefined,
  answer: ScheduleAnswer,
  observed: Knowledge,
): Knowledge => {
  if (!prior?.revisions || !answer.spillovers?.length || !answer.revisions) return observed;
  const incoming = observed.witnesses[0];
  if (!incoming?.provenance) return observed;
  const conflicts = conflictingDates(prior);
  const available = answer.revisions;
  const previous = prior.revisions;
  const priorEvents = new Set(
    prior.days.flatMap((day) => {
      const verdict = verdictIn(prior, day.date, conflicts);
      return verdict.kind === 'presentable' ? verdict.statement.events.map((e) => e.id) : [];
    }),
  );
  let result = observed;
  for (const date of new Set(answer.spillovers.map((e) => e.date))) {
    if (!answer.periods.some((p) => p.from <= date && date <= p.to && p.state === 'unavailable'))
      continue;
    const before = verdictIn(prior, date, conflicts);
    if (
      before.kind !== 'presentable' ||
      !isRead(before.statement.state) ||
      before.statement.witnesses.length !== 1
    )
      continue;
    const index = before.statement.witnesses[0];
    const stored = index === undefined ? undefined : prior.witnesses[index];
    const claim = prior.days
      .find((day) => day.date === date)
      ?.claims.find((c) => c.witness === index);
    if (
      !stored?.provenance ||
      !claim ||
      declarationOf(stored.provenance) !== declarationOf(incoming.provenance)
    )
      continue;
    const basis = basisResolver(answer)(date);
    if (
      !basis.every((id) => atLeastOn(incoming, stored, id)) ||
      !basis.some((id) => newerOn(incoming, stored, id))
    )
      continue;
    const missing = claim.basis.filter((id) => !basis.includes(id));
    if (!missing.length || missing.some((id) => newerOn(incoming, stored, id))) continue;
    const events = answer.spillovers.filter((e) => e.date === date);
    if (
      before.statement.events.length &&
      (stored.repairedDay !== date || !sameContent(claim, { state: 'stale', events }))
    )
      continue;
    if (
      !events.every((event) =>
        available.some(
          (r) =>
            !r.cancelled &&
            r.ids.includes(event.id) &&
            previous.some(
              (old) =>
                !old.cancelled &&
                old.ids.some((id) => priorEvents.has(id)) &&
                (precedesRevision(old, r) ||
                  (stored.repairedDay === date && canonical(old) === canonical(r))),
            ),
        ),
      )
    )
      continue;
    const evidence = [
      ...stored.evidence.filter((e) => missing.includes(e.id)),
      ...incoming.evidence.filter((e) => basis.includes(e.id)),
    ];
    result =
      join(result, {
        witnesses: [
          {
            evidence,
            observedAt: stored.observedAt,
            versioned: true,
            repairedDay: date,
            provenance: { ...stored.provenance, freshness: 'stale' },
          },
        ],
        days: [
          {
            date,
            claims: [{ witness: 0, basis: evidence.map((e) => e.id), state: 'stale', events }],
          },
        ],
      }) ?? result;
  }
  return result;
};

/** What a presentable day states: the agreed collections, stale when any claim behind them is. */
export interface Statement {
  readonly state: 'fresh' | 'stale' | 'invalid' | 'not_published';
  readonly events: readonly CollectionEventPayload[];
  /** The witnesses whose live claims state it. */
  readonly witnesses: readonly number[];
}

export type DayVerdict =
  | { readonly kind: 'presentable'; readonly statement: Statement }
  | { readonly kind: 'disputed' }
  | { readonly kind: 'unverified' }
  | { readonly kind: 'unknown' };

/**
 * Dates on which an occurrence identity is stated differently by some live claim — on another day, or with other
 * content. An identifier names one occurrence, so two mornings cannot both be its own (closure review of revision 5,
 * finding 6).
 */
const conflictingDates = (knowledge: Knowledge): ReadonlySet<string> => {
  const statedAs = new Map<string, Set<string>>();
  const datesOf = new Map<string, Set<string>>();

  for (const day of knowledge.days) {
    for (const claim of day.claims) {
      for (const event of claim.events) {
        statedAs.set(event.id, (statedAs.get(event.id) ?? new Set()).add(canonical(event)));
        datesOf.set(event.id, (datesOf.get(event.id) ?? new Set()).add(day.date));
      }
    }
  }

  return new Set(
    [...statedAs].flatMap(([id, forms]) => (forms.size > 1 ? [...(datesOf.get(id) ?? [])] : [])),
  );
};

/**
 * A split can hide a cross-file move on an older API. Revalidate only if
 * a live occurrence may come exclusively from the missing side. An expired
 * vector still fences replay, but is no longer a reason to fetch a file.
 * With source keys we can veto that occurrence directly.
 */
export const needsCoveringRead = (knowledge: Knowledge) =>
  knowledge.witnesses.some(
    (w, i) =>
      w.provenance &&
      knowledge.witnesses.some(
        (other, j) =>
          i !== j &&
          other.provenance &&
          (w.areaSnapshot || other.areaSnapshot) &&
          !(w.versioned && other.versioned) &&
          compareEvidence(w.evidence, other.evidence) === 'incomparable' &&
          knowledge.days.some((day) =>
            day.claims.some(
              (c) =>
                c.witness === i &&
                c.events.length > 0 &&
                c.basis.every((id) => retrievalOf(other, id) === undefined),
            ),
          ),
      ),
  );

const verdictIn = (
  knowledge: Knowledge,
  date: string,
  conflicts: ReadonlySet<string>,
): DayVerdict => {
  // Days are canonical and sorted, including on restore. Avoid rescanning
  // every earlier day for each date in a covering request.
  let low = 0;
  let high = knowledge.days.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if ((knowledge.days[middle]?.date ?? '') < date) low = middle + 1;
    else high = middle;
  }
  const day = knowledge.days[low];
  const [first, ...others] = day?.claims ?? [];

  if (day?.date !== date || first === undefined) {
    return { kind: 'unknown' };
  }

  const witnessOf = (claim: Claim): Witness | undefined => knowledge.witnesses[claim.witness];

  if (day.claims.some((claim) => claim.state === 'withheld' || witnessOf(claim)?.opaque === true)) {
    return { kind: 'unverified' };
  }

  if (
    day.claims.some((c) => c.state === 'conflict') ||
    conflicts.has(date) ||
    others.some((claim) => !sameContent(first, claim)) ||
    new Set(
      day.claims.flatMap((claim) => {
        const provenance = witnessOf(claim)?.provenance;

        return provenance === undefined ? [] : [declarationOf(provenance)];
      }),
    ).size > 1
  ) {
    return { kind: 'disputed' };
  }

  const speakers = new Set(day.claims.map((claim) => claim.witness));
  const speaking = [...speakers].flatMap((index) => {
    const witness = knowledge.witnesses[index];

    return witness === undefined || witness.opaque === true ? [] : [witness];
  });
  // A later reading even outside the original basis can move a UID. It blocks unless a witness that speaks
  // for it read everything the silent one read no earlier, and so already says what the day is at a later state.
  const blocked = day.claims.some((claim) => {
    const own = witnessOf(claim);

    return (
      own !== undefined &&
      knowledge.witnesses.some(
        (other, index) =>
          !speakers.has(index) &&
          own.evidence.some(({ id }) => newerOn(other, own, id)) &&
          // Two processes can have opposite high-water marks. Once source
          // conflicts have been vetoed, an earlier reading of every deciding
          // file cannot displace this day via a newer, unused coordinate.
          !(own.versioned && other.versioned && advancesBasis(own, other, claim.basis)) &&
          !speaking.some((speaker) =>
            other.evidence.every((edition) => atLeastOn(speaker, other, edition.id)),
          ),
      )
    );
  });

  if (
    blocked ||
    needsCoveringRead(knowledge) ||
    first.state === 'withheld' ||
    first.state === 'conflict'
  ) {
    return { kind: 'unverified' };
  }

  return {
    kind: 'presentable',
    statement: {
      state: day.claims.some((claim) => claim.state === 'stale') ? 'stale' : first.state,
      events: first.events,
      witnesses: [...speakers].toSorted((left, right) => left - right),
    },
  };
};

/** What may be said about one day. */
export const verdictOf = (knowledge: Knowledge | undefined, date: string): DayVerdict =>
  knowledge === undefined
    ? { kind: 'unknown' }
    : verdictIn(knowledge, date, conflictingDates(knowledge));

/** The client stamp test: outside the window in either direction, so a clock that ran ahead cannot keep a witness. */
const isExpiredStamp = (stamp: string, now: Date): boolean => {
  const age = now.getTime() - Date.parse(stamp);

  return Number.isNaN(age) || age < 0 || age > CACHE_RETENTION_MS;
};

/**
 * The knowledge as retention allows it. A witness past retention keeps its vector and loses its statements: a claim on a
 * presentable day is dropped, any other is withheld, so nothing becomes presentable. Returns `knowledge` itself when
 * nothing changes.
 */
export const expire = (knowledge: Knowledge | undefined, now: Date): Knowledge | undefined => {
  if (knowledge === undefined) {
    return undefined;
  }

  const expiring = new Set(
    knowledge.witnesses.flatMap((witness, index) =>
      witness.opaque !== true &&
      witness.provenance !== undefined &&
      isExpiredStamp(witness.observedAt, now)
        ? [index]
        : [],
    ),
  );

  // Reading stale data today must not buy another seven days. Apply the
  // full-check clock to each day's dependencies, never to unrelated years.
  const outdated = (claim: Claim) => {
    const publication = knowledge.witnesses[claim.witness]?.provenance?.publication;
    return (
      publication !== undefined &&
      claim.basis.some((id) => {
        const check = publication.checks.find((c) => c.id === id);
        return !check || isExpiredStamp(check.verifiedAt, now);
      })
    );
  };
  if (expiring.size === 0 && !knowledge.days.some((day) => day.claims.some(outdated))) {
    return knowledge;
  }

  const conflicts = conflictingDates(knowledge);
  const presentable = new Set(
    knowledge.days
      .filter((day) => verdictIn(knowledge, day.date, conflicts).kind === 'presentable')
      .map((day) => day.date),
  );

  return normalize({
    ...knowledge,
    witnesses: knowledge.witnesses.map((witness, index) => {
      if (!expiring.has(index)) {
        return witness;
      }

      const { provenance: _provenance, ...rest } = witness;

      return rest;
    }),
    days: knowledge.days
      .map((day) => ({
        date: day.date,
        claims: day.claims.flatMap((claim): Claim[] => {
          if (!expiring.has(claim.witness) && !outdated(claim)) {
            return [claim];
          }

          return presentable.has(day.date)
            ? []
            : [{ witness: claim.witness, basis: claim.basis, state: 'withheld', events: [] }];
        }),
      }))
      .filter((day) => day.claims.length > 0),
  });
};

/** Whether a real witness of `answer` remains with something it claims: the answer is not superseded everywhere. */
export const remains = (knowledge: Knowledge | undefined, answer: ScheduleAnswer): boolean => {
  if (knowledge === undefined) {
    return false;
  }

  const index = knowledge.witnesses.findIndex(
    (witness) =>
      witness.opaque !== true && compareEvidence(witness.evidence, answer.evidence) === 'equal',
  );

  return (
    index !== -1 &&
    knowledge.days.some((day) => day.claims.some((claim) => claim.witness === index))
  );
};

/**
 * Structural consistency of untrusted knowledge: every index names a witness, every basis names calendars its witness
 * read, days are ordered and unique, events lie on their own day and only on a read claim, and an opaque or
 * statement-less witness claims nothing but withheld days.
 */
export const isWellFormed = (knowledge: Knowledge): boolean =>
  fits(knowledge) &&
  (knowledge.blockedThrough === undefined ||
    (knowledge.days.length === 0 &&
      knowledge.witnesses.length === 1 &&
      knowledge.witnesses[0]?.opaque === true &&
      knowledge.witnesses[0].evidence[0]?.retrievedAt === knowledge.blockedThrough)) &&
  knowledge.witnesses.every(
    (witness) => witness.opaque !== true || witness.provenance === undefined,
  ) &&
  knowledge.days.every(
    (day, index) =>
      (index === 0 || (knowledge.days[index - 1]?.date ?? '') < day.date) &&
      day.claims.every((claim) => {
        const witness = knowledge.witnesses[claim.witness];

        return (
          witness !== undefined &&
          (!witness.repairedDay ||
            (day.date === witness.repairedDay &&
              (claim.state === 'stale' || !claim.events.length))) &&
          new Set(claim.basis).size === claim.basis.length &&
          claim.basis.every((id) => retrievalOf(witness, id) !== undefined) &&
          (isRead(claim.state) || claim.events.length === 0) &&
          ((witness.opaque !== true && witness.provenance !== undefined) ||
            claim.state === 'withheld') &&
          claim.events.every((event) => event.date === day.date)
        );
      }),
  );

/** The newest-observed real witness's provenance: the calendar zone and window a restore derives "today" in. */
export const calendarOf = (knowledge: Knowledge | undefined): ScheduleProvenance | undefined =>
  knowledge?.witnesses
    .filter((witness) => witness.provenance !== undefined)
    .toSorted((left, right) => Date.parse(right.observedAt) - Date.parse(left.observedAt))[0]
    ?.provenance;

/**
 * What of the knowledge may be presented for `range`.
 *
 * Every requested day gets the state its verdict gives it — presentable days as stated, disputed days as `invalid`,
 * unverified and unknown days as `unavailable` — and the one presented window is chosen by the rule the API answer
 * goes through (`servedCoverageOf`): the first run of read days of the range asked about, with every other period named.
 *
 * Provenance, freshness, retrieval and evidence are those of the witnesses behind the presented days only: the oldest
 * retrieval and observation among them, stale when a presented day is, and the per-calendar minimum of their vectors —
 * never more recent than any answer that actually stated what is shown.
 */
export type Projection =
  | {
      readonly kind: 'presentable';
      readonly schedule: SchedulePayload;
      /** The oldest client observation behind the presented days. */
      readonly storedAt: string;
      readonly days: readonly string[];
    }
  | { readonly kind: 'withheld'; readonly periods: readonly CoveragePeriod[] };

export const retainWindow = (knowledge: Knowledge, through: string): Knowledge => {
  const conflicts = conflictingDates(knowledge);
  return {
    ...knowledge,
    days: knowledge.days.filter((day) => {
      if (day.date <= through) return true;
      const verdict = verdictIn(knowledge, day.date, conflicts);
      return verdict.kind !== 'presentable' || !isRead(verdict.statement.state);
    }),
  };
};

export const project = (
  knowledge: Knowledge | undefined,
  range: { readonly from: string; readonly to: string },
  browse = false,
): Projection => {
  const periods: CoveragePeriod[] = [];
  const statements = new Map<string, Statement>();
  const conflicts = knowledge === undefined ? new Set<string>() : conflictingDates(knowledge);

  for (let date = range.from; date <= range.to; date = nextDate(date)) {
    const verdict: DayVerdict =
      knowledge === undefined ? { kind: 'unknown' } : verdictIn(knowledge, date, conflicts);
    const state: CoverageState =
      verdict.kind === 'presentable'
        ? verdict.statement.state
        : verdict.kind === 'disputed'
          ? 'invalid'
          : 'unavailable';

    if (verdict.kind === 'presentable' && isRead(verdict.statement.state)) {
      statements.set(date, verdict.statement);
    }

    const last = periods.at(-1);

    if (last !== undefined && last.state === state) {
      periods[periods.length - 1] = { ...last, to: date };
    } else {
      periods.push({ from: date, to: date, state });
    }
  }

  const served = browse ? browsingCoverageOf(periods) : servedCoverageOf(periods);
  const provenance = calendarOf(knowledge);

  if (knowledge === undefined || served === undefined || provenance === undefined) {
    return { kind: 'withheld', periods };
  }

  const days = [...statements.keys()].filter(
    (date) => date >= served.servedRange.from && date <= served.servedRange.to,
  );
  const behind = [
    ...new Set(days.flatMap((date) => statements.get(date)?.witnesses ?? [])),
  ].flatMap((index) => {
    const witness = knowledge.witnesses[index];

    return witness === undefined ? [] : [witness];
  });
  const oldest = (stamps: readonly string[]): string | undefined =>
    stamps.reduce<string | undefined>(
      (earliest, stamp) =>
        earliest === undefined || orderOf(stamp, earliest) === -1 ? stamp : earliest,
      undefined,
    );
  const retrievedAt = oldest(
    behind.flatMap((witness) =>
      witness.provenance === undefined ? [] : [witness.provenance.retrievedAt],
    ),
  );
  const storedAt = oldest(behind.map((witness) => witness.observedAt));

  if (retrievedAt === undefined || storedAt === undefined) {
    return { kind: 'withheld', periods };
  }

  return {
    kind: 'presentable',
    schedule: {
      events: days.flatMap((date) => statements.get(date)?.events ?? []),
      provenance: {
        ...provenance,
        retrievedAt,
        // Freshness follows the claims behind what is shown, so a stale reading that was since superseded leaves no
        // caution behind, and a surviving one always does (closure review of revision 5, minor finding).
        freshness: days.some((date) => statements.get(date)?.state === 'stale') ? 'stale' : 'fresh',
      },
      servedRange: served.servedRange,
      ...(served.uncovered.length === 0
        ? {}
        : { uncovered: served.uncovered.map((period) => ({ ...period })) }),
      evidence: meetOf(behind.map((witness) => witness.evidence)),
    },
    storedAt,
    days,
  };
};

/**
 * Per calendar named by every vector, the oldest retrieval; the first vector when they share no calendar. A lower bound
 * on what stands behind a presentation, never a combination stronger than any vector.
 */
const meetOf = (vectors: readonly ScheduleEvidence[]): ScheduleEvidence => {
  const [first, ...rest] = vectors;

  if (first === undefined) {
    return [];
  }

  const shared = first.flatMap((edition) => {
    let retrievedAt = edition.retrievedAt;

    for (const vector of rest) {
      const other = vector.find((candidate) => candidate.id === edition.id);

      if (other === undefined) {
        return [];
      }

      if (orderOf(other.retrievedAt, retrievedAt) === -1) {
        retrievedAt = other.retrievedAt;
      }
    }

    return [{ id: edition.id, retrievedAt }];
  });

  return byCalendar(shared.length > 0 ? shared : first);
};
