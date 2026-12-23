import type { CollectionSourceManifest } from '../source';
import type { EntryRevision, EntryStatement, NormalizedEdition } from './normalize';

/**
 * What one service area's official source has stated, as accepted by this process: the authority every answer
 * for the area is computed from.
 *
 * A retrieval is evidence about the source, never a replacement of what is known about it. The ledger records,
 * for each upstream entry (`UID`) across **every edition of the area**, the statements no other accepted
 * statement provably supersedes — its *leading* statements — and, for each edition, how far each entry has
 * advanced in that edition's own file.
 *
 * - **Only an ordered revision changes a decision.** A statement replaces another only when it provably follows it:
 *   a higher `SEQUENCE`, or an equal one with a later `LAST-MODIFIED` on both sides (`precedes`). A statement that
 *   provably precedes a leading one is history and changes nothing; one that neither precedes nor follows it and
 *   says something different is a *dispute*, kept beside it until an ordered statement resolves both. No order of
 *   files, editions, entries or completion ever decides between two statements.
 * - **Knowledge is not evidence.** Which statement leads is kept for as long as the process runs; whether any
 *   edition still states it, and how recently that was read, is decided per answer from the editions' current
 *   retrievals (`./edition-reconciliation`). A file that stops mentioning an entry therefore never re-enables an
 *   older statement of it, and an outage never turns into "nothing scheduled".
 * - **An edition does not go backwards.** A file stating an entry at a revision below one the same edition already
 *   published is a replayed or regressed copy and is refused as a whole (`revision-regressed`).
 *
 * The ledger is a plain immutable value with no clock and no I/O. Admission is a pure function of the ledger and
 * one retrieval, and its result does not depend on the order retrievals are admitted in — leading statements are
 * the maximal elements of everything accepted under `precedes`. It is process-local and grows with the distinct
 * `UID`s the area's files have contained during the process lifetime; nothing is added per request. Retention,
 * restart and replay protection across processes are Phase 4 (see ADR 0008).
 */

/**
 * How far around its declared period an edition may publish.
 *
 * A collection moved across a year boundary is printed in one year's file and dated in the other, so a file may
 * reach a little past its own period. It may not reach arbitrarily far: an entry further out is a file that does
 * not belong to this edition. The same distance bounds which neighbouring editions a request has to consult, so a
 * day is always decided by every edition that could speak about it. One month: further than any move a holiday
 * causes, and the operator's published files currently reach no day outside their own year at all.
 */
export const SPILLOVER_MARGIN_DAYS = 31;

const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;

const shiftDays = (date: string, days: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * MILLISECONDS_PER_DAY)
    .toISOString()
    .slice(0, 10);

/** The days an edition may speak about: its declared period and the spillover margin around it. */
export const reachOf = (edition: CollectionSourceManifest): { from: string; to: string } => ({
  from: shiftDays(edition.validFrom, -SPILLOVER_MARGIN_DAYS),
  to: shiftDays(edition.validTo, SPILLOVER_MARGIN_DAYS),
});

/**
 * Whether a body can be this edition's file at all.
 *
 * It has to say something about the period it is published for, and nothing outside the spillover margin. A
 * file of the right shape but for the wrong year — served at the approved address by mistake, or by a
 * misconfigured redirect — otherwise reads as a quiet year and replaces every collection in it.
 */
export const belongsToEdition = (
  edition: CollectionSourceManifest,
  snapshot: NormalizedEdition,
): boolean => {
  const reach = reachOf(edition);
  const dates = [...snapshot.statements.values()].flatMap((statement) =>
    statement.occurrences.map((occurrence) => occurrence.date),
  );

  return (
    dates.some((date) => date >= edition.validFrom && date <= edition.validTo) &&
    dates.every((date) => date >= reach.from && date <= reach.to)
  );
};

/** Whether `candidate` is provably an earlier version of the entry `other` describes. */
export const precedes = (candidate: EntryRevision, other: EntryRevision): boolean =>
  candidate.sequence < other.sequence ||
  (candidate.sequence === other.sequence &&
    candidate.lastModified !== undefined &&
    other.lastModified !== undefined &&
    candidate.lastModified < other.lastModified);

/**
 * The furthest point one edition's own files have reached for an entry, kept as a single revision.
 *
 * Used only for the per-edition high-water mark, where it loses nothing: for any revision `c`,
 * `precedes(c, furthest(a, b))` holds exactly when `precedes(c, a) || precedes(c, b)` does. With different sequences
 * the lower revision is dominated by the higher one, so anything below it is below the higher one too; with equal
 * sequences `c` precedes either one only by an earlier `LAST-MODIFIED`, and so precedes the later of the two stated
 * ones. Revision 3 of Phase 3 checked this against the lossiness finding 2 found in the leading statements, where the
 * same merge **did** lose a witness (`lead` below no longer merges revisions at all).
 */
const furthest = (left: EntryRevision, right: EntryRevision): EntryRevision => {
  if (left.sequence !== right.sequence) {
    return left.sequence > right.sequence ? left : right;
  }

  const lastModified =
    left.lastModified === undefined
      ? right.lastModified
      : right.lastModified === undefined || left.lastModified >= right.lastModified
        ? left.lastModified
        : right.lastModified;

  return { sequence: left.sequence, lastModified };
};

/** Two revisions are the same revision when they state the same sequence and the same modification time, or none. */
const sameRevision = (left: EntryRevision, right: EntryRevision): boolean =>
  left.sequence === right.sequence && left.lastModified === right.lastModified;

/** Two statements say the same thing when they agree on status and on every identity and date. */
export const sameStatement = (left: EntryStatement, right: EntryStatement): boolean => {
  if (left.status !== right.status || left.occurrences.length !== right.occurrences.length) {
    return false;
  }

  const key = (statement: EntryStatement) =>
    statement.occurrences
      .map((occurrence) => `${occurrence.eventId}\u0000${occurrence.date}`)
      .toSorted()
      .join('\u0001');

  return key(left) === key(right);
};

/**
 * One leading witness of an entry: a statement at one exact revision, and every edition whose accepted file has
 * stated exactly that.
 */
export interface Decision {
  readonly statement: EntryStatement;
  /**
   * The editions that published this statement in an accepted retrieval. Whether one of them **still** states it
   * is not recorded here: that is read from their current retrievals for every answer.
   */
  readonly editionIds: readonly string[];
}

export interface SourceLedger {
  /**
   * Leading witnesses by `UID`: every accepted statement no other accepted statement provably supersedes, each at its
   * own revision. The entry is settled when they all say the same thing (`settledOf`); otherwise they are a dispute.
   */
  readonly lineages: ReadonlyMap<string, readonly Decision[]>;
  /** Per edition, the furthest revision of each `UID` its own accepted files have reached. */
  readonly published: ReadonlyMap<string, ReadonlyMap<string, EntryRevision>>;
}

export const emptyLedger = (): SourceLedger => ({ lineages: new Map(), published: new Map() });

/**
 * One accepted statement applied to an entry's leading witnesses.
 *
 * The witnesses are the maximal elements, under `precedes`, of every statement of the entry this process accepted.
 * `precedes` is a strict partial order — irreflexive and transitive — so the maximal set of a growing set can be kept
 * incrementally: a statement below any witness changes nothing (whatever is below a dominated statement is below a
 * maximal one too), and otherwise it joins the set and removes every witness below it. The result is the same in
 * every order of arrival.
 *
 * Two witnesses are merged only when they are the **same revision of the same statement**, which unions who published
 * it. Revision 2 also merged the same content at two incomparable revisions into one "furthest" revision, and that
 * lost a witness: an undated cancellation folded into a dated one was then superseded together with it by a dated
 * confirmation that provably follows only the dated one (closure review of revision 2, finding 2).
 */
const lead = (
  leading: readonly Decision[],
  statement: EntryStatement,
  editionId: string,
): readonly Decision[] => {
  // History: something accepted already supersedes it.
  if (leading.some((decision) => precedes(statement.revision, decision.statement.revision))) {
    return leading;
  }

  const kept = leading.filter(
    (decision) => !precedes(decision.statement.revision, statement.revision),
  );
  const same = kept.find(
    (decision) =>
      sameRevision(decision.statement.revision, statement.revision) &&
      sameStatement(decision.statement, statement),
  );

  if (same === undefined) {
    return [...kept, { statement, editionIds: [editionId] }];
  }

  return kept.map((decision) =>
    decision !== same || decision.editionIds.includes(editionId)
      ? decision
      : { ...decision, editionIds: [...decision.editionIds, editionId].toSorted() },
  );
};

/**
 * The settled statement of an entry and every edition that published it, or `undefined` while its witnesses dispute.
 *
 * Settled when every leading witness says the same thing, at whatever incomparable revisions: an undated and a dated
 * cancellation of one collection agree. One witness saying something else is a dispute only an ordered statement
 * resolves.
 */
export const settledOf = (leading: readonly Decision[]): Decision | undefined => {
  const [first, ...others] = leading;

  if (
    first === undefined ||
    others.some((decision) => !sameStatement(decision.statement, first.statement))
  ) {
    return undefined;
  }

  return {
    statement: first.statement,
    editionIds: [...new Set(leading.flatMap((decision) => decision.editionIds))].toSorted(),
  };
};

/**
 * Applies one well-formed retrieval of one edition to the area's ledger, or refuses it.
 *
 * Refused only when the file states an entry below a revision this same edition already published; a neighbouring
 * edition publishing an older statement is ordinary history and is simply not leading. A refusal changes nothing,
 * so the edition's previously accepted retrieval keeps serving under the ordinary stale limit.
 */
export const admitRetrieval = (
  ledger: SourceLedger,
  editionId: string,
  snapshot: NormalizedEdition,
): SourceLedger | 'revision-regressed' => {
  const reached = ledger.published.get(editionId) ?? new Map<string, EntryRevision>();

  for (const [uid, statement] of snapshot.statements) {
    const before = reached.get(uid);

    if (before !== undefined && precedes(statement.revision, before)) {
      return 'revision-regressed';
    }
  }

  const lineages = new Map(ledger.lineages);
  const advanced = new Map(reached);

  for (const [uid, statement] of snapshot.statements) {
    const before = advanced.get(uid);

    advanced.set(
      uid,
      before === undefined ? statement.revision : furthest(before, statement.revision),
    );
    lineages.set(uid, lead(lineages.get(uid) ?? [], statement, editionId));
  }

  return { lineages, published: new Map(ledger.published).set(editionId, advanced) };
};
