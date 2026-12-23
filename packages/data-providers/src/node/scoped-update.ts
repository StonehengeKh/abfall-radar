import type { WasteType } from '@abfall-radar/domain';
import { type CollectionSourceManifest, type DateRange, SourceFailureError } from '../source';
import { parseCalendar } from './calendar';
import {
  compareCollectionEvents,
  type EntryRevision,
  type EntryStatement,
  type NormalizedEdition,
  normalizeEdition,
  type SummaryMapping,
} from './normalize';
import { readCalendarBody } from './official-schedule';
import { precedes } from './source-ledger';

/** Only a trusted adapter can supply positive proof of completeness and
 * a publication revision comparable to the UIDs it retires. The currently
 * registered annual feeds provide neither. Never infer either from extrema. */
export type UpdateScope =
  | { kind: 'annual' }
  | { kind: 'patch' }
  | {
      kind: 'replacement';
      period: DateRange;
      types: readonly WasteType[];
      revision: EntryRevision;
    };

export const editionFromStatements = (
  statements: ReadonlyMap<string, EntryStatement>,
  events: NormalizedEdition['events'],
): NormalizedEdition => {
  const values = [...statements.values()];
  const cancelledEventIds = [
    ...new Set(
      values
        .filter((s) => s.status === 'cancelled')
        .flatMap((s) => s.occurrences.map((o) => o.eventId)),
    ),
  ].sort();
  const confirmed = new Map(
    values
      .filter((s) => s.status === 'confirmed')
      .flatMap((s) => s.occurrences.map((o) => [o.eventId, o.date] as const)),
  );
  const byId = new Map(events.map((e) => [e.id, e]));
  if (cancelledEventIds.some((id) => confirmed.has(id)))
    throw new SourceFailureError('event-invalid');
  return {
    events: [...confirmed]
      .map(([id, date]) => {
        const event = byId.get(id);
        if (!event || event.date !== date) throw new SourceFailureError('event-invalid');
        return event;
      })
      .sort(compareCollectionEvents),
    cancelledEventIds,
    revisions: new Map(values.map((s) => [s.uid, s.revision])),
    statements,
  };
};

/** Patches carry positive statements only and cannot create coverage.
 * A complete interval can retire a UID only if its entire statement
 * belongs to that interval and category set. Never split a combined UID. */
export const applyScope = (
  manifest: CollectionSourceManifest,
  mapping: SummaryMapping,
  body: string,
  prior: NormalizedEdition | undefined,
  scope: UpdateScope,
): NormalizedEdition => {
  if (scope.kind === 'annual') return readCalendarBody(manifest, mapping, body);
  if (!prior) throw new SourceFailureError('calendar-incomplete');
  const calendar = parseCalendar(body, manifest);
  const patch = normalizeEdition({ manifest, mapping, calendar });
  if (scope.kind === 'patch' && !patch.statements.size)
    throw new SourceFailureError('calendar-empty');
  const statements = new Map(prior.statements);
  for (const [uid, statement] of patch.statements) {
    if (statement.occurrences.some((o) => o.date < manifest.validFrom || o.date > manifest.validTo))
      throw new SourceFailureError('edition-mismatch');
    statements.set(uid, statement);
  }
  if (scope.kind === 'replacement') {
    const { period, types, revision } = scope;
    if (
      period.from < manifest.validFrom ||
      period.to > manifest.validTo ||
      period.from > period.to ||
      !types.length ||
      types.some((t) => !manifest.coverage.includes(t))
    )
      throw new SourceFailureError('edition-mismatch');
    const contains = (event: NormalizedEdition['events'][number]) =>
      event.date >= period.from && event.date <= period.to && types.includes(event.type);
    if (patch.events.some((e) => !contains(e)) || patch.cancelledEventIds.length)
      throw new SourceFailureError('edition-mismatch');
    const included = new Set(prior.events.filter(contains).map((e) => e.id));
    for (const [uid, statement] of prior.statements) {
      if (statement.status !== 'confirmed') continue;
      if (patch.statements.has(uid)) {
        // A replacement may not move a combined UID into its scope and
        // thereby implicitly retire a category outside its authority.
        if (!statement.occurrences.every((o) => included.has(o.eventId)))
          throw new SourceFailureError('calendar-incomplete');
        continue;
      }
      if (!statement.occurrences.some((o) => included.has(o.eventId))) continue;
      if (!statement.occurrences.every((o) => included.has(o.eventId)))
        throw new SourceFailureError('calendar-incomplete');
      if (!precedes(statement.revision, revision))
        throw new SourceFailureError('revision-regressed');
      statements.set(uid, { ...statement, revision, status: 'cancelled' });
    }
  }
  return editionFromStatements(statements, [...prior.events, ...patch.events]);
};
