import {
  type HouseholdCollectionRules,
  type HouseholdRuleEdition,
  type IsoWeekday,
  legacyHouseholdProjection,
} from '@abfall-radar/domain';
import { householdCollectionsIn } from '@abfall-radar/schedule-format';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing';
import { showReminder as revisedShowReminder } from '@/src/background/reminder';
import { showReminder as frozenShowReminder } from '@/src/compat/ar-009-reminder';
import { HouseholdRulesSchema as FrozenResponse } from '@/src/compat/ar-009-response-contract';
import { defaultSettings, type HouseholdSetup } from '@/src/storage/settings';
import { writeSettings } from '@/src/storage/settings-repository';

/**
 * The compatibility guarantee, proved where it actually matters: the notification.
 *
 * A projection that validates says nothing about what an installed client computes, and what an
 * installed client computes says nothing about what it *sends* — the alarm has its own gate, its own
 * time zone, its own one-day window and its own idea of which morning it is. So this file runs the
 * whole frozen chain from `20a1b89`: the real AR-009 response validator, the real AR-009 calculator,
 * and the real AR-009 `showReminder`, down to `browser.notifications.create`.
 *
 * The invariant: **every notification a supported legacy client creates must name a collection the
 * authoritative calculation also produces, on the same day.** A legacy client may say less. It may
 * never name a date the current calculation withholds, moves or contradicts.
 */

const OFFICIAL_PROVIDER_ID = 'koblenz-servicebetrieb';
const OFFICIAL_AREA_ID = 'koblenz-stadtmitte';

const SOURCE = {
  name: 'Kommunaler Servicebetrieb',
  attribution: 'Kommunaler Servicebetrieb, Koblenz',
  landingPageUrl: 'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine/',
  replacementsSourceUrl: 'https://servicebetrieb.koblenz.de/downloads/f-2026.jpg',
  parityRuleSourceUrl: 'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine/',
  timeZone: 'Europe/Berlin',
} as const;

/** The real verified 2026 transcription's shape; rows are supplied per scenario. */
const OUTGOING: HouseholdRuleEdition = {
  editionId: 'koblenz-2026',
  weekYear: 2026,
  coverage: { from: '2026-01-01', to: '2027-01-03' },
  replacementAuthority: { from: '2025-12-27', to: '2026-12-26' },
  parity: { even: 'bio', odd: 'residual' },
  replacements: [],
  source: SOURCE,
  revision: '2026.2',
  announcementsReviewedThrough: '2026-09-23',
  checks: { table: 'verified', parityRule: 'verified', tableLink: 'verified' },
  verification: 'verified',
};

const ARRIVING: HouseholdRuleEdition = {
  ...OUTGOING,
  editionId: 'koblenz-2027',
  weekYear: 2027,
  coverage: { from: '2027-01-04', to: '2027-12-26' },
  replacementAuthority: { from: '2026-12-26', to: '2027-12-26' },
  parity: { even: 'residual', odd: 'bio' },
  replacements: [{ nominalDate: '2027-01-01', actualDate: '2027-01-02', reason: 'Neujahr' }],
  revision: '2027.1',
};

/** A valid future edition whose table opens exactly where its coverage does. */
const FUTURE: HouseholdRuleEdition = {
  ...OUTGOING,
  editionId: 'koblenz-2028',
  weekYear: 2028,
  coverage: { from: '2028-01-03', to: '2028-12-31' },
  replacementAuthority: { from: '2028-01-03', to: '2028-12-31' },
  parity: { even: 'residual', odd: 'bio' },
  replacements: [{ nominalDate: '2028-01-03', actualDate: '2028-01-01', reason: 'Neujahr' }],
  revision: '2028.1',
};

const rulesOf = (...editions: readonly HouseholdRuleEdition[]): HouseholdCollectionRules => ({
  providerId: OFFICIAL_PROVIDER_ID,
  cityId: 'koblenz',
  editions: [...editions],
  checkedAt: '2026-12-18T08:00:00.000Z',
});

const householdFor = (weekday: IsoWeekday): HouseholdSetup => ({
  providerId: OFFICIAL_PROVIDER_ID,
  serviceAreaId: OFFICIAL_AREA_ID,
  profile: 'both',
  weekday,
});

const unreachable = { kind: 'network', operation: 'listProviders' } as const;

/** Every read unreachable but the household rules: a reminder needs nothing else to calculate them. */
const gatewayServing = (rules: unknown) =>
  ({
    handle: vi.fn(),
    listCities: vi.fn().mockResolvedValue({ ok: false, failure: unreachable }),
    listProviders: vi.fn().mockResolvedValue({ ok: false, failure: unreachable }),
    listServiceAreas: vi.fn().mockResolvedValue({ ok: false, failure: unreachable }),
    listCollectionEvents: vi.fn().mockResolvedValue({ ok: false, failure: unreachable }),
    restoreCachedSchedule: vi.fn().mockResolvedValue(null),
    invalidateCachedSchedule: vi.fn().mockResolvedValue(undefined),
    getHouseholdRules: vi.fn().mockResolvedValue({ ok: true, data: rules }),
  }) as never;

/** 17:00 UTC is the evening before in Europe/Berlin, which is when the alarm runs. */
const eveningOf = (date: string): Date => new Date(`${date}T17:00:00.000Z`);

interface Notified {
  readonly id: string | null;
  readonly title: string | null;
}

const nothingNotified: Notified = { id: null, title: null };

const settle = async (weekday: IsoWeekday): Promise<void> => {
  /*
   * The spy is removed as well as the storage, because `vi.spyOn` hands back the *existing* mock for
   * an already-spied method: without this, one run's first call is read as the next run's.
   */
  vi.restoreAllMocks();
  fakeBrowser.reset();
  await writeSettings({
    ...defaultSettings,
    selection: { providerId: OFFICIAL_PROVIDER_ID, serviceAreaId: OFFICIAL_AREA_ID },
    visibleWasteTypes: ['paper', 'bio', 'residual'],
    household: householdFor(weekday),
    reminderDaysBefore: 1,
  });
};

const recorded = (created: {
  readonly mock: { readonly calls: readonly unknown[][] };
}): Notified => {
  const call = created.mock.calls[0];

  if (call === undefined) {
    return nothingNotified;
  }

  const options = call.find(
    (argument: unknown) => typeof argument === 'object' && argument !== null,
  ) as { readonly title?: string } | undefined;

  return { id: typeof call[0] === 'string' ? call[0] : null, title: options?.title ?? null };
};

/**
 * What the installed AR-009 client sends: the v1 response as the route builds it, through the frozen
 * validator, the frozen calculator and the frozen alarm.
 */
const frozenAlarm = async (
  rules: HouseholdCollectionRules,
  weekday: IsoWeekday,
  evening: string,
): Promise<Notified> => {
  const projected = legacyHouseholdProjection(rules, eveningOf(evening));
  const accepted = FrozenResponse.safeParse(projected);

  if (!accepted.success) {
    // An AR-009 client that cannot parse the response reports the rules unavailable and says nothing.
    return nothingNotified;
  }

  await settle(weekday);

  const created = vi.spyOn(fakeBrowser.notifications, 'create');

  await frozenShowReminder({
    gateway: gatewayServing(accepted.data),
    now: () => eveningOf(evening),
  });

  return recorded(created);
};

/** What this backend's own client sends, from the same evidence and the same settings. */
const revisedAlarm = async (
  rules: HouseholdCollectionRules,
  weekday: IsoWeekday,
  evening: string,
): Promise<Notified> => {
  await settle(weekday);

  const created = vi.spyOn(fakeBrowser.notifications, 'create');

  await revisedShowReminder({
    gateway: gatewayServing(rules),
    now: () => eveningOf(evening),
  });

  return recorded(created);
};

/** The authoritative answer for one day, as tuples a notification can be checked against. */
const authoritative = (
  rules: HouseholdCollectionRules,
  weekday: IsoWeekday,
  day: string,
): string[] =>
  householdCollectionsIn(rules, householdFor(weekday), { from: day, to: day }).collections.map(
    (collection) => `${collection.date}:${collection.type}`,
  );

const WEEKDAYS: IsoWeekday[] = [1, 2, 3, 4, 5, 6, 7];

/**
 * The boundary scenarios, each a valid published record. Every one has a replacement that crosses, or
 * sits exactly on, a boundary the legacy window has to end at.
 */
const SCENARIOS: readonly (readonly [string, HouseholdCollectionRules])[] = [
  [
    'a landing that crosses the end of the table',
    rulesOf({
      ...OUTGOING,
      replacements: [
        { nominalDate: '2026-12-26', actualDate: '2026-12-27', reason: 'Weihnachten II' },
      ],
    }),
  ],
  [
    'a landing that crosses the start of the table',
    rulesOf({
      ...OUTGOING,
      replacementAuthority: { from: '2026-01-05', to: '2026-12-26' },
      replacements: [{ nominalDate: '2026-01-05', actualDate: '2026-01-03', reason: 'Neujahr' }],
    }),
  ],
  [
    'two consecutive moved weeks at the boundary',
    rulesOf({
      ...OUTGOING,
      replacements: [
        { nominalDate: '2026-12-21', actualDate: '2026-12-19', reason: 'Weihnachten I' },
        { nominalDate: '2026-12-26', actualDate: '2026-12-28', reason: 'Weihnachten II' },
      ],
    }),
  ],
  [
    'a long forward move inside a future edition',
    rulesOf(OUTGOING, {
      ...FUTURE,
      replacements: [
        { nominalDate: '2028-12-25', actualDate: '2029-01-05', reason: 'Weihnachten' },
        { nominalDate: '2028-01-03', actualDate: '2028-01-01', reason: 'Neujahr' },
      ],
    }),
  ],
  ['the real pair, both verified', rulesOf(OUTGOING, ARRIVING)],
  [
    'the real pair with the arriving table changed',
    rulesOf(OUTGOING, { ...ARRIVING, verification: 'changed' }),
  ],
  [
    'the real pair with the arriving table unavailable',
    rulesOf(OUTGOING, { ...ARRIVING, verification: 'unverified' }),
  ],
  ['the outgoing table alone, the arriving one not yet published', rulesOf(OUTGOING)],
  [
    'two tables disagreeing about the day they share',
    rulesOf(
      {
        ...OUTGOING,
        replacements: [
          { nominalDate: '2026-12-26', actualDate: '2026-12-24', reason: 'Weihnachten II' },
        ],
      },
      {
        ...ARRIVING,
        replacements: [
          { nominalDate: '2026-12-26', actualDate: '2026-12-27', reason: 'Weihnachten II' },
          { nominalDate: '2027-01-01', actualDate: '2027-01-02', reason: 'Neujahr' },
        ],
      },
    ),
  ],
  [
    'two tables agreeing about the day they share',
    rulesOf(
      {
        ...OUTGOING,
        replacements: [
          { nominalDate: '2026-12-26', actualDate: '2026-12-27', reason: 'Weihnachten II' },
        ],
      },
      {
        ...ARRIVING,
        replacements: [
          { nominalDate: '2026-12-26', actualDate: '2026-12-27', reason: 'Weihnachten II' },
          { nominalDate: '2027-01-01', actualDate: '2027-01-02', reason: 'Neujahr' },
        ],
      },
    ),
  ],
  ['a non-contiguous record with a year missing', rulesOf(OUTGOING, FUTURE)],
];

/** Every evening on which a boundary could be crossed in either direction. */
const EVENINGS = [
  '2026-01-02',
  '2026-01-04',
  '2026-12-18',
  '2026-12-20',
  '2026-12-23',
  '2026-12-25',
  '2026-12-26',
  '2026-12-27',
  '2026-12-31',
  '2027-01-01',
  '2027-01-03',
  '2027-12-31',
  '2028-01-02',
  '2028-12-24',
  '2029-01-04',
] as const;

describe('what the installed AR-009 alarm actually sends', () => {
  beforeEach(() => {
    fakeBrowser.reset();
  });

  describe.each(SCENARIOS)('given %s', (_label, rules) => {
    it.each(WEEKDAYS)(
      'never notifies a weekday-%i household about a day the current calculation does not',
      async (weekday) => {
        for (const evening of EVENINGS) {
          const sent = await frozenAlarm(rules, weekday, evening);

          if (sent.id === null) {
            // Saying nothing is always safe, and is what a narrower legacy window produces.
            continue;
          }

          const day = sent.id.slice(sent.id.lastIndexOf(':') + 1);
          const supported = authoritative(rules, weekday, day);

          expect(
            supported.length,
            `frozen alarm notified about ${day} (${sent.title}) with nothing supported there`,
          ).toBeGreaterThan(0);

          // The bin named in the title has to be one the current calculation puts on that day.
          const bins = supported.map((tuple) => tuple.split(':')[1]);
          const named = bins.some((bin) =>
            sent.title === null
              ? false
              : sent.title.includes(bin === 'bio' ? 'Biotonne' : 'Restabfall'),
          );

          expect(named, `frozen alarm named ${sent.title} on ${day}, supported: ${bins}`).toBe(
            true,
          );
        }
      },
    );
  });
});

describe('the boundary the closure review found', () => {
  const crossing = rulesOf({
    ...OUTGOING,
    replacements: [
      { nominalDate: '2026-12-26', actualDate: '2026-12-27', reason: 'Weihnachten II' },
    ],
  });

  it('sends nothing on the evening before the nominal date it no longer collects', async () => {
    expect(await frozenAlarm(crossing, 6, '2026-12-25')).toEqual(nothingNotified);
  });

  it('is the exact notification revision 2 sent, and no longer does', async () => {
    const sent = await frozenAlarm(crossing, 6, '2026-12-25');

    // Revision 2 sent `koblenz-stadtmitte:2026-12-26` / `Morgen: Biotonne` here.
    expect(sent.id).not.toBe('koblenz-stadtmitte:2026-12-26');
  });

  it('keeps the published row in the response rather than dropping it', () => {
    const projected = legacyHouseholdProjection(crossing, eveningOf('2026-12-25'));

    expect(projected.coverage).toEqual({ from: '2026-01-01', to: '2026-12-26' });
    expect(projected.replacements).toEqual([
      { nominalDate: '2026-12-26', actualDate: '2026-12-27', reason: 'Weihnachten II' },
    ]);
    expect(projected.verification).toBe('verified');
  });

  it('still reminds about every ordinary day before the boundary', async () => {
    // Saturday 2026-12-19 is ISO 2026-W51, odd: Restabfall, unmoved and inside the window.
    const sent = await frozenAlarm(crossing, 6, '2026-12-18');

    expect(sent.id).toBe('koblenz-stadtmitte:2026-12-19');
    expect(sent.title).toBe('Morgen: Restabfall');
    expect(await revisedAlarm(crossing, 6, '2026-12-18')).toEqual(sent);
  });

  it('reminds about a moved collection whose landing stays inside the window', async () => {
    const inside = rulesOf({
      ...OUTGOING,
      replacements: [
        { nominalDate: '2026-12-26', actualDate: '2026-12-23', reason: 'Weihnachten II' },
      ],
    });
    const sent = await frozenAlarm(inside, 6, '2026-12-22');

    expect(sent.id).toBe('koblenz-stadtmitte:2026-12-23');
    expect(await revisedAlarm(inside, 6, '2026-12-22')).toEqual(sent);
  });

  it('says nothing about the nominal date a collection was moved off', async () => {
    const inside = rulesOf({
      ...OUTGOING,
      replacements: [
        { nominalDate: '2026-12-26', actualDate: '2026-12-23', reason: 'Weihnachten II' },
      ],
    });

    expect(await frozenAlarm(inside, 6, '2026-12-25')).toEqual(nothingNotified);
    expect(await revisedAlarm(inside, 6, '2026-12-25')).toEqual(nothingNotified);
  });

  it('does not restore the Monday the future table moves to New Year’s Day', async () => {
    const sent = await frozenAlarm(rulesOf(OUTGOING, FUTURE), 1, '2028-01-02');

    expect(sent).toEqual(nothingNotified);
  });
});

describe('evidence a legacy client cannot be given safely', () => {
  it('sends nothing when the editions disagree about the operator’s time zone', async () => {
    const mixed = rulesOf(OUTGOING, { ...ARRIVING, source: { ...SOURCE, timeZone: 'UTC' } });

    // The revised alarm refuses this evidence outright; the projection must not let the old one act.
    expect(await revisedAlarm(mixed, 6, '2026-12-25')).toEqual(nothingNotified);
    expect(await frozenAlarm(mixed, 6, '2026-12-25')).toEqual(nothingNotified);
  });

  it('omits the projection entirely in that case, which the old client reads as unavailable', () => {
    const mixed = rulesOf(OUTGOING, { ...ARRIVING, source: { ...SOURCE, timeZone: 'UTC' } });
    const projected = legacyHouseholdProjection(mixed, eveningOf('2026-12-25'));

    expect(projected.coverage).toBeUndefined();
    expect(projected.parity).toBeUndefined();
    expect(projected.source).toBeUndefined();
    expect(FrozenResponse.safeParse(projected).success).toBe(false);
    // The editions themselves are still served, for a client that can read them.
    expect(projected.editions).toHaveLength(2);
  });

  it('still projects when every edition names the same zone', () => {
    const projected = legacyHouseholdProjection(
      rulesOf(OUTGOING, ARRIVING),
      eveningOf('2026-12-25'),
    );

    expect(projected.source?.timeZone).toBe('Europe/Berlin');
    expect(FrozenResponse.safeParse(projected).success).toBe(true);
  });
});
