import { householdCollectionsIn } from '@abfall-radar/schedule-format';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { PresentationProvider } from '@/src/i18n/copy';
import { deriveScheduleView } from '@/src/schedule/view-state';
import { curbsideEvent, mobileDropOffEvent, restoredSchedule, schedule } from '@/src/test/fixtures';
import { DashboardView } from './dashboard-view';

const referenceDate = new Date('2026-03-09T10:00:00Z');

const ALL_VISIBLE = ['paper', 'hazardous', 'bio'] as const;

const renderView = (
  view: Parameters<typeof DashboardView>[0]['view'],
  visibleWasteTypes: readonly ('paper' | 'hazardous' | 'bio')[] = ALL_VISIBLE,
) => {
  const onOpenSettings = vi.fn();
  const onRetry = vi.fn();

  const result = render(
    <DashboardView
      view={view}
      visibleWasteTypes={[...visibleWasteTypes]}
      onOpenSettings={onOpenSettings}
      onRetry={onRetry}
      referenceDate={referenceDate}
    />,
  );

  return { ...result, onOpenSettings, onRetry };
};

/** The featured collection's card. */
const featured = (): HTMLElement => screen.getByTestId('next-collection');

/** The source details, as the shared card renders them. */
const provenance = (): HTMLElement => screen.getByTestId('provenance');

const liveView = (options: Parameters<typeof schedule>[0] = {}) =>
  deriveScheduleView({
    hasSelection: true,
    phase: { kind: 'succeeded', schedule: schedule(options) },
  });

const cachedView = (options: Parameters<typeof restoredSchedule>[0] = {}, offline = true) =>
  deriveScheduleView({
    hasSelection: true,
    restored: restoredSchedule(options),
    phase: {
      kind: 'failed',
      failure: offline
        ? { kind: 'network', operation: 'listCollectionEvents' }
        : { kind: 'invalid_response', operation: 'listCollectionEvents', status: 500 },
    },
  });

describe('DashboardView provenance', () => {
  it('shows the source, its attribution link, and the retrieval time', () => {
    renderView(liveView({ events: [curbsideEvent('2026-03-10')] }));

    expect(screen.getByText('Kommunaler Servicebetrieb')).toBeInTheDocument();
    expect(screen.getByText('Kommunaler Servicebetrieb, Koblenz')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Quelle öffnen' })).toHaveAttribute(
      'href',
      'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine-digital/',
    );
    expect(provenance()).toHaveTextContent(/Abgerufen: .+ UTC · Aktuell/);
  });

  it('shows the area under its official naming', () => {
    renderView(liveView());

    // The place in the header comes from the schedule's own provenance, never from a display name elsewhere.
    expect(screen.getByTestId('header-place')).toHaveTextContent('Koblenz · Stadtmitte');
  });

  it('names the waste types the source does not publish, separately from an empty result', () => {
    // A selected waste type outside the declared coverage is "this source does not publish it", which is a
    // different statement from "no collection in this period".
    renderView(liveView({ events: [curbsideEvent('2026-03-10')], coverage: ['paper'] }), [
      'paper',
      'bio',
    ]);

    expect(screen.getByText(/veröffentlicht keine Termine für/)).toHaveTextContent('Biotonne');
  });

  it('does not claim an unpublished waste type when the source covers everything selected', () => {
    renderView(liveView({ events: [curbsideEvent('2026-03-10')] }), ['paper']);

    expect(screen.queryByText(/veröffentlicht keine Termine für/)).not.toBeInTheDocument();
  });
});

describe('DashboardView event variants', () => {
  it('shows the window, the zone, and the location of a mobile drop-off', () => {
    renderView(liveView({ events: [mobileDropOffEvent('2026-03-10')] }));

    // 10:00–12:00 UTC in the source's zone, with each end's offset, which is 11:00–13:00 in Berlin in March.
    expect(featured()).toHaveTextContent('11:00 UTC+01:00–13:00 UTC+01:00 (Europe/Berlin)');
    expect(featured()).toHaveTextContent('Rizzastraße Ecke Südallee');
  });

  it('shows neither a window nor a location for a curbside collection', () => {
    renderView(liveView({ events: [curbsideEvent('2026-03-10')] }));

    expect(screen.queryByText(/Europe\/Berlin/)).not.toBeInTheDocument();
    expect(screen.queryByText('Rizzastraße Ecke Südallee')).not.toBeInTheDocument();
  });

  it('shows the next collection and its relative label', () => {
    renderView(liveView({ events: [curbsideEvent('2026-03-10')] }));

    expect(screen.getByTestId('next-collection-date')).toHaveTextContent(
      'morgen · Di., 10.03.2026',
    );
    expect(featured()).toHaveTextContent('Altpapier');
  });
});

/**
 * A drop-off further down the list is no less something a person has to attend.
 *
 * The reported defect: only the hero event rendered the window, the zone, and the place, so a drop-off in the
 * "Danach" list appeared as a waste type and a relative day. That row reads as complete while withholding both
 * things needed to act on it — when to be there and where to go — which is worse than omitting it, because
 * nothing signals that anything is missing.
 *
 * Asserted through the rendered later-event row rather than through the shared renderer in isolation, because
 * a helper that is never reached from that branch passes its own test and changes nothing on screen.
 */
describe('DashboardView later mobile drop-off events', () => {
  /** Curbside first so the drop-off is genuinely in the later list, not the hero. */
  const firstCurbsideThenDropOff = () =>
    liveView({ events: [curbsideEvent('2026-03-10'), mobileDropOffEvent('2026-03-21')] });

  /** The list section the later events are rendered into. */
  const laterSection = (): HTMLElement => {
    const heading = screen.getByRole('heading', { name: 'Danach' });
    const section = heading.closest('section');

    if (section === null) {
      throw new Error('The later-events heading is expected to sit inside a section.');
    }

    return section;
  };

  it('puts the curbside event in the hero and the drop-off in the later list', () => {
    renderView(firstCurbsideThenDropOff());

    // The premise of every assertion below. Without it they could all pass against the hero event.
    expect(featured()).toHaveTextContent('Altpapier');
    expect(laterSection()).toHaveTextContent('Schadstoffe');
  });

  it('shows the window of a later drop-off', () => {
    renderView(firstCurbsideThenDropOff());

    // 10:00–12:00 UTC rendered in the source's zone, which is 11:00–13:00 in Berlin in March.
    expect(laterSection()).toHaveTextContent('11:00 UTC+01:00–13:00 UTC+01:00');
  });

  it('shows the declared time zone of a later drop-off', () => {
    renderView(firstCurbsideThenDropOff());

    // A time without its zone is not actionable, so the zone travels with the window.
    expect(laterSection()).toHaveTextContent('Europe/Berlin');
  });

  it('shows the location of a later drop-off', () => {
    renderView(firstCurbsideThenDropOff());

    expect(laterSection()).toHaveTextContent('Rizzastraße Ecke Südallee');
  });

  it('shows no window, zone, or location for a later curbside collection', () => {
    // Curbside has nowhere to go and no window to keep, so inventing either would state a constraint the
    // source never published.
    renderView(
      liveView({ events: [curbsideEvent('2026-03-10'), curbsideEvent('2026-03-24', 'bio')] }),
    );

    const section = laterSection();

    expect(section).not.toHaveTextContent('Europe/Berlin');
    expect(section).not.toHaveTextContent('Rizzastraße Ecke Südallee');
    expect(section).not.toHaveTextContent(/\d{2}:\d{2}–\d{2}:\d{2}/);
  });

  it('renders the same three details for the hero drop-off and a later one', () => {
    // One renderer for both, so neither can quietly lose a field.
    renderView(
      liveView({
        events: [
          mobileDropOffEvent('2026-03-10'),
          { ...mobileDropOffEvent('2026-03-21'), id: 'later-drop-off' },
        ],
      }),
    );

    const [row] = screen.getAllByTestId('event-row');

    // One formatter for both, so neither can word the window or the place differently.
    for (const container of [featured(), row]) {
      expect(container).toHaveTextContent('11:00 UTC+01:00–13:00 UTC+01:00 (Europe/Berlin)');
      expect(container).toHaveTextContent('Rizzastraße Ecke Südallee');
    }
  });
});

describe('DashboardView freshness labelling', () => {
  it('labels a current response as freshly retrieved', () => {
    renderView(liveView({ events: [curbsideEvent('2026-03-10')] }));

    expect(provenance()).toHaveTextContent('· Aktuell');
    expect(screen.queryByText(/Gespeicherte Termine/)).not.toBeInTheDocument();
  });

  it('labels a stale response without claiming it is current', () => {
    renderView(liveView({ events: [curbsideEvent('2026-03-10')], freshness: 'stale' }));

    expect(provenance()).toHaveTextContent('Quelle meldet veraltete Daten');
    expect(provenance()).not.toHaveTextContent('· Aktuell');
  });

  it('labels a restored entry as offline and never as fresh', () => {
    renderView(cachedView({ events: [curbsideEvent('2026-03-10')] }));

    expect(screen.getByText(/API nicht erreichbar/)).toBeInTheDocument();
    expect(provenance()).not.toHaveTextContent('· Aktuell');
    // Nor does it borrow the source's own "stale" claim: the popup being offline is not the source's report.
    expect(provenance()).not.toHaveTextContent('veraltete');
  });

  it('distinguishes a failed refresh from being offline', () => {
    renderView(cachedView({ events: [curbsideEvent('2026-03-10')] }, false));

    expect(screen.getByText(/Aktualisierung fehlgeschlagen/)).toBeInTheDocument();
  });

  it('shows both its own storage time and the source retrieval time', () => {
    renderView(cachedView({ events: [curbsideEvent('2026-03-10')] }));

    expect(screen.getByTestId('cached-notice')).toHaveTextContent(/Gespeichert am .+ UTC/);
    expect(provenance()).toHaveTextContent(/Abgerufen: .+ UTC/);
  });
});

/**
 * The refresh **succeeded** and returned a retrieval older than the one already stored.
 *
 * Nothing failed and nothing is offline, so every other cached wording would be untrue — and the kept entry
 * is the newer of the two, which is still not the same claim as being the current live response.
 */
describe('DashboardView retained-newer labelling', () => {
  const retainedView = () =>
    deriveScheduleView({
      hasSelection: true,
      phase: {
        kind: 'retained_newer_cache',
        restored: restoredSchedule({ events: [curbsideEvent('2026-03-10')] }),
      },
    });

  it('explains that a newer stored schedule was kept because the refresh returned an older retrieval', () => {
    renderView(retainedView());

    // The status line's own wording. The live region carries a different sentence, so this query cannot
    // match both.
    const message = screen.getByText(/Gespeicherte Termine, weil die Aktualisierung einen älteren/);

    expect(message).toHaveTextContent(/Der neuere gespeicherte Stand wurde beibehalten/);
  });

  it('never presents it as a current response', () => {
    renderView(retainedView());

    expect(provenance()).not.toHaveTextContent('· Aktuell');
    // Still labelled as stored data, with its own storage time.
    expect(screen.getByText(/Gespeichert am/)).toBeInTheDocument();
  });

  it('claims neither a failure nor being offline', () => {
    renderView(retainedView());

    expect(screen.queryByText(/nicht erreichbar/)).not.toBeInTheDocument();
    expect(screen.queryByText(/fehlgeschlagen/)).not.toBeInTheDocument();
  });

  it('announces it truthfully to a screen reader', () => {
    renderView(retainedView());

    expect(screen.getByRole('status')).toHaveTextContent(
      'Die Aktualisierung hat einen älteren Abruf der Quelle geliefert. Der neuere gespeicherte Stand wird weiterhin angezeigt.',
    );
  });
});

describe('DashboardView cache coverage', () => {
  it('states the date through which data is available when the tail is uncovered', () => {
    // Uncovered tail only: the entry starts where the window starts and stops before it ends.
    renderView(
      cachedView({
        events: [curbsideEvent('2026-03-10')],
        rangeCoverage: 'partial',
        displayRange: { from: '2026-03-02', to: '2026-05-30' },
        requestedRange: { from: '2026-03-02', to: '2026-06-30' },
      }),
    );

    const message = screen.getByText(/reichen nur bis zum/);

    expect(message).toBeInTheDocument();
    expect(message).toHaveTextContent('30.05.2026');
    expect(message).toHaveTextContent(/Für die Zeit danach/);
    expect(message).toHaveTextContent(/keine Daten vor/);
  });

  it('states the date from which data is available when the head is uncovered', () => {
    // The ordinary daily case: the window moved forward, so the days before the entry's start are missing.
    // Naming the tail here — the single message this replaces — described the wrong period entirely.
    renderView(
      cachedView({
        events: [curbsideEvent('2026-03-10')],
        rangeCoverage: 'partial',
        displayRange: { from: '2026-03-02', to: '2026-05-30' },
        requestedRange: { from: '2026-03-01', to: '2026-05-30' },
      }),
    );

    const message = screen.getByText(/liegen erst ab dem/);

    expect(message).toHaveTextContent('02.03.2026');
    expect(message).toHaveTextContent(/Für die Zeit davor/);
    expect(screen.queryByText(/reichen nur bis zum/)).not.toBeInTheDocument();
  });

  it('names both boundaries when neither end is covered', () => {
    renderView(
      cachedView({
        events: [curbsideEvent('2026-03-10')],
        rangeCoverage: 'partial',
        displayRange: { from: '2026-03-02', to: '2026-04-30' },
        requestedRange: { from: '2026-03-01', to: '2026-05-31' },
      }),
    );

    const message = screen.getByText(/liegen nur vom/);

    expect(message).toHaveTextContent('02.03.2026');
    expect(message).toHaveTextContent('30.04.2026');
    expect(message).toHaveTextContent(/davor und danach/);
  });

  it('does not show the partial message for a fully covering cache', () => {
    renderView(cachedView({ events: [curbsideEvent('2026-03-10')] }));

    expect(screen.queryByText(/reichen nur bis zum/)).not.toBeInTheDocument();
    expect(screen.queryByText(/liegen erst ab dem/)).not.toBeInTheDocument();
    expect(screen.queryByText(/liegen nur vom/)).not.toBeInTheDocument();
  });

  it('bounds the stated period by the display range rather than the requested range', () => {
    renderView(
      cachedView({
        events: [curbsideEvent('2026-03-10')],
        rangeCoverage: 'partial',
        displayRange: { from: '2026-03-02', to: '2026-04-30' },
        requestedRange: { from: '2026-03-02', to: '2026-05-31' },
      }),
    );

    const period = within(provenance()).getByText(/^Angezeigter Zeitraum/);

    expect(period).toHaveTextContent('30.04.2026');
    expect(period).not.toHaveTextContent('31.05.2026');
  });
});

describe('DashboardView empty and unavailable states', () => {
  it('reads an empty result inside a covered range as no collection in this period', () => {
    renderView(liveView({ events: [] }));

    expect(screen.getByText('Keine Abholung in diesem Zeitraum')).toBeInTheDocument();
    expect(screen.getByText(/keine passende Abholung/)).toBeInTheDocument();
  });

  it('renders the no-calendar-for-this-period state distinctly', () => {
    renderView(deriveScheduleView({ hasSelection: true, phase: { kind: 'outside_validity' } }));

    expect(screen.getByText('Kein Kalender für diesen Zeitraum')).toBeInTheDocument();
  });

  it('renders the range-not-covered state for a 422 rather than a generic error', () => {
    renderView(
      deriveScheduleView({
        hasSelection: true,
        phase: {
          kind: 'failed',
          failure: {
            kind: 'problem',
            operation: 'listCollectionEvents',
            status: 422,
            code: 'SCHEDULE_RANGE_NOT_COVERED',
            requestId: 'req-1',
          },
        },
      }),
    );

    expect(screen.getByText('Kein Kalender für diesen Zeitraum')).toBeInTheDocument();
    expect(screen.queryByText('Termine nicht verfügbar')).not.toBeInTheDocument();
  });

  it('renders the loading state distinctly', () => {
    renderView(deriveScheduleView({ hasSelection: true, phase: { kind: 'pending' } }));

    expect(screen.getByText('Termine werden geladen')).toBeInTheDocument();
  });
});

describe('DashboardView failure states', () => {
  it.each([
    [
      'network',
      { kind: 'network' as const, operation: 'listCollectionEvents' as const },
      /nicht erreichbar/,
    ],
    [
      'timeout',
      { kind: 'timeout' as const, operation: 'listCollectionEvents' as const, timeoutMs: 8000 },
      /zu lange gedauert/,
    ],
    [
      'invalid_response',
      {
        kind: 'invalid_response' as const,
        operation: 'listCollectionEvents' as const,
        status: 500,
      },
      /unlesbar/,
    ],
    ['unsupported_message', { kind: 'unsupported_message' as const }, /nicht abrufen/],
  ])('renders the %s failure with its own message and no identifier', (_kind, failure, message) => {
    renderView(deriveScheduleView({ hasSelection: true, phase: { kind: 'failed', failure } }));

    expect(screen.getByRole('alert')).toHaveTextContent(message);
    // A failure that never reached a server has no identifier, and a placeholder would be worse than none.
    expect(screen.queryByText(/Referenz für den Support/)).not.toBeInTheDocument();
  });

  it('shows the support identifier only for a validated problem response', () => {
    renderView(
      deriveScheduleView({
        hasSelection: true,
        phase: {
          kind: 'failed',
          failure: {
            kind: 'problem',
            operation: 'listCollectionEvents',
            status: 503,
            code: 'UPSTREAM_SOURCE_UNAVAILABLE',
            requestId: 'req-42',
          },
        },
      }),
    );

    expect(screen.getByText(/Referenz für den Support/)).toHaveTextContent('req-42');
  });

  it('degrades an unrecognized problem code to a generic message', () => {
    renderView(
      deriveScheduleView({
        hasSelection: true,
        phase: {
          kind: 'failed',
          failure: {
            kind: 'problem',
            operation: 'listCollectionEvents',
            status: 418,
            code: 'SOME_FUTURE_PROBLEM',
            requestId: 'req-7',
          },
        },
      }),
    );

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Die Termine konnten nicht geladen werden.',
    );
    expect(screen.queryByText('SOME_FUTURE_PROBLEM')).not.toBeInTheDocument();
  });

  it('offers a retry', async () => {
    const user = userEvent.setup();
    const { onRetry } = renderView(
      deriveScheduleView({
        hasSelection: true,
        phase: { kind: 'failed', failure: { kind: 'network', operation: 'listCollectionEvents' } },
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Erneut versuchen' }));

    expect(onRetry).toHaveBeenCalledOnce();
  });
});

describe('DashboardView accessibility', () => {
  it('announces its state through a polite live region', () => {
    renderView(cachedView({ events: [curbsideEvent('2026-03-10')] }));

    const status = screen.getByRole('status');

    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(status).toHaveTextContent(/API ist nicht erreichbar/);
  });

  it('announces a current response differently from a cached one', () => {
    renderView(liveView({ events: [curbsideEvent('2026-03-10')] }));

    expect(screen.getByRole('status')).toHaveTextContent('Aktuelle offizielle Termine geladen.');
  });

  it('gives the settings control an accessible name', async () => {
    const user = userEvent.setup();
    const { onOpenSettings } = renderView(liveView({ events: [curbsideEvent('2026-03-10')] }));

    await user.click(screen.getByRole('button', { name: 'Einstellungen öffnen' }));

    expect(onOpenSettings).toHaveBeenCalledOnce();
  });

  it('shows no demo badge, because the extension no longer reads demo data', () => {
    renderView(liveView({ events: [curbsideEvent('2026-03-10')] }));

    expect(screen.queryByText(/Demo/)).not.toBeInTheDocument();
  });
});

describe('the live refresh phase', () => {
  const cachedWith = (phase: Parameters<typeof deriveScheduleView>[0]['phase']) =>
    deriveScheduleView({
      hasSelection: true,
      restored: restoredSchedule({ events: [curbsideEvent('2026-03-10')] }),
      phase,
    });

  it('shows a restored cache as refreshing while the live request is pending', () => {
    // The regression: a pending refresh used to be labelled a failed one, so the ordinary first moments after
    // opening the popup claimed something had gone wrong.
    const view = cachedWith({ kind: 'pending' });

    expect(view).toMatchObject({ kind: 'cached', reason: 'refreshing' });

    renderView(view);

    expect(screen.getByText(/während die aktuellen Termine geladen werden/)).toBeInTheDocument();
    expect(screen.queryByText(/fehlgeschlagen/)).not.toBeInTheDocument();
    expect(screen.queryByText(/nicht erreichbar/)).not.toBeInTheDocument();
  });

  it('never announces a pending refresh as a failure', () => {
    renderView(cachedWith({ kind: 'pending' }));

    const status = screen.getByRole('status');

    expect(status).toHaveTextContent('Aktualisierung läuft');
    expect(status).not.toHaveTextContent(/fehlgeschlagen/);
    expect(status).not.toHaveTextContent(/nicht erreichbar/);
  });

  it('moves from refreshing to a fresh live response', () => {
    const live = deriveScheduleView({
      hasSelection: true,
      restored: restoredSchedule({ events: [curbsideEvent('2026-03-10')] }),
      phase: { kind: 'succeeded', schedule: schedule({ events: [curbsideEvent('2026-03-10')] }) },
    });

    expect(live).toMatchObject({ kind: 'live', freshness: 'fresh' });

    renderView(live);

    expect(provenance()).toHaveTextContent('· Aktuell');
    expect(screen.queryByTestId('cached-notice')).not.toBeInTheDocument();
  });

  it('respects server freshness when the live response is stale', () => {
    const view = deriveScheduleView({
      hasSelection: true,
      phase: {
        kind: 'succeeded',
        schedule: schedule({ events: [curbsideEvent('2026-03-10')], freshness: 'stale' }),
      },
    });

    expect(view).toMatchObject({ kind: 'live', freshness: 'stale' });
  });

  it('moves from refreshing to offline on a network failure', () => {
    const view = cachedWith({
      kind: 'failed',
      failure: { kind: 'network', operation: 'listCollectionEvents' },
    });

    expect(view).toMatchObject({ kind: 'cached', reason: 'offline' });

    renderView(view);

    expect(screen.getByText(/weil die API nicht erreichbar ist/)).toBeInTheDocument();
  });

  it('treats a timeout as offline rather than as a failed refresh', () => {
    expect(
      cachedWith({
        kind: 'failed',
        failure: { kind: 'timeout', operation: 'listCollectionEvents', timeoutMs: 8000 },
      }),
    ).toMatchObject({ reason: 'offline' });
  });

  it('moves from refreshing to a non-network refresh failure', () => {
    const view = cachedWith({
      kind: 'failed',
      failure: { kind: 'invalid_response', operation: 'listCollectionEvents', status: 500 },
    });

    expect(view).toMatchObject({ kind: 'cached', reason: 'refresh_failed' });

    renderView(view);

    expect(screen.getByText(/weil die Aktualisierung fehlgeschlagen ist/)).toBeInTheDocument();
  });

  it.each([
    ['a supersession', { kind: 'superseded' as const }],
    [
      'a cancellation',
      {
        kind: 'failed' as const,
        failure: { kind: 'cancelled' as const, operation: 'listCollectionEvents' as const },
      },
    ],
  ])('never renders %s as an error or a failed refresh', (_reason, phase) => {
    // A cancellation means a newer selection replaced this request — work the user themselves superseded.
    expect(cachedWith(phase)).toMatchObject({ kind: 'cached', reason: 'refreshing' });

    // And with nothing cached it stays loading rather than becoming an error.
    expect(deriveScheduleView({ hasSelection: true, phase })).toEqual({ kind: 'loading' });
  });

  it('stays loading while no cache exists and no answer has arrived', () => {
    expect(deriveScheduleView({ hasSelection: true, phase: { kind: 'pending' } })).toEqual({
      kind: 'loading',
    });
  });

  it('becomes an error only once a real failure arrives with nothing cached', () => {
    expect(
      deriveScheduleView({
        hasSelection: true,
        phase: {
          kind: 'failed',
          failure: { kind: 'network', operation: 'listCollectionEvents' },
        },
      }),
    ).toMatchObject({ kind: 'error' });
  });

  it('reports range-not-covered rather than a failure when the window is outside validity', () => {
    expect(cachedWith({ kind: 'outside_validity' })).toEqual({ kind: 'range_not_covered' });
  });

  /*
   * Revision 4 of Phase 3 (finding D). A refresh the worker withheld — two valid answers contradict each other about
   * every requested day — used to arrive as `invalid_response`, and a restored entry still on screen stayed there,
   * presenting the very day the worker had just disputed. It is its own state now, ranked above the restore.
   */
  it('explains a storage refusal without attributing it to the municipality', () => {
    renderView(
      cachedWith({
        kind: 'failed',
        failure: {
          kind: 'withheld',
          operation: 'listCollectionEvents',
          storageFailure: true,
          periods: [{ from: '2026-03-10', to: '2026-05-30', state: 'unavailable' }],
        },
      }),
    );
    expect(screen.getByTestId('withheld-notice')).toHaveTextContent('lokale Speicher');
    expect(screen.queryByTestId('next-collection')).toBeNull();
  });
  it('shows the withheld periods instead of a restored schedule, and never a collection on them', async () => {
    const periods = [
      { from: '2026-03-10', to: '2026-03-10', state: 'invalid' as const },
      { from: '2026-03-11', to: '2026-05-30', state: 'unavailable' as const },
    ];
    const view = cachedWith({
      kind: 'failed',
      failure: { kind: 'withheld', operation: 'listCollectionEvents', periods },
    });

    expect(view).toEqual({ kind: 'withheld', periods });

    const { onRetry } = renderView(view);
    const notice = screen.getByTestId('withheld-notice');

    expect(within(notice).getByText('Termine zurückgehalten')).toBeInTheDocument();
    // Withholding can be a local decision after a successful HTTP response.
    expect(
      within(notice).getAllByText(/^Termine für .+ konnten nicht bestätigt werden\./),
    ).toHaveLength(2);
    expect(notice).toHaveTextContent('10.03.2026');
    expect(notice).toHaveTextContent('11.03.2026 – 30.05.2026');
    expect(notice).not.toHaveTextContent('konnten gerade nicht geladen werden');
    expect(screen.queryByTestId('next-collection')).toBeNull();
    expect(screen.queryByText(/Keine Abholung/)).toBeNull();

    await userEvent.click(within(notice).getByRole('button', { name: 'Erneut versuchen' }));

    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it.each(['uk', 'ru'] as const)(
    'handles a %s year abbreviation in the unverified range',
    (locale) => {
      render(
        <PresentationProvider locale={locale} appearance="light">
          <DashboardView
            view={{
              kind: 'withheld',
              periods: [{ from: '2027-02-08', to: '2027-05-09', state: 'unavailable' }],
            }}
            visibleWasteTypes={['paper']}
            onOpenSettings={vi.fn()}
            onRetry={vi.fn()}
            referenceDate={referenceDate}
          />
        </PresentationProvider>,
      );
      const notice = screen.getByTestId('withheld-notice');
      expect(notice).toHaveTextContent(/2027.+2027/);
      expect(notice).toHaveTextContent(
        locale === 'uk' ? /не вдалося підтвердити/i : /не удалось подтвердить/i,
      );
      expect(notice).not.toHaveTextContent('..');
    },
  );
});

/**
 * "Nächste Abholung" has to be the earliest collection, not whichever the response listed first.
 *
 * Nothing in the contract promises the API, a cache restore, or a range intersection returns events in date
 * order. The surface took the first element, so a response whose first entry was the later collection put the
 * wrong date under the heading and buried the one that was actually next — a person reading it would miss it.
 */
describe('DashboardView event ordering', () => {
  const laterSection = (): HTMLElement | null => {
    const heading = screen.queryByRole('heading', { name: 'Danach' });

    return heading === null ? null : heading.closest('section');
  };

  /** The rows after the hero, in the order they are rendered. */
  const laterDates = (): string[] => {
    const section = laterSection();

    if (section === null) {
      return [];
    }

    return [...section.querySelectorAll('time')].map((node) => node.getAttribute('dateTime') ?? '');
  };

  it('shows the earliest event as the next collection when the response is unsorted', () => {
    // The later collection arrives first, which is exactly the case that used to be rendered as "next".
    renderView(
      liveView({
        events: [curbsideEvent('2026-03-24', 'bio'), curbsideEvent('2026-03-10')],
      }),
    );

    // 2026-03-10 is the day after the reference date, so the earliest event reads as "morgen".
    expect(screen.getByTestId('next-collection-date')).toHaveTextContent(
      'morgen · Di., 10.03.2026',
    );
    expect(featured()).toHaveTextContent('Altpapier');
    expect(laterDates()).toEqual(['2026-03-24']);
  });

  it('renders the rows after the hero in ascending order', () => {
    renderView(
      liveView({
        events: [
          curbsideEvent('2026-04-07', 'bio'),
          curbsideEvent('2026-03-10'),
          curbsideEvent('2026-03-24', 'bio'),
        ],
      }),
    );

    // The hero holds the earliest; the list holds the rest, still ascending.
    expect(screen.getByTestId('next-collection-date')).toHaveTextContent('10.03.2026');
    expect(laterDates()).toEqual(['2026-03-24', '2026-04-07']);
  });

  it('orders an all-day collection before a timed one on the same date', () => {
    // An all-day event names no time, so it cannot be placed after something that does.
    renderView(
      liveView({ events: [mobileDropOffEvent('2026-03-10'), curbsideEvent('2026-03-10')] }),
    );

    // The curbside paper collection is the featured one, and the drop-off follows it in the list.
    expect(featured()).toHaveTextContent('Altpapier');
    expect(within(laterSection() as HTMLElement).getByTestId('event-row-title')).toHaveTextContent(
      'Schadstoffe',
    );
  });

  it('is deterministic for two events sharing a date and a timing', () => {
    // Same date, both all-day: the identifier decides, so the order cannot vary per render.
    const first = { ...curbsideEvent('2026-03-10', 'bio'), id: 'zzz-last' };
    const second = { ...curbsideEvent('2026-03-10', 'paper'), id: 'aaa-first' };

    const { unmount } = renderView(liveView({ events: [first, second] }));
    const featuredType = () => within(featured()).getByText(/^(Biotonne|Altpapier)$/).textContent;
    const initial = featuredType();

    unmount();

    // The same set in the opposite order produces the same hero.
    renderView(liveView({ events: [second, first] }));

    expect(featuredType()).toBe(initial);
    /*
     * The product's one event order, shared with the website and the reminder, breaks this tie by the
     * identifier alone: `aaa-first` precedes `zzz-last`, whatever the waste types are.
     */
    expect(initial).toBe('Altpapier');
  });

  it('applies the waste-type filter before choosing the next collection', () => {
    // The earliest event overall is one the person asked not to see, so it must not become the hero.
    renderView(
      liveView({ events: [curbsideEvent('2026-03-10', 'residual'), curbsideEvent('2026-03-24')] }),
      ['paper'],
    );

    expect(screen.getByTestId('next-collection-date')).toHaveTextContent('24.03.2026');
    expect(screen.queryByText('Restabfall')).not.toBeInTheDocument();
  });

  it('bounds the choice by the display range, so an excluded event cannot become the hero', () => {
    // The earliest event sits outside what the cache covers, so it is not presented at all — and certainly not
    // as the next collection.
    renderView(
      cachedView({
        rangeCoverage: 'partial',
        servedRange: { from: '2026-03-01', to: '2026-05-30' },
        displayRange: { from: '2026-03-15', to: '2026-05-30' },
        requestedRange: { from: '2026-03-01', to: '2026-05-30' },
        events: [curbsideEvent('2026-03-02'), curbsideEvent('2026-03-20')],
      }),
    );

    expect(screen.getByTestId('next-collection-date')).toHaveTextContent('20.03.2026');
    expect(laterDates()).toEqual([]);
  });

  it('reaches the empty state from the filtered and bounded set rather than from the raw list', () => {
    // Events exist, but none of them is both visible and inside the covered range.
    renderView(liveView({ events: [curbsideEvent('2026-03-10', 'residual')] }), ['paper']);

    expect(screen.getByText('Keine Abholung in diesem Zeitraum')).toBeInTheDocument();
    expect(laterSection()).toBeNull();
  });

  it('leaves the array it was given untouched', () => {
    // `sort` mutates, so the copy is what stops this surface reordering a transport or cached array.
    const events = [curbsideEvent('2026-03-24', 'bio'), curbsideEvent('2026-03-10')];
    const original = [...events];
    const view = liveView({ events });

    renderView(view);

    expect(events).toEqual(original);
    expect(events[0]?.date).toBe('2026-03-24');
    // The view's own event array is equally untouched.
    expect(view.kind === 'live' && view.events.map((event) => event.date)).toEqual([
      '2026-03-24',
      '2026-03-10',
    ]);
  });
});

/**
 * The one external link this surface renders.
 *
 * Its scheme is decided at the boundary that accepted it — only `http(s)` without credentials reaches here — and
 * opening it in a new context keeps the repository's `rel` behaviour, so the new document gets neither a referrer
 * nor a handle on this one.
 */
describe('DashboardView external source link', () => {
  it('opens in a new context without leaking a referrer or a window handle', () => {
    renderView(liveView({ events: [curbsideEvent('2026-03-10')] }));

    const link = screen.getByRole('link', { name: 'Quelle öffnen' });

    expect(link).toHaveAttribute('target', '_blank');
    // The opened document can neither see where it came from nor reach back.
    expect(link).toHaveAttribute('rel', 'noreferrer noopener');
  });

  it('renders the operator’s address exactly as it was published', () => {
    renderView(liveView({ events: [curbsideEvent('2026-03-10')] }));

    // Path intact: normalizing it would misrepresent the address, and it is only ever an http(s) URL because the
    // boundary refused anything else.
    expect(screen.getByRole('link', { name: 'Quelle öffnen' })).toHaveAttribute(
      'href',
      'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine-digital/',
    );
  });
});

/**
 * The published tables behind the calculated bins, in the popup.
 *
 * Two tables can stand behind one window — the week straddling New Year takes its bin from one year's
 * rule and its date from the next year's table — so "the source" would name neither. Rendered here
 * rather than composed into a prose line because a link has to be reachable, not just readable.
 */
describe('DashboardView household source links', () => {
  const sources = [
    {
      editionId: 'koblenz-2026',
      href: 'https://servicebetrieb.koblenz.de/downloads/x.jpg',
      label: 'Veröffentlichte Regeln 2026 öffnen',
    },
    {
      editionId: 'koblenz-2027',
      href: 'https://servicebetrieb.koblenz.de/downloads/y.png',
      label: 'Veröffentlichte Regeln 2027 öffnen',
    },
  ];

  const renderWithSources = () =>
    render(
      <DashboardView
        view={liveView()}
        visibleWasteTypes={[...ALL_VISIBLE]}
        onOpenSettings={vi.fn()}
        onRetry={vi.fn()}
        referenceDate={referenceDate}
        householdProvenance={['Automatische Quellprüfung: 23.09.2026']}
        householdSources={sources}
      />,
    );

  it('renders one link per edition, in the order they are read', () => {
    renderWithSources();

    const links = within(screen.getByTestId('household-sources')).getAllByRole('link');

    expect(links.map((link) => link.textContent)).toEqual([
      'Veröffentlichte Regeln 2026 öffnen',
      'Veröffentlichte Regeln 2027 öffnen',
    ]);
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      'https://servicebetrieb.koblenz.de/downloads/x.jpg',
      'https://servicebetrieb.koblenz.de/downloads/y.png',
    ]);
  });

  it('opens each one in a new tab without handing the operator a window handle', () => {
    renderWithSources();

    for (const link of within(screen.getByTestId('household-sources')).getAllByRole('link')) {
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noreferrer noopener');
    }
  });

  it('reaches both links by keyboard, in document order', async () => {
    const user = userEvent.setup();

    renderWithSources();

    const links = within(screen.getByTestId('household-sources')).getAllByRole('link');

    (links[0] as HTMLElement).focus();
    expect(links[0]).toHaveFocus();

    await user.tab();
    expect(links[1]).toHaveFocus();
  });

  it('says nothing when no rules were read', () => {
    render(
      <DashboardView
        view={liveView()}
        visibleWasteTypes={[...ALL_VISIBLE]}
        onOpenSettings={vi.fn()}
        onRetry={vi.fn()}
        referenceDate={referenceDate}
      />,
    );

    expect(screen.queryByTestId('household-sources')).not.toBeInTheDocument();
  });

  it('renders every notice it is given, each on its own line', () => {
    render(
      <DashboardView
        view={liveView()}
        visibleWasteTypes={[...ALL_VISIBLE]}
        onOpenSettings={vi.fn()}
        onRetry={vi.fn()}
        referenceDate={referenceDate}
        householdNotices={['Erster Hinweis', 'Zweiter Hinweis']}
      />,
    );

    const notices = screen.getByTestId('household-notices');

    expect(notices).toHaveTextContent('Erster Hinweis');
    expect(notices).toHaveTextContent('Zweiter Hinweis');
  });
});

/**
 * A live schedule that is complete for only part of what was requested.
 *
 * At the year boundary one calendar can be read while the other cannot. The schedule shown is the part that
 * was read, and the rest is named before the schedule, with its days and its reason, so an empty January is
 * never read as "nothing scheduled".
 */
describe('DashboardView with days the API could not read', () => {
  const decemberOnly = (state: 'unavailable' | 'invalid' | 'not_published' | 'fresh') =>
    deriveScheduleView({
      hasSelection: true,
      phase: {
        kind: 'succeeded',
        schedule: {
          ...schedule({
            servedRange: { from: '2026-12-20', to: '2026-12-31' },
            events: [curbsideEvent('2026-12-29')],
          }),
          uncovered: [{ from: '2027-01-01', to: '2027-01-31', state }],
        },
      },
    });

  it('says which days could not be loaded, before the schedule', () => {
    renderView(decemberOnly('unavailable'));

    const notice = screen.getByTestId('uncovered-notice');

    expect(notice).toHaveTextContent(
      'Die offiziellen Termine für 01.01.2027 – 31.01.2027 konnten gerade nicht geladen werden.',
    );
    // Before the schedule in document order, so it is read first.
    expect(
      notice.compareDocumentPosition(featured()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('names the unverified period when the evidence is invalid', () => {
    renderView(decemberOnly('invalid'));

    expect(screen.getByTestId('uncovered-notice')).toHaveTextContent(
      /01\.01\.2027 – 31\.01\.2027 konnten nicht bestätigt werden/,
    );
  });

  it('says plainly when no calendar is published yet', () => {
    renderView(decemberOnly('not_published'));

    expect(screen.getByTestId('uncovered-notice')).toHaveTextContent(
      'Für 01.01.2027 – 31.01.2027 hat der Betrieb noch keine offiziellen Termine veröffentlicht.',
    );
  });

  it('names read days it cannot present after a gap', () => {
    renderView(decemberOnly('fresh'));

    expect(screen.getByTestId('uncovered-notice')).toHaveTextContent(/werden nicht angezeigt/);
  });

  it('still shows the December collection it did read', () => {
    renderView(decemberOnly('unavailable'));

    expect(featured()).toHaveTextContent(/Altpapier/);
  });

  it('does not call the later days unpublished when nothing more was read', () => {
    renderView(
      deriveScheduleView({
        hasSelection: true,
        phase: {
          kind: 'succeeded',
          schedule: {
            ...schedule({ servedRange: { from: '2026-03-01', to: '2026-03-31' }, events: [] }),
            uncovered: [{ from: '2026-04-01', to: '2026-05-30', state: 'unavailable' }],
          },
        },
      }),
    );

    expect(screen.getByTestId('countdown-none')).toHaveTextContent(
      'Im angezeigten Zeitraum keine weiteren Abfuhrtermine',
    );
    expect(document.body).not.toHaveTextContent('Keine weiteren Abfuhrtermine veröffentlicht');
  });

  it('shows no such notice when the whole range was read', () => {
    renderView(liveView({ events: [curbsideEvent('2026-03-10')] }));

    expect(screen.queryByTestId('uncovered-notice')).not.toBeInTheDocument();
  });

  it.each([
    ['en', /could not be loaded right now/],
    ['uk', /зараз не вдалося завантажити/],
    ['ru', /сейчас не удалось загрузить/],
  ] as const)('is translated in %s', (locale, expected) => {
    render(
      <PresentationProvider appearance="system" locale={locale}>
        <DashboardView
          view={decemberOnly('unavailable')}
          visibleWasteTypes={[...ALL_VISIBLE]}
          onOpenSettings={vi.fn()}
          onRetry={vi.fn()}
          referenceDate={new Date('2026-12-20T10:00:00Z')}
        />
      </PresentationProvider>,
    );

    expect(screen.getByTestId('uncovered-notice')).toHaveTextContent(expected);
  });
});

/**
 * The popup's empty state, decided from what it actually lists.
 *
 * The website once announced "no collections" while listing a calculated bin, because its copy followed the
 * official response alone. The popup derives its empty panel from the one ordered list of official **and**
 * calculated collections; these pin that, with the official days that could not be read still named.
 */
describe('DashboardView empty state with calculated collections', () => {
  const RULES = {
    providerId: 'koblenz-servicebetrieb',
    cityId: 'koblenz',
    editions: [
      {
        editionId: 'koblenz-2026',
        weekYear: 2026,
        coverage: { from: '2026-01-01', to: '2026-12-26' },
        replacementAuthority: { from: '2026-01-01', to: '2026-12-26' },
        parity: { even: 'bio' as const, odd: 'residual' as const },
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
        checks: {
          table: 'verified' as const,
          parityRule: 'verified' as const,
          tableLink: 'verified' as const,
        },
        verification: 'verified' as const,
      },
    ],
    checkedAt: '2026-09-23T08:00:00.000Z',
  };

  /** March read, April not: the official calendar has nothing in March. */
  const partialEmpty = () =>
    deriveScheduleView({
      hasSelection: true,
      phase: {
        kind: 'succeeded',
        schedule: {
          ...schedule({ events: [], servedRange: { from: '2026-03-01', to: '2026-03-31' } }),
          uncovered: [{ from: '2026-04-01', to: '2026-05-30', state: 'unavailable' }],
        },
      },
    });

  const renderWith = (household: ReturnType<typeof householdCollectionsIn> | null) =>
    render(
      <DashboardView
        view={partialEmpty()}
        visibleWasteTypes={[...ALL_VISIBLE]}
        onOpenSettings={vi.fn()}
        onRetry={vi.fn()}
        referenceDate={referenceDate}
        household={household}
      />,
    );

  // Tuesdays: 2026-03-17 is ISO week 12, even, so Bio — the first visible calculated collection.
  const tuesdays = () =>
    householdCollectionsIn(
      RULES,
      {
        providerId: 'koblenz-servicebetrieb',
        serviceAreaId: 'koblenz-stadtmitte',
        profile: 'both' as const,
        weekday: 2,
      },
      { from: '2026-03-01', to: '2026-03-31' },
    );

  it('features the calculated collection and never says there is none', () => {
    renderWith(tuesdays());

    expect(featured()).toHaveTextContent('17.03.2026');
    expect(screen.queryByText('Keine Abholung in diesem Zeitraum')).toBeNull();
    expect(screen.getByTestId('uncovered-notice')).toBeInTheDocument();
  });

  it('says there is none only when nothing is listed, and still names the unread days', () => {
    renderWith(null);

    expect(screen.getByText('Keine Abholung in diesem Zeitraum')).toBeInTheDocument();
    expect(screen.getByTestId('uncovered-notice')).toBeInTheDocument();
  });
});
