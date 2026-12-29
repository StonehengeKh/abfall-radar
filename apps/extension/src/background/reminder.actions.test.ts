import type { CollectionEvent } from '@abfall-radar/domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing';
import type { HouseholdRulesSummary, RestoredSchedulePayload } from '@/src/messaging/contract';
import { resetReminderMemory } from '@/src/storage/reminder-state';
import { defaultSettings, type HouseholdSetup } from '@/src/storage/settings';
import { writeSettings } from '@/src/storage/settings-repository';
import {
  curbsideEvent,
  OFFICIAL_AREA_ID,
  OFFICIAL_PROVIDER_ID,
  restoredSchedule,
} from '@/src/test/fixtures';
import type { Gateway } from './gateway';
import { CURBSIDE_REMINDER_MESSAGE, reminderNotificationFor, showReminder } from './reminder';

/**
 * What one notification tells somebody to do when more than one kind of collection is due the same morning.
 *
 * Four things are kept apart here and asserted apart: the waste category (the title), the collection method
 * (curbside or a mobile drop-off), the presentation (one notification per area and morning), and the action that
 * applies to each category. The defect this pins down is the one where a single instruction — the curbside
 * sentence of whichever event sorted first — was applied to every category in the title, including hazardous
 * waste that must never be left at the kerb.
 *
 * Every case runs the real `showReminder` against the real `fakeBrowser` notification API, and asserts the exact
 * payload it was handed. The drop-off windows and places are the operator's own, read from the published files on
 * 2026-12-20: Pfaffendorf 2026-04-11 (Gelber Sack, and Schadstoffe / Elektrokleinteile at Kirmesplatz (Emser
 * Straße) 09:00–11:00 UTC), and Karthause 1 2027-01-23 (two windows: Feuerwehrgerätehaus (Simmerner Straße)
 * 07:00–09:00 UTC and Am Löwentor 10:00–12:00 UTC). The expected sentences are written out by hand here rather
 * than built by the code under test.
 */

const SELECTION = { providerId: OFFICIAL_PROVIDER_ID, serviceAreaId: OFFICIAL_AREA_ID } as const;

const ALL_TYPES = [
  'residual',
  'bio',
  'paper',
  'yellow_bag',
  'green_waste',
  'small_electronics',
  'hazardous',
  'christmas_tree',
] as const;

type DropOffType = 'hazardous' | 'small_electronics';

const dropOff = (
  date: string,
  wasteType: DropOffType,
  startsAt: string,
  endsAt: string,
  place: string,
) => ({
  id: `${OFFICIAL_PROVIDER_ID}-${OFFICIAL_AREA_ID}-${wasteType}-${date}-${startsAt}-${place}`,
  serviceAreaId: OFFICIAL_AREA_ID,
  wasteType,
  date,
  title: 'Schadstoffe / Elektrokleinteile',
  source: 'municipal_ics' as const,
  collectionMode: 'mobile_drop_off' as const,
  timing: { kind: 'time_window' as const, startsAt, endsAt, timeZone: 'Europe/Berlin' },
  location: { name: place },
});

/** Pfaffendorf, Saturday 2026-04-11: one drop-off for both categories, 11:00–13:00 Berlin summer time. */
const PFAFFENDORF = {
  hazardous: dropOff(
    '2026-04-11',
    'hazardous',
    '2026-04-11T09:00:00Z',
    '2026-04-11T11:00:00Z',
    'Kirmesplatz (Emser Straße)',
  ),
  electronics: dropOff(
    '2026-04-11',
    'small_electronics',
    '2026-04-11T09:00:00Z',
    '2026-04-11T11:00:00Z',
    'Kirmesplatz (Emser Straße)',
  ),
  yellowBag: curbsideEvent('2026-04-11', 'yellow_bag'),
} as const;

const PFAFFENDORF_WINDOW = '11:00 UTC+02:00–13:00 UTC+02:00 (Europe/Berlin)';

/** Karthause 1, Saturday 2027-01-23: the same two categories in two separate windows at two places. */
const KARTHAUSE = {
  earlyHazardous: dropOff(
    '2027-01-23',
    'hazardous',
    '2027-01-23T07:00:00Z',
    '2027-01-23T09:00:00Z',
    'Feuerwehrgerätehaus (Simmerner Straße)',
  ),
  earlyElectronics: dropOff(
    '2027-01-23',
    'small_electronics',
    '2027-01-23T07:00:00Z',
    '2027-01-23T09:00:00Z',
    'Feuerwehrgerätehaus (Simmerner Straße)',
  ),
  lateHazardous: dropOff(
    '2027-01-23',
    'hazardous',
    '2027-01-23T10:00:00Z',
    '2027-01-23T12:00:00Z',
    'Am Löwentor',
  ),
  lateElectronics: dropOff(
    '2027-01-23',
    'small_electronics',
    '2027-01-23T10:00:00Z',
    '2027-01-23T12:00:00Z',
    'Am Löwentor',
  ),
} as const;

const RANGE_2026 = { from: '2026-01-01', to: '2026-12-31' };
const RANGE_2027 = { from: '2027-01-01', to: '2027-12-31' };

const restoredWith = (
  events: readonly (ReturnType<typeof dropOff> | ReturnType<typeof curbsideEvent>)[],
  range: { from: string; to: string },
): RestoredSchedulePayload =>
  restoredSchedule({
    events: [...events],
    servedRange: range,
    displayRange: range,
    requestedRange: range,
  });

/** Koblenz household rules with one edition whose parity puts Bio on even ISO weeks. */
const householdRules = (weekYear: number, from: string, to: string): HouseholdRulesSummary => ({
  providerId: OFFICIAL_PROVIDER_ID,
  cityId: 'koblenz',
  editions: [
    {
      editionId: `koblenz-${weekYear}`,
      weekYear,
      coverage: { from, to },
      replacementAuthority: { from, to },
      parity: { even: 'bio', odd: 'residual' },
      replacements: [],
      source: {
        name: 'Kommunaler Servicebetrieb',
        attribution: 'Kommunaler Servicebetrieb, Koblenz',
        landingPageUrl: 'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine/',
        replacementsSourceUrl: 'https://servicebetrieb.koblenz.de/downloads/x.jpg',
        parityRuleSourceUrl:
          'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine/',
        timeZone: 'Europe/Berlin',
      },
      revision: `${weekYear}.1`,
      announcementsReviewedThrough: `${weekYear - 1}-09-23`,
      checks: { table: 'verified', parityRule: 'verified', tableLink: 'verified' },
      verification: 'verified',
    },
  ],
  checkedAt: `${weekYear - 1}-09-23T08:00:00.000Z`,
});

const gatewayWith = (
  restored: RestoredSchedulePayload | null,
  rules: HouseholdRulesSummary | null,
): Gateway => {
  const unreachable = {
    ok: false,
    failure: { kind: 'network', operation: 'listProviders' },
  } as const;

  return {
    handle: vi.fn<Gateway['handle']>(),
    listCities: vi
      .fn<Gateway['listCities']>()
      .mockResolvedValue({ ok: false, failure: { kind: 'network', operation: 'listCities' } }),
    listProviders: vi.fn<Gateway['listProviders']>().mockResolvedValue(unreachable),
    listServiceAreas: vi.fn<Gateway['listServiceAreas']>().mockResolvedValue(unreachable),
    listCollectionEvents: vi.fn<Gateway['listCollectionEvents']>().mockResolvedValue(unreachable),
    getHouseholdRules: vi
      .fn<Gateway['getHouseholdRules']>()
      .mockResolvedValue(
        rules === null
          ? { ok: false, failure: { kind: 'network', operation: 'getHouseholdRules' } }
          : { ok: true, data: rules },
      ),
    restoreCachedSchedule: vi.fn<Gateway['restoreCachedSchedule']>().mockResolvedValue(restored),
    invalidateCachedSchedule: vi
      .fn<Gateway['invalidateCachedSchedule']>()
      .mockResolvedValue(undefined),
  };
};

interface Shown {
  readonly id: string;
  readonly title: string;
  readonly message: string;
}

/** Runs the real reminder once and returns every notification it handed to the browser API. */
const remind = async ({
  at,
  restored,
  household = null,
  rules = null,
}: {
  at: string;
  restored: RestoredSchedulePayload | null;
  household?: HouseholdSetup | null;
  rules?: HouseholdRulesSummary | null;
}): Promise<Shown[]> => {
  await writeSettings({
    ...defaultSettings,
    selection: SELECTION,
    visibleWasteTypes: [...ALL_TYPES],
    household,
  });

  const created = vi.spyOn(fakeBrowser.notifications, 'create');

  await showReminder({ gateway: gatewayWith(restored, rules), now: () => new Date(at) });

  const shown = created.mock.calls.map((call) => {
    const [id, options] = call as unknown as [string, { title: string; message: string }];

    return { id, title: options.title, message: options.message };
  });

  created.mockRestore();

  return shown;
};

/** Every sentence of a message, so an instruction can be checked against the categories it names. */
const sentencesOf = (message: string): string[] =>
  message
    .split(/(?<=\.)\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== '');

/** Words that instruct curbside placement, in any wording this notification has used or might. */
const CURBSIDE_WORDS = /bereitstellen|Heute Abend|an die Straße|rausstellen/i;

const CALCULATED = 'Berechnet aus den Regeln des Betriebs und deinem bestätigten Abfuhrtag.';

afterEach(() => {
  vi.restoreAllMocks();
  fakeBrowser.reset();
});

describe('unreadable settings at alarm time', () => {
  it.each([1, 2])(
    'skips the alarm when settings read %i fails and leaves the next run eligible',
    async (failedRead) => {
      await writeSettings({
        ...defaultSettings,
        selection: SELECTION,
        household: { ...SELECTION, profile: 'both', weekday: 6 },
      });
      const get = fakeBrowser.storage.local.get.bind(fakeBrowser.storage.local);
      let reads = 0;
      vi.spyOn(fakeBrowser.storage.local, 'get').mockImplementation(async (key) => {
        if (JSON.stringify(key ?? null).includes('settings') && ++reads === failedRead)
          throw Error('private storage detail');
        return get(key);
      });
      const create = vi.spyOn(fakeBrowser.notifications, 'create');
      const logger = { warn: vi.fn() };
      const run = () =>
        showReminder({
          logger,
          now: () => new Date('2026-04-10T16:00:00Z'),
          gateway: gatewayWith(
            restoredWith([], RANGE_2026),
            householdRules(2026, '2026-01-01', '2026-12-26'),
          ),
        });
      await run();
      expect(reads).toBe(failedRead);
      expect(create).not.toHaveBeenCalled();
      expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('private storage detail');
      await run();
      expect(create).toHaveBeenCalledOnce();
    },
  );
});
describe('one category, one action', () => {
  it('official curbside alone: the curbside sentence, exactly as before', async () => {
    const shown = await remind({
      at: '2026-04-10T16:00:00Z',
      restored: restoredWith([PFAFFENDORF.yellowBag], RANGE_2026),
    });

    expect(shown).toEqual([
      {
        id: `${OFFICIAL_AREA_ID}:2026-04-11`,
        title: 'Morgen: Gelber Sack',
        message: CURBSIDE_REMINDER_MESSAGE,
      },
    ]);
  });

  it('household curbside alone: the curbside sentence and the calculation disclosure', async () => {
    // Saturday 2026-04-11 is ISO 2026-W15, odd: Restabfall under this parity.
    const shown = await remind({
      at: '2026-04-10T16:00:00Z',
      restored: restoredWith([], RANGE_2026),
      household: { ...SELECTION, profile: 'both' as const, weekday: 6 },
      rules: householdRules(2026, '2026-01-01', '2026-12-26'),
    });

    expect(shown).toEqual([
      {
        id: `${OFFICIAL_AREA_ID}:2026-04-11`,
        title: 'Morgen: Restabfall',
        message: `${CURBSIDE_REMINDER_MESSAGE} ${CALCULATED}`,
      },
    ]);
  });

  it('hazardous alone: taken to the drop-off, never put out', async () => {
    const shown = await remind({
      at: '2026-04-10T16:00:00Z',
      restored: restoredWith([PFAFFENDORF.hazardous], RANGE_2026),
    });

    expect(shown).toEqual([
      {
        id: `${OFFICIAL_AREA_ID}:2026-04-11`,
        title: 'Morgen: Schadstoffe',
        message: `Mobile Annahmestelle: Kirmesplatz (Emser Straße). Geöffnet ${PFAFFENDORF_WINDOW}. Bitte selbst dorthin bringen.`,
      },
    ]);
    expect(shown[0]?.message).not.toMatch(CURBSIDE_WORDS);
  });

  it('electrical alone: taken to the drop-off, never put out', async () => {
    const shown = await remind({
      at: '2026-04-10T16:00:00Z',
      restored: restoredWith([PFAFFENDORF.electronics], RANGE_2026),
    });

    expect(shown).toEqual([
      {
        id: `${OFFICIAL_AREA_ID}:2026-04-11`,
        title: 'Morgen: Elektrokleinteile',
        message: `Mobile Annahmestelle: Kirmesplatz (Emser Straße). Geöffnet ${PFAFFENDORF_WINDOW}. Bitte selbst dorthin bringen.`,
      },
    ]);
    expect(shown[0]?.message).not.toMatch(CURBSIDE_WORDS);
  });
});

describe('several categories with one shared action', () => {
  it('hazardous with electrical at one place and window: one drop-off sentence, both named', async () => {
    const shown = await remind({
      at: '2026-04-10T16:00:00Z',
      restored: restoredWith([PFAFFENDORF.electronics, PFAFFENDORF.hazardous], RANGE_2026),
    });

    expect(shown).toEqual([
      {
        id: `${OFFICIAL_AREA_ID}:2026-04-11`,
        title: 'Morgen: Schadstoffe und Elektrokleinteile',
        message: `Mobile Annahmestelle: Kirmesplatz (Emser Straße). Geöffnet ${PFAFFENDORF_WINDOW}. Bitte selbst dorthin bringen.`,
      },
    ]);
  });

  it('is the same notification whichever order the schedule lists them in', async () => {
    const forward = await remind({
      at: '2026-04-10T16:00:00Z',
      restored: restoredWith([PFAFFENDORF.hazardous, PFAFFENDORF.electronics], RANGE_2026),
    });

    // A fresh worker: storage and, since revision 3, the memory of a submitted morning.
    fakeBrowser.reset();
    resetReminderMemory();

    const backward = await remind({
      at: '2026-04-10T16:00:00Z',
      restored: restoredWith([PFAFFENDORF.electronics, PFAFFENDORF.hazardous], RANGE_2026),
    });

    expect(forward).toEqual(backward);
  });
});

describe('categories whose actions differ', () => {
  it.each(['grey', 'unsure', null] as const)(
    'keeps official actions if confirmation changes to %s during retrieval',
    async (profile) => {
      const household = { ...SELECTION, profile: 'both' as const, weekday: 6 as const };
      const settings = {
        ...defaultSettings,
        selection: SELECTION,
        household,
        visibleWasteTypes: [...ALL_TYPES],
      };
      await writeSettings(settings);
      const gateway = gatewayWith(
        restoredWith(
          [PFAFFENDORF.hazardous, PFAFFENDORF.yellowBag, PFAFFENDORF.electronics],
          RANGE_2026,
        ),
        null,
      );
      const created = vi.spyOn(fakeBrowser.notifications, 'create');
      const changed = vi.fn(async () => {
        await writeSettings({ ...settings, household: { ...household, profile } });
        return { ok: true as const, data: householdRules(2026, '2026-01-01', '2026-12-26') };
      });
      await showReminder({
        gateway: { ...gateway, getHouseholdRules: changed },
        now: () => new Date('2026-04-10T16:00:00Z'),
      });
      expect(changed).toHaveBeenCalledOnce();
      expect(created).toHaveBeenCalledWith(
        `${OFFICIAL_AREA_ID}:2026-04-11`,
        expect.objectContaining({
          title: 'Morgen: Gelber Sack, Schadstoffe und Elektrokleinteile',
          message:
            'Gelber Sack: heute Abend zur Abholung bereitstellen. ' +
            `Schadstoffe und Elektrokleinteile: Mobile Annahmestelle Kirmesplatz (Emser Straße), geöffnet ${PFAFFENDORF_WINDOW}. Bitte selbst dorthin bringen.`,
        }),
      );
    },
  );

  it('curbside and drop-off on one morning: each category gets its own action, none borrows another', async () => {
    const shown = await remind({
      at: '2026-04-10T16:00:00Z',
      restored: restoredWith(
        [PFAFFENDORF.hazardous, PFAFFENDORF.yellowBag, PFAFFENDORF.electronics],
        RANGE_2026,
      ),
    });

    expect(shown).toEqual([
      {
        id: `${OFFICIAL_AREA_ID}:2026-04-11`,
        title: 'Morgen: Gelber Sack, Schadstoffe und Elektrokleinteile',
        message:
          'Gelber Sack: heute Abend zur Abholung bereitstellen. ' +
          `Schadstoffe und Elektrokleinteile: Mobile Annahmestelle Kirmesplatz (Emser Straße), geöffnet ${PFAFFENDORF_WINDOW}. Bitte selbst dorthin bringen.`,
      },
    ]);

    // Independently of the exact wording: no sentence that tells somebody to put something out names a
    // drop-off category, and the drop-off is named with its place and window.
    for (const sentence of sentencesOf(shown[0]?.message ?? '')) {
      if (/bereitstellen|Heute Abend/i.test(sentence)) {
        expect(sentence).not.toMatch(/Schadstoffe|Elektrokleinteile/);
      }
    }
  });

  it('a calculated bin with an official drop-off: the disclosure covers only the calculated bin', async () => {
    // Saturday 2027-01-23 is ISO 2027-W03, odd: Restabfall under this parity.
    const shown = await remind({
      at: '2027-01-22T17:00:00Z',
      restored: restoredWith([KARTHAUSE.lateHazardous, KARTHAUSE.lateElectronics], RANGE_2027),
      household: { ...SELECTION, profile: 'both' as const, weekday: 6 },
      rules: householdRules(2027, '2027-01-04', '2027-12-26'),
    });

    expect(shown).toEqual([
      {
        id: `${OFFICIAL_AREA_ID}:2027-01-23`,
        title: 'Morgen: Restabfall, Schadstoffe und Elektrokleinteile',
        message:
          'Restabfall: heute Abend zur Abholung bereitstellen. ' +
          'Berechnet aus den Regeln des Betriebs und deinem bestätigten Abfuhrtag: Restabfall. ' +
          'Schadstoffe und Elektrokleinteile: Mobile Annahmestelle Am Löwentor, geöffnet 11:00 UTC+01:00–13:00 UTC+01:00 (Europe/Berlin). Bitte selbst dorthin bringen.',
      },
    ]);
  });

  it('an official and a calculated curbside bin: one action, the disclosure scoped to the calculated one', async () => {
    const shown = await remind({
      at: '2026-04-10T16:00:00Z',
      restored: restoredWith([PFAFFENDORF.yellowBag], RANGE_2026),
      household: { ...SELECTION, profile: 'both' as const, weekday: 6 },
      rules: householdRules(2026, '2026-01-01', '2026-12-26'),
    });

    expect(shown).toEqual([
      {
        id: `${OFFICIAL_AREA_ID}:2026-04-11`,
        title: 'Morgen: Restabfall und Gelber Sack',
        message: `${CURBSIDE_REMINDER_MESSAGE} Berechnet aus den Regeln des Betriebs und deinem bestätigten Abfuhrtag: Restabfall.`,
      },
    ]);
  });
});

describe('one category twice', () => {
  it('names each category once in the title and keeps both drop-off windows, neither preferred', async () => {
    // The operator publishes two separate windows at two places. Whether either one is enough is not stated
    // anywhere, so the notification states both exactly as published and claims nothing about choosing.
    const shown = await remind({
      at: '2027-01-22T17:00:00Z',
      restored: restoredWith(
        [
          KARTHAUSE.lateHazardous,
          KARTHAUSE.earlyElectronics,
          KARTHAUSE.lateElectronics,
          KARTHAUSE.earlyHazardous,
        ],
        RANGE_2027,
      ),
    });

    expect(shown).toEqual([
      {
        id: `${OFFICIAL_AREA_ID}:2027-01-23`,
        title: 'Morgen: Schadstoffe und Elektrokleinteile',
        message:
          'Schadstoffe und Elektrokleinteile: Mobile Annahmestelle Feuerwehrgerätehaus (Simmerner Straße), geöffnet 08:00 UTC+01:00–10:00 UTC+01:00 (Europe/Berlin). Bitte selbst dorthin bringen. ' +
          'Schadstoffe und Elektrokleinteile: Mobile Annahmestelle Am Löwentor, geöffnet 11:00 UTC+01:00–13:00 UTC+01:00 (Europe/Berlin). Bitte selbst dorthin bringen.',
      },
    ]);
  });

  it('names one collection listed twice once', async () => {
    const shown = await remind({
      at: '2026-04-10T16:00:00Z',
      restored: restoredWith([PFAFFENDORF.hazardous, PFAFFENDORF.hazardous], RANGE_2026),
    });

    expect(shown.map((notification) => notification.title)).toEqual(['Morgen: Schadstoffe']);
  });

  it('is shown once per morning however often the alarm fires', async () => {
    const restored = restoredWith(
      [PFAFFENDORF.hazardous, PFAFFENDORF.yellowBag, PFAFFENDORF.electronics],
      RANGE_2026,
    );
    const first = await remind({ at: '2026-04-10T16:00:00Z', restored });
    const second = await remind({ at: '2026-04-10T16:30:00Z', restored });

    expect(first).toHaveLength(1);
    expect(second).toEqual([]);
  });
});

describe('action information that cannot be stated', () => {
  const CURBSIDE: CollectionEvent = {
    id: 'yellow',
    districtId: OFFICIAL_AREA_ID,
    type: 'yellow_bag',
    date: '2026-04-11',
    title: 'Gelber Sack',
    source: 'municipal_ics',
    collectionMode: 'curbside',
    timing: { kind: 'all_day' },
  };
  const UNFORMATTABLE: CollectionEvent = {
    id: 'hazardous',
    districtId: OFFICIAL_AREA_ID,
    type: 'hazardous',
    date: '2026-04-11',
    title: 'Schadstoffe',
    source: 'municipal_ics',
    collectionMode: 'mobile_drop_off',
    timing: {
      kind: 'time_window',
      startsAt: '2026-04-11T09:00:00Z',
      endsAt: '2026-04-11T11:00:00Z',
      timeZone: 'Not/A_Zone',
    },
    location: { name: 'Kirmesplatz (Emser Straße)' },
  };

  // Revision 1 withheld the whole notification here. Review §4 asks for independently valid categories to be kept:
  // the drop-off it cannot give a window for is left out — from the title too, so Schadstoffe is never named next to
  // the curbside sentence, nor without a window — and the Gelber Sack due that morning is still announced.
  it('leaves out only the drop-off it cannot give a window for, and keeps what it can state', () => {
    expect(reminderNotificationFor([CURBSIDE, UNFORMATTABLE], new Set())).toEqual({
      title: 'Morgen: Gelber Sack',
      message: 'Heute Abend bereitstellen, damit morgen nichts vergessen wird.',
    });
    expect(reminderNotificationFor([UNFORMATTABLE], new Set())).toBeNull();
  });

  it('says nothing when nothing is due', () => {
    expect(reminderNotificationFor([], new Set())).toBeNull();
  });
});
