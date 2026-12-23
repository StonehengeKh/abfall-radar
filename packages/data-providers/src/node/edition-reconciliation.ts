import type { CollectionEvent, WasteType } from '@abfall-radar/domain';
import type {
  CollectionSourceManifest,
  CoveragePeriod,
  CoverageState,
  DateRange,
  EditionOutcome,
  OfficialScheduleResult,
  SourceFailureError,
  SourceFreshness,
  StaleWarning,
} from '../source';
import { sha256Digest } from './event-identity';
import { compareCollectionEvents, type NormalizedEdition } from './normalize';
import {
  type Decision,
  reachOf,
  type SourceLedger,
  sameStatement,
  settledOf,
} from './source-ledger';

/**
 * One answer for one requested range, computed from the area's accepted ledger (`./source-ledger`) and the
 * current retrieval of every edition that decides a day in it.
 *
 * Generic on purpose: nothing here knows a municipality, a year or a waste stream. Four things are kept apart:
 *
 * - **Authority** — which statement of an entry leads — comes only from the ledger, never from the order of
 *   editions, files, entries or retrievals.
 * - **Evidence** — whether an edition still states it, and how fresh that retrieval is — comes only from the
 *   editions' current retrievals, all taken in one synchronous view.
 * - **Display eligibility** — a collection is served only when its entry is settled, confirmed, still stated by an
 *   edition that published it, not cancelled by any other settled entry, and on a day whose state is usable.
 * - **Day state** — every day takes the worst state of the editions that declare it and of the evidence behind
 *   every entry that touches it. An entry touches a day when one of its leading statements names it, or when any
 *   current retrieval states that entry on it — so a day a moved collection left is as fresh as the edition that
 *   moved it, and an unconfirmed or disputed day is `invalid` until an ordered statement or a restatement resolves
 *   it, however long that takes.
 *
 * Nothing is decided by the range: a day's state and its collections depend only on the ledger and on the
 * retrievals of editions that decide that day, and every such edition is part of the view whatever the range
 * (`decidingEditions`). A narrower request therefore returns exactly the wider answer filtered to it.
 */

/** One edition in the view an answer is computed from: its current retrieval, or why there is none. */
export type EditionView =
  | {
      readonly edition: CollectionSourceManifest;
      readonly status: 'read';
      readonly snapshot: NormalizedEdition;
      readonly freshness: SourceFreshness;
      readonly retrievedAt: Date;
      readonly staleWarning?: StaleWarning;
    }
  | {
      readonly edition: CollectionSourceManifest;
      readonly status: 'failed';
      readonly failure: SourceFailureError;
    };

export interface ReconciledSchedule {
  readonly events: readonly CollectionEvent[];
  readonly periods: readonly CoveragePeriod[];
  readonly editions: readonly EditionOutcome[];
  readonly freshness: SourceFreshness;
  readonly retrievedAt?: string;
  readonly wasteTypes: readonly WasteType[];
  readonly staleWarning?: StaleWarning;
  /** Every edition retrieval the answer was computed from. */
  readonly evidence: readonly EditionEvidence[];
  /**
   * The range partitioned by **basis**: for each day, the read editions its answer depends on. That is every edition
   * that could publish about the day (its period with the spillover margin) and every edition that decided an entry
   * touching the day — the same editions a request for that day alone consults. This describes this decision only.
   * Another edition can acquire authority later by revising a UID across dates.
   */
  readonly basis: readonly BasisRun[];
  readonly revisions: NonNullable<OfficialScheduleResult['revisions']>;
  readonly spillovers: readonly CollectionEvent[];
}

/** A contiguous run of days whose answers share one basis, as edition ids in edition order. */
export interface BasisRun {
  readonly from: string;
  readonly to: string;
  readonly editionIds: readonly string[];
}

/**
 * Which retrieval of one edition an answer reflects.
 *
 * An edition's state changes only when a retrieval is accepted, and the time of that retrieval names it: for one
 * edition, a later `retrievedAt` is newer evidence and an equal one is the same retrieval. Ordering two answers
 * needs this per edition — the oldest retrieval across editions says how old an answer may be, not which of two
 * answers is newer.
 */
export interface EditionEvidence {
  readonly editionId: string;
  readonly retrievedAt: string;
}

const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;

/** Calendar arithmetic on ISO dates, read as UTC midnight so no ambient zone moves a day. */
const nextDay = (date: string): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + MILLISECONDS_PER_DAY).toISOString().slice(0, 10);

const declares = (edition: CollectionSourceManifest, date: string): boolean =>
  date >= edition.validFrom && date <= edition.validTo;

const within = (range: DateRange, date: string): boolean => date >= range.from && date <= range.to;

/** Whether an edition's declared period meets the range. */
export const intersects = (edition: CollectionSourceManifest, range: DateRange): boolean =>
  edition.validFrom <= range.to && edition.validTo >= range.from;

/** Whether an edition could publish anything about a day in the range: its period with the spillover margin. */
export const reaches = (edition: CollectionSourceManifest, range: DateRange): boolean => {
  const reach = reachOf(edition);

  return reach.from <= range.to && reach.to >= range.from;
};

type EvidenceState = Exclude<CoverageState, 'not_published'>;

/**
 * Worse states outrank better ones. Of two reasons a day cannot be answered, the more transient — an edition that
 * could not be reached — is the one reported.
 */
const RANK: Record<EvidenceState, number> = { fresh: 0, stale: 1, invalid: 2, unavailable: 3 };

const worst = (states: Iterable<EvidenceState>): EvidenceState | undefined => {
  let result: EvidenceState | undefined;

  for (const state of states) {
    if (result === undefined || RANK[state] > RANK[result]) {
      result = state;
    }
  }

  return result;
};

const isUsable = (state: CoverageState): boolean => state === 'fresh' || state === 'stale';

const stateOfView = (view: EditionView | undefined): EvidenceState => {
  if (view === undefined) {
    return 'unavailable';
  }

  if (view.status === 'read') {
    return view.freshness;
  }

  return view.failure.kind === 'unavailable' ? 'unavailable' : 'invalid';
};

/** The days an entry touches: those its leading statements name, and those any current retrieval states it on. */
const touchedDays = (
  uid: string,
  leading: readonly Decision[],
  views: readonly EditionView[],
): Set<string> => {
  const days = new Set(
    leading.flatMap((decision) =>
      decision.statement.occurrences.map((occurrence) => occurrence.date),
    ),
  );

  for (const view of views) {
    if (view.status === 'read') {
      for (const occurrence of view.snapshot.statements.get(uid)?.occurrences ?? []) {
        days.add(occurrence.date);
      }
    }
  }

  return days;
};

/**
 * Every edition whose retrieval decides a day in the range, beyond the editions that could publish about it.
 *
 * An entry touching a day in the range is decided by the editions that published its leading statements, wherever
 * those editions' periods lie. Reading them for every range that contains the day is what keeps the day's answer
 * independent of the range. The caller reads what this returns and asks again until nothing is added.
 */
export const decidingEditions = (
  ledger: SourceLedger,
  views: readonly EditionView[],
  range: DateRange,
): ReadonlySet<string> => {
  const needed = new Set<string>();

  for (const [uid, leading] of ledger.lineages) {
    if ([...touchedDays(uid, leading, views)].some((day) => within(range, day))) {
      for (const decision of leading) {
        for (const editionId of decision.editionIds) {
          needed.add(editionId);
        }
      }
    }
  }

  return needed;
};

interface Occurrence {
  readonly eventId: string;
  readonly date: string;
}

export const reconcileEditions = (
  ledger: SourceLedger,
  views: readonly EditionView[],
  range: DateRange,
): ReconciledSchedule => {
  const area = views[0]?.edition;
  const byId = new Map(views.map((view) => [view.edition.editionId, view]));
  const read = views.flatMap((view) => (view.status === 'read' ? [view] : []));

  /** Collections a settled entry confirms and an edition that published it still states. */
  const confirmed = new Map<string, Occurrence & { readonly event: CollectionEvent }>();
  /** Collections a settled entry cancels. */
  const cancelled = new Map<string, Occurrence[]>();
  /** Collections a settled entry confirmed that no edition which published it states any longer. */
  const unconfirmed: Occurrence[] = [];
  /** Days nothing can answer for, whatever the editions' freshness: disputes and contradictions. */
  const unresolved = new Set<string>();
  /** Per day, the evidence state of every entry that touches it. */
  const evidence = new Map<string, EvidenceState[]>();
  const revisions: NonNullable<OfficialScheduleResult['revisions']>[number][] = [];

  for (const [uid, leading] of ledger.lineages) {
    const touched = touchedDays(uid, leading, views);

    if (![...touched].some((day) => within(range, day))) {
      continue;
    }

    if (leading.length === 0) {
      continue;
    }

    // A cold reader can accept an older publication at a later retrieval. Give
    // clients a veto for a revision they actually saw, never the municipal UID
    // or an inference from the collection category. Preserve incomparable ties.
    for (const { statement } of leading) {
      revisions.push({
        key: sha256Digest(JSON.stringify([area?.providerId, area?.serviceAreaId, uid])),
        sequence: statement.revision.sequence,
        modified: statement.revision.lastModified ?? null,
        cancelled: statement.status === 'cancelled',
        ids: statement.occurrences.map((entry) => entry.eventId).sort(),
      });
    }
    const settled = settledOf(leading);
    let state: EvidenceState;

    if (settled === undefined) {
      state =
        worst(
          leading.flatMap((decision) =>
            decision.editionIds.map((editionId) => stateOfView(byId.get(editionId))),
          ),
        ) ?? 'unavailable';

      for (const decision of leading) {
        for (const occurrence of decision.statement.occurrences) {
          unresolved.add(occurrence.date);
        }
      }
    } else {
      const statement = settled.statement;
      const stating = settled.editionIds.flatMap((editionId) => {
        const view = byId.get(editionId);
        const current = view?.status === 'read' ? view.snapshot.statements.get(uid) : undefined;

        return view?.status === 'read' && current !== undefined && sameStatement(current, statement)
          ? [view]
          : [];
      });
      const publishers = settled.editionIds.map((editionId) => stateOfView(byId.get(editionId)));

      state = worst(stating.length > 0 ? stating.map(stateOfView) : publishers) ?? 'unavailable';

      if (statement.status === 'cancelled') {
        for (const occurrence of statement.occurrences) {
          cancelled.set(occurrence.eventId, [
            ...(cancelled.get(occurrence.eventId) ?? []),
            occurrence,
          ]);
        }
      } else if (stating.length > 0) {
        const [first] = stating;

        for (const occurrence of statement.occurrences) {
          const event = first?.snapshot.events.find(
            (candidate) => candidate.id === occurrence.eventId,
          );

          if (event !== undefined && !confirmed.has(occurrence.eventId)) {
            confirmed.set(occurrence.eventId, { ...occurrence, event });
          }
        }
      } else if (publishers.every(isUsable)) {
        // Read, and no longer stated by any edition that published it: neither current nor removed.
        unconfirmed.push(...statement.occurrences);
      }
    }

    for (const day of touched) {
      evidence.set(day, [...(evidence.get(day) ?? []), state]);
    }
  }

  // One collection is one identity, so entries are compared through it. A collection one settled entry confirms and
  // another cancels is a contradiction the source has to resolve; one that is no longer stated is answered only by
  // another entry that still confirms or explicitly cancels it.
  for (const [eventId, occurrences] of cancelled) {
    const kept = confirmed.get(eventId);

    if (kept !== undefined) {
      confirmed.delete(eventId);
      unresolved.add(kept.date);

      for (const occurrence of occurrences) {
        unresolved.add(occurrence.date);
      }
    }
  }

  for (const occurrence of unconfirmed) {
    if (!confirmed.has(occurrence.eventId) && !cancelled.has(occurrence.eventId)) {
      unresolved.add(occurrence.date);
    }
  }

  const stateOfDay = (date: string): CoverageState => {
    const states = [
      ...views.filter((view) => declares(view.edition, date)).map(stateOfView),
      ...(evidence.get(date) ?? []),
    ];
    const state = worst(states);

    if (state === undefined) {
      return unresolved.has(date) ? 'invalid' : 'not_published';
    }

    return unresolved.has(date) && isUsable(state) ? 'invalid' : state;
  };

  const periods: CoveragePeriod[] = [];
  const states = new Map<string, CoverageState>();

  for (let date = range.from; date <= range.to; date = nextDay(date)) {
    const state = stateOfDay(date);
    const last = periods.at(-1);

    states.set(date, state);

    if (last !== undefined && last.state === state) {
      periods[periods.length - 1] = { ...last, to: date };
    } else {
      periods.push({ from: date, to: date, state });
    }
  }

  const events = [...confirmed.values()]
    .filter(({ date }) => within(range, date) && isUsable(states.get(date) ?? 'not_published'))
    .map(({ event }) => event);

  // The declared year failed but a neighbour explicitly confirms a move.
  // Never include it in data or grant coverage for an incomplete day. Refuse
  // even a hint when an entry touching that date is absent or disputed.
  const spillovers = [...confirmed.values()]
    .filter(
      ({ date }) =>
        states.get(date) === 'unavailable' &&
        !unresolved.has(date) &&
        evidence.get(date)?.every(isUsable) &&
        views.some((v) => v.status === 'failed' && declares(v.edition, date)),
    )
    .map(({ event }) => event);

  const wasteTypes: WasteType[] = [];

  for (const view of read) {
    for (const wasteType of view.edition.coverage) {
      if (!wasteTypes.includes(wasteType)) {
        wasteTypes.push(wasteType);
      }
    }
  }

  const retrievedAt = read
    .map((view) => view.retrievedAt.getTime())
    .toSorted((left, right) => left - right)[0];
  const staleWarning = read.find((view) => view.staleWarning !== undefined)?.staleWarning;
  const ordered = views.toSorted(
    (left, right) =>
      left.edition.validFrom.localeCompare(right.edition.validFrom) ||
      left.edition.editionId.localeCompare(right.edition.editionId),
  );

  const basis = basisOf(ledger, views, range, ordered);

  return {
    events: events.toSorted(compareCollectionEvents),
    revisions,
    spillovers,
    periods,
    editions: ordered.map(
      (view): EditionOutcome =>
        view.status === 'failed'
          ? { editionId: view.edition.editionId, status: 'failed', failure: view.failure }
          : {
              editionId: view.edition.editionId,
              status: 'read',
              freshness: view.freshness,
              retrievedAt: view.retrievedAt.toISOString(),
              ...(view.staleWarning === undefined ? {} : { staleWarning: view.staleWarning }),
            },
    ),
    freshness: read.some((view) => view.freshness === 'stale') ? 'stale' : 'fresh',
    ...(retrievedAt === undefined ? {} : { retrievedAt: new Date(retrievedAt).toISOString() }),
    wasteTypes,
    ...(staleWarning === undefined ? {} : { staleWarning }),
    evidence: ordered.flatMap((view) =>
      view.status === 'read'
        ? [{ editionId: view.edition.editionId, retrievedAt: view.retrievedAt.toISOString() }]
        : [],
    ),
    basis,
  };
};

/**
 * Each day's basis: the read editions that reach it, and the read editions that decided an entry touching it.
 *
 * Only read editions are named, because only a retrieval orders anything; a day an unread edition reaches is not
 * usable and carries no claim. `ordered` fixes the order the ids are listed in.
 */
const basisOf = (
  ledger: SourceLedger,
  views: readonly EditionView[],
  range: DateRange,
  ordered: readonly EditionView[],
): BasisRun[] => {
  const decided = new Map<string, Set<string>>();

  for (const [uid, leading] of ledger.lineages) {
    for (const day of touchedDays(uid, leading, views)) {
      if (within(range, day)) {
        const ids = decided.get(day) ?? new Set<string>();

        for (const decision of leading) {
          for (const editionId of decision.editionIds) {
            ids.add(editionId);
          }
        }

        decided.set(day, ids);
      }
    }
  }

  const runs: BasisRun[] = [];

  for (let date = range.from; date <= range.to; date = nextDay(date)) {
    const day = { from: date, to: date };
    const editionIds = ordered
      .filter(
        (view) =>
          view.status === 'read' &&
          (reaches(view.edition, day) || decided.get(date)?.has(view.edition.editionId) === true),
      )
      .map((view) => view.edition.editionId);
    const last = runs.at(-1);

    if (last !== undefined && last.editionIds.join('\u0000') === editionIds.join('\u0000')) {
      runs[runs.length - 1] = { ...last, to: date };
    } else {
      runs.push({ from: date, to: date, editionIds });
    }
  }

  return runs;
};
