import type { ServiceAreaSource } from '@abfall-radar/data-providers';
import type { SummaryMapping } from '@abfall-radar/data-providers/node';
import { z } from 'zod';
import { decodeCalendar, storedManifest } from './calendar-state';
import { registration } from './registration';
import { DeclarationConflict, fingerprint, type Head, reviewed } from './store';

export interface CalendarSource {
  area: ServiceAreaSource;
  mapping: SummaryMapping;
  release?: { revision: number; legacyMapping: string };
}

const definition = z.strictObject({
  kind: z.literal('calendar'),
  mapping: z.string().regex(/^[0-9a-f]{64}$/),
  editions: z.array(storedManifest).min(1),
});

// Only display fields may change without re-attesting a file. New fields
// default to material. The bytes, mapping and the entire retrieval policy matter.
const material = (value: unknown) => {
  const { sourceName: _name, attribution: _credit, ...identity } = storedManifest.parse(value);
  return fingerprint(identity);
};

export const calendarRelease = (
  { area, mapping, release }: CalendarSource,
  head: Head | undefined,
) => {
  const state = decodeCalendar(area, head?.state ?? null);
  const normalized = fingerprint([...mapping].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const code = reviewed(release?.revision ?? registration.calendarRevision, {
    kind: 'calendar',
    mapping: normalized,
    editions: area.editions,
  });
  if (!definition.safeParse(code.definition).success)
    throw new DeclarationConflict('invalid-declaration');
  const active = head?.declaration ? definition.parse(head.declaration.definition) : undefined;
  const previous =
    active?.editions ?? [...state.manifests.values()].map((m) => storedManifest.parse(m));
  const unique = (editions: readonly { editionId: string }[]) =>
    new Set(editions.map((e) => e.editionId)).size === editions.length;
  if (
    !unique(previous) ||
    !unique(area.editions) ||
    (!release && area.providerId !== registration.provider) ||
    [...previous, ...area.editions].some(
      (e) => e.serviceAreaId !== area.serviceAreaId || e.providerId !== area.providerId,
    )
  )
    throw new DeclarationConflict('invalid-declaration');

  const compatible = new Set<string>();
  const changes = area.editions.map((e) => {
    const prior = previous.find((p) => p.editionId === e.editionId);
    const same =
      prior &&
      (active?.mapping ?? release?.legacyMapping ?? registration.legacyMapping) === normalized &&
      material(prior) === material(e);
    if (same) compatible.add(e.editionId);
    return {
      id: e.editionId,
      action: !prior
        ? 'added'
        : !same
          ? 'revalidate'
          : fingerprint(e) === fingerprint(prior)
            ? 'current'
            : 'metadata',
    };
  });
  for (const prior of previous)
    if (!area.editions.some((e) => e.editionId === prior.editionId))
      changes.push({ id: prior.editionId, action: 'retired' });

  // Stored files and the ledger are evidence, not eligibility. A missing
  // current resource cannot be reconstructed from a historical file.
  const resources = (head?.resources ?? []).filter((r) => {
    const prior = previous.find((e) => e.editionId === r.id);
    const manifest = state.manifests.get(r.id);
    if (
      (active && !prior) ||
      (prior && r.url !== prior.calendarUrl) ||
      (r.accepted && (!manifest || !prior || material(manifest) !== material(prior)))
    )
      throw Error('Inconsistent edition reference.');
    return compatible.has(r.id);
  });
  if (
    !active &&
    [...state.files.keys()].some((id) => !head?.resources.some((r) => r.id === id && r.accepted))
  )
    throw Error('Missing original representation.');

  // Rollback readers can consume a compatible intersection, never relabel
  // material evidence or reactivate a retired resource from their catalogue.
  const visible = area.editions.flatMap((e) => {
    const p = previous.find((m) => m.editionId === e.editionId);
    if (active && !p) return [];
    return p && compatible.has(e.editionId)
      ? [{ ...e, sourceName: p.sourceName, attribution: p.attribution }]
      : [e];
  });
  return {
    state,
    code,
    changes,
    resources,
    visible: { area: { ...area, editions: visible }, mapping },
  };
};
