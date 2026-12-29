import { declaredValidity } from '@abfall-radar/data-providers';
import type { Clock } from '@abfall-radar/data-providers/node';
import type { Pool } from 'pg';
import { calendarRelease } from './calendar-release';
import { decodeCalendar } from './calendar-state';
import {
  type CalendarSource,
  calendarKey,
  planCalendar,
  projectCalendar,
  type Runtime,
} from './calendars';
import { householdCode, householdKey, planHousehold, storedHousehold } from './household';
import { registration } from './registration';
import { compareRelease, publish, type Resource, readHead } from './store';

export type Target =
  | { kind: 'area'; source: CalendarSource; edition?: string }
  | { kind: 'household' };
const all: Target[] = [
  { kind: 'household' },
  ...registration.areas.map((area) => ({
    kind: 'area' as const,
    source: { area, mapping: registration.mapping },
  })),
];

export const selectTargets = (args: string[]): Target[] => {
  const [flag, id, editionFlag, edition] = args;
  if (flag === '--all' && args.length === 1) return all;
  if (flag === '--household' && args.length === 1) return [{ kind: 'household' }];
  const area = registration.areas.find((a) => a.serviceAreaId === id);
  if (flag === '--area' && area) {
    const source = { area, mapping: registration.mapping };
    if (args.length === 2) return [{ kind: 'area', source }];
    if (
      args.length === 4 &&
      editionFlag === '--edition' &&
      edition &&
      area.editions.some((e) => e.editionId === edition)
    )
      return [{ kind: 'area', source, edition }];
  }
  throw Error('Expected --household, --area <registered ID> [--edition <registered ID>] or --all.');
};

export const details = (resources: Resource[]) =>
  resources.map((r) => ({
    id: r.id,
    status: r.status,
    reason: r.reason,
    ...(r.reason === 'revision-regressed'
      ? {
          recovery:
            'Compare the accepted and replayed revisions. Request corrected upstream evidence. Do not reset the ledger.',
        }
      : {}),
    pending: r.pending,
    attemptedAt: r.attemptedAt,
    nextDue: r.nextDue,
    retryAt: r.retryAt ?? null,
    retryAfter: r.retryAfter ?? null,
    failures: r.failures ?? 0,
    checkedAt: r.accepted?.checkedAt ?? null,
    coverageAt: r.accepted?.coverageAt ?? null,
    acceptedHash: r.accepted?.content ?? null,
    observedHash: r.observed,
    checks: r.checks,
  }));

export const householdCoverage = (
  editions:
    | typeof registration.household.definition.editions
    | ReturnType<typeof storedHousehold>['rules']['editions'],
) =>
  editions.map((e) => ({
    id: e.editionId,
    coverage: e.coverage,
    announcementsReviewedThrough: e.announcementsReviewedThrough,
  }));

export const keyFor = (target: Target) =>
  target.kind === 'area' ? calendarKey(target.source.area) : householdKey;
export const inspectSource = async (pool: Pool, target: Target, clock: Clock) => {
  const key = keyFor(target);
  const head = await readHead(pool, key);
  const release = target.kind === 'area' ? calendarRelease(target.source, head) : undefined;
  const code = release?.code ?? householdCode();
  const status = compareRelease(head?.declaration, code);
  const coverage = release
    ? release.visible.area.editions.length === 0
      ? []
      : projectCalendar(
          release.visible,
          release.state,
          release.resources,
          declaredValidity(release.visible.area),
          clock.now(),
        ).periods
    : head
      ? householdCoverage(storedHousehold(head).rules.editions)
      : [];
  return {
    ...key,
    attention:
      status !== 'current' || !!head?.resources.some((r) => r.pending || r.status === 'failed'),
    declaration: {
      status,
      active: head?.declaration?.revision ?? null,
      generation: head?.declaration?.generation ?? null,
      proposed: code.revision,
      activeHash: head?.declaration?.fingerprint ?? null,
      proposedHash: code.fingerprint,
      editions: release?.changes,
    },
    version: head?.version ?? null,
    generation: head?.generation ?? 0,
    lastChange: head?.acceptedAt ?? null,
    lastCompleted: head?.completedAt ?? null,
    due:
      !head ||
      status === 'activate' ||
      (target.kind === 'area' &&
        target.source.area.editions.some(
          (e) => !head.resources.some((r) => r.id === e.editionId),
        )) ||
      head.resources.some((resource) => Date.parse(resource.nextDue) <= clock.now().getTime()),
    resources: details(head?.resources ?? []),
    coverage,
  };
};

export const runSource = async (
  pool: Pool,
  target: Target,
  runtime: Runtime,
  mode: 'check' | 'refresh',
) => {
  const plan =
    target.kind === 'household'
      ? await planHousehold(pool, runtime)
      : await planCalendar(
          pool,
          target.source,
          runtime,
          target.edition ? new Map([[target.edition, { kind: 'annual' }]]) : undefined,
        );
  const report = {
    provider: plan.provider,
    scope: plan.scope,
    base: plan.base,
    changes: plan.changes,
    resources: details(plan.resources),
    declaration: { revision: plan.declaration.revision, fingerprint: plan.declaration.fingerprint },
    coverage:
      target.kind === 'household'
        ? householdCoverage(registration.household.definition.editions)
        : projectCalendar(
            target.source,
            decodeCalendar(target.source.area, plan.state),
            plan.resources,
            declaredValidity(target.source.area),
            runtime.clock.now(),
          ).periods,
    attention:
      plan.resources.some((r) => r.pending !== null || r.status === 'failed') ||
      plan.changes.some((c) => c.action === 'review'),
  };
  return { ...report, publication: mode === 'refresh' ? await publish(pool, plan) : null };
};
