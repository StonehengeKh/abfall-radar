import type { ServiceAreaSource } from '@abfall-radar/data-providers';
import {
  type EntryRevision,
  editionFromStatements,
  emptyLedger,
  type NormalizedEdition,
  type SourceLedger,
} from '@abfall-radar/data-providers/node';
import { CollectionEventSchema } from '@abfall-radar/domain';
import { z } from 'zod';
import { fingerprint } from './store';

const key = z.string().min(1);
const revision = z
  .strictObject({
    sequence: z.int().min(0).max(999999999),
    lastModified: z.iso.datetime().optional(),
  })
  .transform((r): EntryRevision => ({ sequence: r.sequence, lastModified: r.lastModified }));
const statement = z.strictObject({
  uid: key,
  revision,
  status: z.enum(['confirmed', 'cancelled']),
  occurrences: z.array(z.strictObject({ eventId: key, date: z.iso.date() })).min(1),
});
export const storedManifest = z.looseObject({
  providerId: key,
  serviceAreaId: key,
  editionId: key,
  calendarUrl: z.url(),
  coverage: z.array(key),
  validFrom: z.iso.date(),
  validTo: z.iso.date(),
  attribution: key,
  sourceName: key,
});
const calendar = z.strictObject({
  kind: z.literal('calendar'),
  files: z.array(
    z.strictObject({
      id: key,
      manifest: storedManifest,
      events: z.array(CollectionEventSchema),
      statements: z.array(statement),
    }),
  ),
  leaders: z.array(z.strictObject({ statement, editionIds: z.array(key).min(1) })),
  marks: z.array(z.tuple([key, z.array(z.tuple([key, revision]))])),
});

export interface CalendarState {
  ledger: SourceLedger;
  files: Map<string, NormalizedEdition>;
  manifests: Map<string, unknown>;
}

const sortKeys = <T>(m: ReadonlyMap<string, T>) =>
  [...m].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

// Statements carry history, even if a file omits a UID later. Keep the
// current file separately to distinguish what is still actually attested.
// Reconstruct derived lookup maps instead of storing those too.
export const encodeCalendar = ({ ledger, files, manifests }: CalendarState) => ({
  kind: 'calendar',
  files: sortKeys(files).map(([id, file]) => ({
    id,
    manifest: manifests.get(id),
    events: file.events,
    statements: sortKeys(file.statements).map(([, s]) => s),
  })),
  leaders: sortKeys(ledger.lineages).flatMap(([, lineage]) => lineage),
  marks: sortKeys(ledger.published).map(([id, marks]) => [id, sortKeys(marks)]),
});

export const decodeCalendar = (area: ServiceAreaSource, value: unknown): CalendarState => {
  const files = new Map<string, NormalizedEdition>();
  const manifests = new Map<string, unknown>();
  if (value === null) return { files, manifests, ledger: emptyLedger() };
  const data = calendar.parse(value);
  const published = new Map(data.marks.map(([id, marks]) => [id, new Map(marks)]));
  const lineages = new Map<string, typeof data.leaders>();
  for (const file of data.files) {
    const manifest = file.manifest;
    manifests.set(file.id, manifest);
    if (
      manifest.providerId !== area.providerId ||
      manifest.serviceAreaId !== area.serviceAreaId ||
      manifest.editionId !== file.id ||
      file.events.some(
        (e) =>
          e.districtId !== area.serviceAreaId ||
          e.source !== 'municipal_ics' ||
          !manifest.coverage.includes(e.type),
      )
    )
      throw Error('Source declaration mismatch.');
    const statements = new Map(file.statements.map((s) => [s.uid, s]));
    files.set(file.id, editionFromStatements(statements, file.events));
  }
  for (const decision of data.leaders) {
    const uid = decision.statement.uid;
    if (!decision.editionIds.every((id) => files.has(id) && published.get(id)?.has(uid)))
      throw Error('Missing publication.');
    const group = lineages.get(uid) ?? [];
    group.push(decision);
    lineages.set(uid, group);
  }
  const restored = { files, manifests, ledger: { lineages, published } };
  if (
    !files.size ||
    published.size !== files.size ||
    [...files].some(([id, file]) =>
      [...file.statements.keys()].some((uid) => !published.get(id)?.has(uid) || !lineages.has(uid)),
    ) ||
    fingerprint(encodeCalendar(restored)) !== fingerprint(value)
  )
    throw Error('Invalid calendar history.');
  return restored;
};
