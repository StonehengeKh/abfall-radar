import { render, screen, within } from '@testing-library/react';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HOUSEHOLD_SETUP_STORAGE_KEY,
  HOUSEHOLD_SETUP_VERSION,
} from '@/src/adapters/household-setup-store';
import type { HouseholdRules } from '@/src/adapters/schedule-gateway';
import { AppShell } from '@/src/app/app';
import { stateCopy } from '@/src/app/copy';
import { ThemeProvider } from '@/src/app/theme';
import { LocaleProvider } from '@/src/i18n/context';
import { MESSAGES as messages } from '@/src/i18n/messages';
import type { AppViewState } from '@/src/schedule/view-state';
import {
  AREA_ID,
  area,
  areas,
  CATALOGUE_SINGLE,
  CITY_ID,
  curbside,
  events,
  PROVIDER_ID,
} from '@/src/test/fixtures';
import { createHarness, FakeClock, fail, type Harness, ok } from '@/src/test/harness';
import { setViewportWidth } from '@/src/test/viewport';

/**
 * The page heading, its intro and the polite announcement, decided from what the page shows.
 *
 * The defect: the copy followed the **official** response alone, so a page listing a calculated Restabfall said
 * "Keine Termine im angezeigten Zeitraum" in its heading and announced the same to a screen reader. Every case
 * here renders the real application — controller, fake transport, household hook, schedule surface — and
 * asserts the heading, the live region and the rows together.
 */

const at = '2026-08-12T08:00:00Z';
const REQUESTED = { from: '2026-08-13', to: '2026-11-11' } as const;
const NOVEMBER_UNREAD = [
  { from: '2026-08-13', to: '2026-10-31', state: 'fresh' },
  { from: '2026-11-01', to: '2026-11-11', state: 'unavailable' },
] as const;

const RULES: HouseholdRules = {
  providerId: PROVIDER_ID,
  cityId: 'koblenz',
  editions: [
    {
      editionId: 'koblenz-2026',
      weekYear: 2026,
      coverage: { from: '2026-01-01', to: '2026-12-26' },
      replacementAuthority: { from: '2026-01-01', to: '2026-12-26' },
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
      revision: '2026.1',
      announcementsReviewedThrough: '2026-09-23',
      checks: { table: 'verified', parityRule: 'verified', tableLink: 'verified' },
      verification: 'verified',
    },
  ],
  checkedAt: '2026-09-23T08:00:00.000Z',
};

type Locale = 'de' | 'en' | 'uk' | 'ru';

const renderApp = (harness: Harness, locale: Locale) => {
  const tree = () => (
    <LocaleProvider initial={locale}>
      <ThemeProvider>
        <AppShell
          controller={harness.controller}
          householdGateway={harness.gateway}
          snapshot={harness.snapshot()}
        />
      </ThemeProvider>
    </LocaleProvider>
  );
  const view = render(tree());

  harness.controller.subscribe(() => view.rerender(tree()));
};

interface Scenario {
  readonly official: readonly Record<string, unknown>[];
  readonly periods?: readonly { from: string; to: string; state: string }[];
  /** A confirmed weekday, so calculated collections are shown; `null` leaves the household off. */
  readonly weekday?: number | null;
  readonly rules?: 'ok' | 'fail';
  readonly locale?: Locale;
  /** The official request fails outright. */
  readonly officialFails?: boolean;
}

const open = async ({
  official,
  periods,
  weekday = null,
  rules = 'ok',
  locale = 'de',
  officialFails = false,
}: Scenario) => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(at) });
  act(() => setViewportWidth(320));

  if (weekday !== null) {
    window.localStorage.setItem(
      HOUSEHOLD_SETUP_STORAGE_KEY,
      JSON.stringify({
        version: HOUSEHOLD_SETUP_VERSION,
        profile: 'both',
        providerId: PROVIDER_ID,
        serviceAreaId: AREA_ID,
        weekday,
      }),
    );
  }

  const harness = createHarness({ clock: new FakeClock(at) });

  harness.gateway
    .queueProviders(ok(CATALOGUE_SINGLE))
    .queueAreas(ok(areas(area())))
    .queueEvents(
      officialFails
        ? fail({
            kind: 'problem',
            operation: 'listCollectionEvents',
            status: 503,
            code: 'UPSTREAM_SOURCE_UNAVAILABLE',
            requestId: 'req-events',
          })
        : ok(events(official, { range: REQUESTED, ...(periods === undefined ? {} : { periods }) })),
    )
    .replaceHouseholdRules(
      rules === 'ok'
        ? ok({ data: RULES })
        : fail({ kind: 'network', operation: 'getHouseholdRules' }),
    );
  renderApp(harness, locale);
  harness.controller.start();
  await harness.flush();
  harness.controller.selectCity(CITY_ID);
  await harness.flush();
  harness.controller.selectArea(AREA_ID);
  harness.controller.confirm();
  await harness.flush();
  // The household rules are read after the schedule is accepted.
  await act(async () => {
    await harness.flush();
  });

  return harness;
};

const heading = () => screen.getAllByRole('heading', { level: 2 })[0]?.textContent;
const announced = () => screen.getByTestId('live-region').textContent;
const calculatedRows = () => screen.queryAllByText(/berechnet/i);

const DE = messages.de;

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  window.localStorage.clear();
});

describe('the page copy agrees with what is shown', () => {
  it('official collections only: the live copy', async () => {
    await open({ official: [curbside({ date: '2026-08-14' })] });

    expect(heading()).toBe(DE.states.live.heading);
    expect(announced()).toBe(DE.states.live.announcement);
  });

  it('calculated collections only, every day read: never "no collections"', async () => {
    await open({ official: [], weekday: 4 });

    expect(calculatedRows().length).toBeGreaterThan(0);
    expect(heading()).toBe(DE.calculatedOnly.heading);
    expect(announced()).toBe(DE.calculatedOnly.announcement);
    expect(document.body).not.toHaveTextContent(DE.states.empty.heading);
  });

  it('official and calculated collections: the live copy', async () => {
    await open({ official: [curbside({ date: '2026-08-14' })], weekday: 4 });

    expect(calculatedRows().length).toBeGreaterThan(0);
    expect(heading()).toBe(DE.states.live.heading);
  });

  it('calculated collections with official days unread: the gap stays named', async () => {
    await open({ official: [], periods: NOVEMBER_UNREAD, weekday: 4 });

    expect(heading()).toBe(DE.calculatedOnlyIncomplete.heading);
    expect(announced()).toBe(DE.calculatedOnlyIncomplete.announcement);
    expect(document.body).not.toHaveTextContent(DE.emptyIncomplete.heading);
    expect(screen.getByTestId('schedule-uncovered')).toBeInTheDocument();
  });

  it.each([undefined, 4])(
    'does not announce disputed days as a load failure (weekday %s)',
    async (weekday) => {
      await open({
        official: [],
        periods: [NOVEMBER_UNREAD[0], { ...NOVEMBER_UNREAD[1], state: 'invalid' }],
        ...(weekday === undefined ? {} : { weekday }),
      });

      expect(announced()).toContain('Der Kalender zeigt nicht alle angefragten Tage.');
      expect(screen.getByTestId('schedule-uncovered')).toHaveTextContent(
        'konnten nicht bestätigt werden',
      );
    },
  );

  it('official source unavailable: the failure, and no claim about collections', async () => {
    await open({ official: [], officialFails: true, weekday: 4 });

    expect(heading()).toBe(DE.states.error.heading);
    expect(document.body).not.toHaveTextContent(DE.states.empty.heading);
    expect(document.body).not.toHaveTextContent(DE.calculatedOnly.heading);
  });

  it('nothing at all, every day read: the empty copy', async () => {
    await open({ official: [] });

    expect(heading()).toBe(DE.states.empty.heading);
    expect(announced()).toBe(DE.states.empty.announcement);
  });

  it('nothing at all, some days unread: the incomplete empty copy', async () => {
    await open({ official: [], periods: NOVEMBER_UNREAD });

    expect(heading()).toBe(DE.emptyIncomplete.heading);
    expect(announced()).toBe(DE.emptyIncomplete.announcement);
  });

  it('household rules unavailable: back to what the official answer says', async () => {
    await open({ official: [], weekday: 4, rules: 'fail' });

    expect(calculatedRows()).toHaveLength(0);
    expect(heading()).toBe(DE.states.empty.heading);
  });

  it.each(['en', 'uk', 'ru'] as const)('says the same in %s', async (locale) => {
    await open({ official: [], periods: NOVEMBER_UNREAD, weekday: 4, locale });

    const copy = messages[locale];

    expect(heading()).toBe(copy.calculatedOnlyIncomplete.heading);
    expect(announced()).toBe(copy.calculatedOnlyIncomplete.announcement);
    expect(within(document.body).queryByText(copy.emptyIncomplete.heading)).toBeNull();
  });
});

describe('the copy rule itself', () => {
  const emptyView = (uncovered: number) =>
    ({
      kind: 'empty',
      schedule: { uncovered: Array.from({ length: uncovered }, () => ({})) },
    }) as unknown as AppViewState;

  it.each(['de', 'en', 'uk', 'ru'] as const)(
    'never pairs shown calculated dates with "no collections" (%s)',
    (locale) => {
      const copy = messages[locale];

      expect(stateCopy(copy, emptyView(0), 1)).toBe(copy.calculatedOnly);
      expect(stateCopy(copy, emptyView(1), 1)).toBe(copy.calculatedOnlyIncomplete);
      expect(stateCopy(copy, emptyView(0), 0)).toBe(copy.states.empty);
      expect(stateCopy(copy, emptyView(1), 0)).toBe(copy.emptyIncomplete);

      for (const variant of [copy.calculatedOnly, copy.calculatedOnlyIncomplete]) {
        for (const text of [variant.heading, variant.body, variant.announcement]) {
          expect(text.trim().length).toBeGreaterThan(0);
        }

        expect(variant.heading).not.toBe(copy.states.empty.heading);
        expect(variant.heading).not.toBe(copy.emptyIncomplete.heading);
      }
    },
  );
});
