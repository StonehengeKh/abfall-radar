import { render, screen } from '@testing-library/react';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppShell } from '@/src/app/app';
import { ThemeProvider } from '@/src/app/theme';
import { LocaleProvider } from '@/src/i18n/context';
import {
  AREA_ID,
  area,
  areas,
  CATALOGUE_SINGLE,
  CITY_ID,
  curbside,
  events,
} from '@/src/test/fixtures';
import { createHarness, FakeClock, type Harness, ok } from '@/src/test/harness';
import { setViewportWidth } from '@/src/test/viewport';

const at = '2026-08-12T22:30:00Z';

const renderApp = (harness: Harness) => {
  const tree = () => (
    <LocaleProvider initial="de">
      <ThemeProvider>
        <AppShell controller={harness.controller} snapshot={harness.snapshot()} />
      </ThemeProvider>
    </LocaleProvider>
  );
  const view = render(tree());

  harness.controller.subscribe(() => view.rerender(tree()));
};

const reachSchedule = async (harness: Harness): Promise<void> => {
  harness.controller.start();
  await harness.flush();
  harness.controller.selectCity(CITY_ID);
  await harness.flush();
  harness.controller.selectArea(AREA_ID);
  harness.controller.confirm();
  await harness.flush();
};

/**
 * A schedule response that read only part of the requested range.
 *
 * At a year boundary one calendar can be read while the next cannot. The page presents the days that were
 * read and names the others with their dates and reason, first, so an empty stretch is never read as "no
 * collection in this period".
 */
const REQUESTED = { from: '2026-08-13', to: '2026-11-11' } as const;

const scheduledWith = async (periods: readonly { from: string; to: string; state: string }[]) => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(at) });
  act(() => setViewportWidth(320));

  const harness = createHarness({ clock: new FakeClock(at) });

  harness.gateway
    .queueProviders(ok(CATALOGUE_SINGLE))
    .queueAreas(ok(areas(area())))
    .queueEvents(
      ok(
        events([curbside({ date: '2026-08-14' }), curbside({ id: 'late', date: '2026-11-05' })], {
          range: REQUESTED,
          periods,
        }),
      ),
    );
  renderApp(harness);
  await reachSchedule(harness);

  return harness;
};

afterEach(() => {
  vi.useRealTimers();
});

describe('a schedule read in part', () => {
  const NOVEMBER_UNREADABLE = [
    { from: '2026-08-13', to: '2026-10-31', state: 'fresh' },
    { from: '2026-11-01', to: '2026-11-11', state: 'unavailable' },
  ];

  it('names the days that could not be loaded, before the schedule', async () => {
    await scheduledWith(NOVEMBER_UNREADABLE);

    const notice = screen.getByTestId('schedule-uncovered');

    expect(notice).toHaveTextContent(
      'Die offiziellen Termine für 01.11.2026 – 11.11.2026 konnten gerade nicht geladen werden.',
    );
    expect(
      notice.compareDocumentPosition(screen.getByTestId('next-collection')) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('shows the collections it read, and none from the days it did not', async () => {
    await scheduledWith(NOVEMBER_UNREADABLE);

    expect(screen.getByTestId('next-collection')).toHaveTextContent('14.08.2026');
    expect(screen.queryByText(/05\.11\.2026/)).not.toBeInTheDocument();
  });

  it('states the shown period as the days that were read', async () => {
    await scheduledWith(NOVEMBER_UNREADABLE);

    expect(document.body).toHaveTextContent(/13\.08\.2026 – 31\.10\.2026/);
  });

  it('says plainly when nothing is published yet for the later days', async () => {
    await scheduledWith([
      { from: '2026-08-13', to: '2026-10-31', state: 'fresh' },
      { from: '2026-11-01', to: '2026-11-11', state: 'not_published' },
    ]);

    expect(screen.getByTestId('schedule-uncovered')).toHaveTextContent(
      'Für 01.11.2026 – 11.11.2026 hat der Betrieb noch keine offiziellen Termine veröffentlicht.',
    );
  });

  it('shows no such notice when the whole range was read', async () => {
    await scheduledWith([{ ...REQUESTED, state: 'fresh' }]);

    expect(screen.queryByTestId('schedule-uncovered')).not.toBeInTheDocument();
  });

  it('never calls an incomplete empty schedule "nothing published" or "not a fault"', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(at) });
    act(() => setViewportWidth(320));

    const harness = createHarness({ clock: new FakeClock(at) });

    // Nothing in the days that were read; the rest could not be loaded.
    harness.gateway
      .queueProviders(ok(CATALOGUE_SINGLE))
      .queueAreas(ok(areas(area())))
      .queueEvents(ok(events([], { range: REQUESTED, periods: NOVEMBER_UNREADABLE })));
    renderApp(harness);
    await reachSchedule(harness);

    const page = document.body.textContent ?? '';

    expect(
      screen.getByRole('heading', { name: 'Keine Termine im angezeigten Zeitraum' }),
    ).toBeInTheDocument();
    expect(page).not.toContain('Das ist keine Störung');
    expect(screen.getByTestId('countdown-none')).toHaveTextContent(
      'Im angezeigten Zeitraum keine weiteren Abfuhrtermine',
    );
    expect(page).not.toContain('Keine weiteren Abfuhrtermine veröffentlicht');
    expect(screen.getByTestId('schedule-uncovered')).toBeInTheDocument();
  });
});

describe('progressive coverage', () => {
  it('serializes clicks and replaces both sides of a corrected boundary, retaining a gap notice', async () => {
    const h = await scheduledWith([{ ...REQUESTED, state: 'fresh' }]);
    const more = screen.getByRole('button', { name: 'Weitere Termine anzeigen' });
    const range = { from: REQUESTED.from, to: '2026-12-31' };
    h.gateway
      .replaceEvents(
        ok(
          events(
            [
              curbside({ id: 'moved', date: '2026-11-12' }),
              curbside({ id: 'last', date: range.to }),
            ],
            {
              range,
              retrievedAt: '2026-08-13T00:00:00Z',
              periods: [
                { from: range.from, to: '2026-11-10', state: 'fresh' },
                { from: REQUESTED.to, to: REQUESTED.to, state: 'unavailable' },
                { from: '2026-11-12', to: range.to, state: 'fresh' },
              ],
            },
          ),
        ),
      )
      .defer('listCollectionEvents');
    act(() => {
      more.click();
      more.click();
    });
    expect(h.gateway.countOf('listCollectionEvents')).toBe(2);
    expect(more).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByTestId('next-collection')).toHaveTextContent('14.08.2026');
    await act(async () => {
      h.gateway.release();
      await h.flush();
    });
    expect(screen.getByTestId('next-collection')).toHaveTextContent('12.11.2026');
    expect(screen.getByTestId('schedule-uncovered')).toHaveTextContent('11.11.2026');
    expect(screen.queryByText(/05\.11\.2026/)).not.toBeInTheDocument();
    expect(document.querySelectorAll('time[datetime="2026-12-31"]')).toHaveLength(1);
  });
  it('keeps pages on a clock regression, withholds ties and admits an authoritative reinstatement', async () => {
    const h = await scheduledWith([{ ...REQUESTED, state: 'fresh' }]);
    const range = { from: REQUESTED.from, to: '2026-12-31' };
    h.gateway.replaceEvents(
      ok(events([], { range, retrievedAt: '2026-07-28T00:00:00Z' })),
      ok(events([], { range })),
      ok(
        events([curbside({ date: '2026-08-14' })], { range, retrievedAt: '2026-08-13T00:00:00Z' }),
      ),
    );
    const load = () =>
      act(async () => {
        await h.controller.loadMore(range.to);
        await h.flush();
      });
    await load();
    expect(screen.getByTestId('next-collection')).toHaveTextContent('14.08.2026');
    await load();
    expect(screen.getByTestId('schedule-uncovered')).toHaveTextContent('14.08.2026');
    await load();
    expect(screen.getByTestId('next-collection')).toHaveTextContent('14.08.2026');
    expect(screen.queryByTestId('schedule-uncovered')).not.toBeInTheDocument();
  });
});

it('W: expands on the first click after a restart loses an unused snapshot coordinate', async () => {
  const from = '2027-02-08';
  const instant = `${from}T08:00:00Z`;
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(instant) });
  act(() => setViewportWidth(768));
  const h = createHarness({ clock: new FakeClock(instant) });
  const validity = { from: '2026-01-01', to: '2027-12-31' };
  const page = (to: string, cold: boolean) => {
    const retrievedAt = cold ? '2027-02-08T08:01:00Z' : instant;
    const editions = [{ id: 'calendar-2027', retrievedAt }];
    const snapshot = cold
      ? editions
      : [{ id: 'calendar-2026', retrievedAt: '2027-01-20T08:00:00Z' }, ...editions];
    return ok(
      events(
        [
          curbside({ date: '2027-02-16' }),
          ...(cold ? [curbside({ id: 'july', date: '2027-07-13' })] : []),
        ],
        {
          validTo: validity.to,
          range: { from, to },
          retrievedAt,
          editions,
          snapshot,
          basis: [{ from, to, editions: ['calendar-2027'] }],
        },
      ),
    );
  };
  h.gateway
    .queueProviders(ok(CATALOGUE_SINGLE))
    .queueAreas(
      ok(
        areas(
          area({
            collectionEvents: { availability: 'available', timeZone: 'Europe/Berlin', validity },
          }),
        ),
      ),
    )
    .queueEvents(page('2027-05-09', false), page('2027-08-07', true));
  renderApp(h);
  await reachSchedule(h);
  expect(screen.getByTestId('next-collection')).toHaveTextContent('16.02.2027');
  await act(async () => {
    screen.getByRole('button', { name: 'Weitere Termine anzeigen' }).click();
    await h.flush();
  });
  expect(h.gateway.countOf('listCollectionEvents')).toBe(2);
  expect(document.querySelectorAll('time[datetime="2027-07-13"]')).toHaveLength(1);
  expect(screen.getByTestId('next-collection')).toHaveTextContent('16.02.2027');
});

it('keeps a cancellation across a later replay and allows a genuine reinstatement', async () => {
  const h = await scheduledWith([{ ...REQUESTED, state: 'fresh' }]);
  const page = (hour: number, seq: number, cancelled = false) => {
    const retrievedAt = `2026-08-13T0${hour}:00:00Z`;
    const editions = [{ id: 'calendar-2026', retrievedAt }];
    const range = { from: REQUESTED.from, to: '2026-12-31' };
    return ok(
      events(
        [
          ...(cancelled ? [] : [curbside({ id: 'removed', date: '2026-10-10' })]),
          curbside({ id: 'valid', date: '2026-12-10' }),
        ],
        {
          range,
          retrievedAt,
          editions,
          snapshot: editions,
          basis: [{ ...range, editions: ['calendar-2026'] }],
          revisions: [
            { key: '0123456789abcdef', sequence: seq, modified: null, cancelled, ids: ['removed'] },
            {
              key: '1123456789abcdef',
              sequence: 1,
              modified: null,
              cancelled: false,
              ids: ['valid'],
            },
          ],
        },
      ),
    );
  };
  h.gateway.replaceEvents(page(1, 2, true), page(2, 1), page(3, 1), page(4, 3));
  for (const count of [0, 0, 0, 1]) {
    await act(async () => {
      expect(await h.controller.loadMore('2026-12-31')).toBe(true);
      await h.flush();
    });
    expect(document.body).toHaveTextContent('10.12.2026');
    expect(screen.getByTestId('next-collection')).toHaveTextContent(
      count ? '10.10.2026' : '10.12.2026',
    );
  }
});
