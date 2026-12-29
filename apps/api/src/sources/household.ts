import {
  type Clock,
  type FetchLike,
  FRESH_TTL_MS,
  overallVerification,
} from '@abfall-radar/data-providers/node';
import {
  HouseholdCollectionRulesSchema,
  type HouseholdRuleChecks,
  HouseholdRuleEditionSchema,
  type RuleVerification,
} from '@abfall-radar/domain';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { Runtime } from './calendars';
import { registration } from './registration';
import { checked, observeDownload } from './retrieval';
import {
  DeclarationConflict,
  fingerprint,
  type Head,
  type HeadReader,
  type Plan,
  type Resource,
  readHead,
  requireRelease,
  reviewed,
} from './store';

export const householdKey = { provider: registration.provider, scope: 'household' };
const { definition: approved, page, verify } = registration.household;
const stored = z.strictObject({
  kind: z.literal('household'),
  providerId: z.literal(approved.providerId),
  cityId: z.literal(approved.cityId),
  editions: z.array(HouseholdRuleEditionSchema.omit({ checks: true, verification: true })).min(1),
  sources: z.array(z.looseObject({ editionId: z.string(), tableUrl: z.url() })),
});
const definitionFor = (state: unknown, pageUrl: string) => ({
  kind: 'household',
  page: pageUrl,
  publication: fingerprint(state),
});
export const householdCode = () =>
  reviewed(registration.household.revision, definitionFor(approved, page));

const evidence = (state: z.infer<typeof stored>, pageUrl: string) => {
  const byId = new Map<string, string>();
  for (const e of state.editions) {
    const { announcementsReviewedThrough: _review, ...rules } = e;
    const pins = state.sources.find((s) => s.editionId === e.editionId);
    if (!pins || pins.tableUrl !== e.source.replacementsSourceUrl || byId.has(e.editionId))
      throw new DeclarationConflict('invalid-declaration');
    byId.set(e.editionId, fingerprint({ rules, pins, pageUrl }));
  }
  if (byId.size !== state.sources.length) throw new DeclarationConflict('invalid-declaration');
  return byId;
};

// Read the complete committed transcription and checks together. A rollback
// must not combine the old binary's parity with a newer publication's checks.
export const storedHousehold = (head: Head) => {
  const state = stored.parse(head.state);
  const pageUrl = head.resources.find((r) => r.id === 'page')?.url;
  if (
    !pageUrl ||
    head.resources.length !== state.editions.length + 1 ||
    (head.declaration &&
      head.declaration.fingerprint !== fingerprint(definitionFor(state, pageUrl)))
  )
    throw Error('Inconsistent household declaration.');
  const editions = state.editions.map((e) => {
    const checks = head.resources.find(
      (r) => r.id === e.editionId && r.url === e.source.replacementsSourceUrl,
    )?.checks;
    if (!checks) throw Error('Missing checks.');
    return { ...e, checks, verification: overallVerification(checks) };
  });
  return {
    evidence: evidence(state, pageUrl),
    rules: HouseholdCollectionRulesSchema.parse({
      providerId: state.providerId,
      cityId: state.cityId,
      editions,
      checkedAt: head.completedAt,
    }),
  };
};

// An outage cannot clear a known mismatch. Only positive verification
// of that particular check can do that.
const retainMismatch = (
  before: HouseholdRuleChecks | undefined,
  current: HouseholdRuleChecks,
): HouseholdRuleChecks => {
  const keep = (k: keyof HouseholdRuleChecks) =>
    current[k] === 'unverified' && before?.[k] === 'changed' ? 'changed' : current[k];
  return { table: keep('table'), tableLink: keep('tableLink'), parityRule: keep('parityRule') };
};

export const planHousehold = async (pool: Pool, runtime: Runtime): Promise<Plan> => {
  const head = await readHead(pool, householdKey);
  const declaration = householdCode();
  const activate = requireRelease(head?.declaration, declaration);
  const old = head ? storedHousehold(head).evidence : undefined;
  const current = evidence(stored.parse(approved), page);
  const compatible = (id: string) =>
    id === 'page'
      ? old?.size === current.size && [...current].every(([key, value]) => old.get(key) === value)
      : old?.get(id) === current.get(id);
  const attemptedAt = runtime.clock.now().toISOString();
  const resources: Resource[] = [];
  // Check each representation from bytes every time. A page validator is
  // insufficient to attest any of its independently served tables.
  const downloads = new Map<string, ReturnType<typeof observeDownload>>();
  const fetch: FetchLike = async (input, init) => {
    const path = new URL(String(input)).pathname;
    const download = downloads.get(path) ?? observeDownload(runtime.fetch);
    downloads.set(path, download);
    return download.fetch(input, init);
  };
  const rules = HouseholdCollectionRulesSchema.parse(await verify({ fetch, clock: runtime.clock }));
  const record = (id: string, url: string, status: RuleVerification) => {
    const previous = head?.resources.find((r) => r.id === id);
    const prior = previous?.url === url && compatible(id) ? previous : undefined;
    const representation = downloads.get(new URL(url).pathname)?.representation();
    const item = checked(
      id,
      url,
      prior,
      attemptedAt,
      FRESH_TTL_MS,
      status === 'verified' && representation
        ? { representation, completed: rules.checkedAt }
        : {
            failure: status === 'changed' ? 'approval mismatch' : 'document unavailable',
            review: status === 'changed',
            observed: representation?.content ?? null,
          },
    );
    resources.push(item);
    return item;
  };
  const pageChecks = rules.editions.flatMap((e) => [e.checks.parityRule, e.checks.tableLink]);
  record(
    'page',
    page,
    pageChecks.includes('changed')
      ? 'changed'
      : pageChecks.includes('unverified')
        ? 'unverified'
        : 'verified',
  );
  for (const edition of rules.editions) {
    const prior = head?.resources.find((r) => r.id === edition.editionId);
    const item = record(
      edition.editionId,
      edition.source.replacementsSourceUrl,
      edition.checks.table,
    );
    item.checks = retainMismatch(prior?.checks, edition.checks);
  }
  // The trusted data are human-reviewed declarations. A downloaded candidate
  // can change their verification state but can never edit their contents.
  return {
    ...householdKey,
    attemptedAt,
    completedAt: rules.checkedAt,
    base: head?.generation ?? 0,
    resources,
    state: approved,
    declaration,
    changes: [
      ...(activate
        ? [
            {
              action: 'declaration' as const,
              subject: 'household',
              reason: 'reviewed transcription and source pins',
            },
          ]
        : []),
      ...resources.map((r): Plan['changes'][number] => ({
        action: r.pending ? 'review' : r.status === 'failed' ? 'preserved' : 'verified',
        subject: r.id,
        reason: r.pending ?? r.reason,
      })),
    ],
  };
};

export class UnverifiedHousehold extends Error {}

export const readHousehold = async (pool: Pool, clock: Clock, load: HeadReader = readHead) => {
  const head = await load(pool, householdKey);
  if (!head) throw new UnverifiedHousehold('No household declaration.');
  const age = clock.now().getTime() - Date.parse(head.completedAt);
  if (age < 0 || age >= FRESH_TTL_MS)
    throw new UnverifiedHousehold('Household verification overdue.');
  return storedHousehold(head).rules;
};
