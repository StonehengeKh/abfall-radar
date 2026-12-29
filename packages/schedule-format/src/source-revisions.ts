import { compareTimestamps } from './timestamp';

/** An opaque, area-local source identity may describe several occurrences.
 * A retrieval clock, including one from a new server, cannot order these. */
export interface SourceRevision {
  key: string;
  sequence: number;
  modified: string | null;
  cancelled: boolean;
  ids: string[];
}

export const precedesRevision = (before: SourceRevision, after: SourceRevision) => {
  if (before.key !== after.key) return false;
  if (before.sequence !== after.sequence) return before.sequence < after.sequence;
  if (before.modified === null || after.modified === null) return false;
  const order = compareTimestamps(before.modified, after.modified);
  return order.ok && order.order < 0;
};

/**
 * Negative evidence only. Keep the leading statements actually seen for each
 * identity, including incomparable versions. Losing a revision, a cancellation
 * or disagreement can veto an event. None of these can create a collection.
 */
export const revisionVetoes = (observations: readonly SourceRevision[]) => {
  const groups = new Map<string, SourceRevision[]>();
  for (const statement of observations) {
    const group = groups.get(statement.key) ?? [];
    group.push(statement);
    groups.set(statement.key, group);
  }
  const rejected = new Set<string>();
  const displaced = new Set<string>();
  const confirmed = new Set<string>();
  const revisions: SourceRevision[] = [];
  for (const key of [...groups.keys()].sort()) {
    const candidates = groups.get(key) ?? [];
    const leading = new Map<string, SourceRevision>();
    const forms = new Set<string>();
    for (const entry of candidates) {
      if (candidates.some((other) => precedesRevision(entry, other))) {
        for (const id of entry.ids) displaced.add(id);
        continue;
      }
      const ids = entry.ids.toSorted();
      const form = JSON.stringify([entry.cancelled, ids]);
      forms.add(form);
      leading.set(JSON.stringify([entry.sequence, entry.modified, form]), { ...entry, ids });
    }
    for (const [, entry] of [...leading].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      revisions.push(entry);
      const target = entry.cancelled || forms.size > 1 ? rejected : confirmed;
      for (const id of entry.ids) target.add(id);
    }
  }
  for (const id of displaced) if (!confirmed.has(id)) rejected.add(id);
  return { revisions, rejected };
};
