import {
  type DateRange,
  declaredValidity,
  isSourceFailureError,
  type ServiceAreaSource,
  SourceFailureError,
  sourceFailureKinds,
} from '@abfall-radar/data-providers';
import {
  admitRetrieval,
  applyScope,
  type Clock,
  decidingEditions,
  type EditionView,
  type FetchLike,
  FRESH_TTL_MS,
  projectOfficialSchedule,
  reaches,
  retrieveRepresentation,
  STALE_IF_ERROR_MAX_MS,
  sameStatement,
  settledOf,
  type UpdateScope,
} from '@abfall-radar/data-providers/node';
import type { Pool } from 'pg';
import { type CalendarSource, calendarRelease } from './calendar-release';
import { type CalendarState, encodeCalendar } from './calendar-state';
import { checked, observeDownload } from './retrieval';
import {
  type Change,
  digest,
  type HeadReader,
  lastOrderingAt,
  type Plan,
  type Resource,
  readHead,
  requireRelease,
} from './store';

export type { CalendarSource } from './calendar-release';
export const calendarKey = (area: ServiceAreaSource) => ({
  provider: area.providerId,
  scope: `area:${area.serviceAreaId}`,
});
export interface Runtime {
  clock: Clock;
  fetch: FetchLike;
}

const reasonOf = (reason?: string) =>
  Object.keys(sourceFailureKinds).find(
    (key): key is keyof typeof sourceFailureKinds => key === reason,
  ) ?? 'network-error';

export const projectCalendar = (
  { area, mapping }: CalendarSource,
  state: CalendarState,
  resources: readonly Resource[],
  range: DateRange,
  now: Date,
) => {
  const versions = new Map<string, string>();
  const views = area.editions.map((edition): EditionView => {
    const id = edition.editionId;
    const resource = resources.find((r) => r.id === id);
    const reading = resource?.accepted;
    const snapshot = state.files.get(id);
    if (reading && snapshot) {
      versions.set(id, reading.orderingAt);
      const age = now.getTime() - Date.parse(reading.coverageAt);
      if (age >= 0 && age <= STALE_IF_ERROR_MAX_MS) {
        const failed = resource?.status === 'failed' || resource?.status === 'review';
        return {
          edition,
          status: 'read',
          snapshot,
          retrievedAt: new Date(reading.orderingAt),
          freshness: age >= FRESH_TTL_MS || !reading.whole || failed ? 'stale' : 'fresh',
          ...(failed ? { staleWarning: { reason: reasonOf(resource.reason) } } : {}),
        };
      }
    }
    return {
      edition,
      status: 'failed',
      failure: new SourceFailureError(reasonOf(resource?.reason)),
    };
  });
  const initial = views.filter((v) => reaches(v.edition, range));
  const needed = decidingEditions(state.ledger, initial, range);
  return projectOfficialSchedule(
    area,
    range,
    mapping,
    state.ledger,
    views.filter((v) => initial.includes(v) || needed.has(v.edition.editionId)),
    versions,
  );
};

export const readCalendar = async (
  pool: Pool,
  source: CalendarSource,
  range: DateRange,
  clock: Clock,
  load: HeadReader = readHead,
  release: typeof calendarRelease = calendarRelease,
) => {
  const head = await load(pool, calendarKey(source.area));
  const { visible, state, resources } = release(source, head);
  const result = projectCalendar(visible, state, resources, range, clock.now());
  if (!head?.version) return result;
  const checks = resources.flatMap((r) =>
    r.accepted ? [{ id: r.id, verifiedAt: r.accepted.coverageAt }] : [],
  );
  const oldest = checks
    .filter((check) => result.evidence.some((entry) => entry.editionId === check.id))
    .map((c) => c.verifiedAt)
    .sort()[0];
  return {
    ...result,
    ...(oldest ? { retrievedAt: oldest } : {}),
    publication: { version: head.version, checks },
  };
};

const describe = (before: CalendarState, after: CalendarState): Change[] => {
  const changes: Change[] = [];
  for (const [uid, decisions] of after.ledger.lineages) {
    const previous = settledOf(before.ledger.lineages.get(uid) ?? [])?.statement;
    const next = settledOf(decisions)?.statement;
    const subject = digest(uid).slice(0, 16);
    if (!next) {
      changes.push({ action: 'review', subject, reason: 'incomparable statements' });
      continue;
    }
    const dates = next.occurrences.map((o) => o.date).join(',');
    if (previous && sameStatement(previous, next))
      changes.push({ action: 'preserved', subject, reason: `retained ${dates}` });
    else if (next.status === 'cancelled')
      changes.push({ action: 'cancelled', subject, reason: `authoritative retirement ${dates}` });
    else if (previous)
      changes.push({
        action: 'corrected',
        subject,
        reason: `${previous.occurrences.map((o) => o.date).join(',')} -> ${dates}`,
      });
    else changes.push({ action: 'added', subject, reason: `confirmed ${dates}` });
  }
  return changes;
};

// A target is selected from registered manifests. No URL, publication
// authority or purported revision comes from the operator's command line.
export const planCalendar = async (
  pool: Pool,
  source: CalendarSource,
  runtime: Runtime,
  targets?: ReadonlyMap<string, UpdateScope>,
): Promise<Plan> => {
  const { area, mapping } = source;
  const key = calendarKey(area);
  const head = await readHead(pool, key);
  const release = calendarRelease(source, head);
  const activate = requireRelease(head?.declaration, release.code);
  const before = release.state;
  const state = {
    ledger: before.ledger,
    files: new Map(before.files),
    manifests: new Map(before.manifests),
  };
  const resources: Resource[] = [];
  const attemptedAt = runtime.clock.now().toISOString();
  if (
    targets &&
    ((!targets.size && !activate) ||
      [...targets.keys()].some((id) => !area.editions.some((e) => e.editionId === id)))
  )
    throw Error('Unknown source edition.');
  for (const manifest of area.editions) {
    const { editionId: id, calendarUrl: url } = manifest;
    const prior = release.resources.find((r) => r.id === id);
    const scope = targets ? targets.get(id) : { kind: 'annual' as const };
    if (!scope) {
      if (prior) resources.push(prior);
      continue;
    }
    const stored = prior?.accepted ? before.files.get(id) : undefined;
    const validator =
      scope.kind === 'annual' &&
      stored &&
      prior?.accepted &&
      !prior.pending &&
      prior.status !== 'failed' &&
      prior.accepted.whole
        ? prior.accepted
        : undefined;
    const download = observeDownload(runtime.fetch, validator);
    const at = runtime.clock.now().toISOString();
    try {
      const body = await retrieveRepresentation({ manifest, fetch: download.fetch }, true);
      const representation = download.representation();
      if (!representation || (body === null && !validator))
        throw new SourceFailureError('status-rejected');
      // Do not repeatedly parse identical, intrinsically invalid bytes.
      // Ledger-dependent decisions still need reconciliation on every attempt.
      if (
        body !== null &&
        prior?.status === 'review' &&
        prior.observed === representation.content &&
        [
          'parse-failed',
          'zone-missing',
          'zone-duplicated',
          'zone-mismatch',
          'event-invalid',
          'recurrence-unsupported',
        ].includes(prior.reason)
      )
        throw new SourceFailureError(reasonOf(prior.reason));
      const file = body === null ? stored : applyScope(manifest, mapping, body, stored, scope);
      if (!file) throw new SourceFailureError('calendar-empty');
      const next = admitRetrieval(state.ledger, id, file);
      if (typeof next === 'string') throw new SourceFailureError(next);
      state.files.set(id, file);
      if (!stored) state.manifests.set(id, manifest);
      state.ledger = next;
      resources.push(
        checked(
          id,
          url,
          prior,
          at,
          FRESH_TTL_MS,
          {
            representation,
            completed: runtime.clock.now().toISOString(),
            patch: scope.kind !== 'annual',
          },
          !stored && head && before.files.has(id)
            ? await lastOrderingAt(pool, key, id, head.generation)
            : undefined,
        ),
      );
    } catch (error) {
      if (!isSourceFailureError(error)) throw error;
      resources.push(
        checked(id, url, prior, at, FRESH_TTL_MS, {
          failure: error.reason,
          review: error.kind === 'invalid',
          observed: download.representation()?.content ?? null,
        }),
      );
    }
  }
  const changes = describe(before, state);
  if (activate)
    for (const e of release.changes)
      if (e.action !== 'current')
        changes.push({ action: 'declaration', subject: e.id, reason: e.action });
  const now = runtime.clock.now();
  const projection = projectCalendar(source, state, resources, declaredValidity(area), now);
  for (const p of projection.periods) {
    if (p.state !== 'invalid') continue;
    const reason = 'omission, contradiction or invalid edition';
    changes.push({ action: 'review', subject: `${p.from}..${p.to}`, reason });
    for (const resource of resources) {
      const manifest = area.editions.find((e) => e.editionId === resource.id);
      if (
        manifest &&
        reaches(manifest, p) &&
        resource.status !== 'failed' &&
        (!targets || targets.has(resource.id))
      ) {
        resource.pending ??= reason;
        if (resource.accepted && resource.status !== 'review') {
          resource.accepted = { ...resource.accepted, etag: null, modified: null };
        }
      }
    }
  }
  return {
    ...key,
    declaration: release.code,
    base: head?.generation ?? 0,
    attemptedAt,
    completedAt: now.toISOString(),
    resources,
    state: state.files.size ? encodeCalendar(state) : null,
    changes,
  };
};
