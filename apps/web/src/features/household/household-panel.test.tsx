import { householdCollectionsIn } from '@abfall-radar/schedule-format';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { HouseholdRules } from '@/src/adapters/schedule-gateway';
import { HouseholdPanel } from '@/src/features/household/household-panel';
import type { HouseholdState } from '@/src/hooks/use-household-schedule';
import { LocaleProvider } from '@/src/i18n/context';
import type { Locale } from '@/src/i18n/locale';

/**
 * What the panel says the calculated dates are standing on.
 *
 * Two facts, established two different ways and therefore stated separately: an **automatic** check of
 * the operator's published documents, and the date a **person** last read its announcements. Both are
 * shown in every state where the rules were read at all — including the one where everything succeeded,
 * which is the reading somebody is most likely to act on.
 *
 * The wording is the shared copy in `@abfall-radar/schedule-format`, so this surface and the extension's
 * popup say the same thing in the same words. The assertions below are deliberately about the *meaning*
 * — an automatic check, a hand reading, and the limit of that reading — rather than about whole
 * sentences, which would make this a spelling test.
 */

type Edition = HouseholdRules['editions'][number];

const SOURCE = {
  name: 'Kommunaler Servicebetrieb',
  attribution: 'Kommunaler Servicebetrieb, Koblenz',
  landingPageUrl: 'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine/',
  replacementsSourceUrl: 'https://servicebetrieb.koblenz.de/downloads/x.jpg',
  parityRuleSourceUrl: 'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine/',
  timeZone: 'Europe/Berlin',
} as const;

const EDITION: Edition = {
  editionId: 'koblenz-2026',
  weekYear: 2026,
  coverage: { from: '2026-01-01', to: '2027-01-03' },
  // The outgoing table ends a week before the parity rule does; the arriving one covers the rest.
  replacementAuthority: { from: '2026-01-01', to: '2026-12-26' },
  parity: { even: 'bio', odd: 'residual' },
  replacements: [],
  source: SOURCE,
  revision: '2026.2',
  // Deliberately a different date from `checkedAt`: it is a different kind of statement.
  announcementsReviewedThrough: '2026-09-20',
  checks: { table: 'verified', parityRule: 'verified', tableLink: 'verified' },
  verification: 'verified',
};

const EDITION_2027: Edition = {
  ...EDITION,
  editionId: 'koblenz-2027',
  weekYear: 2027,
  coverage: { from: '2027-01-04', to: '2027-12-26' },
  replacementAuthority: { from: '2026-12-26', to: '2027-12-26' },
  parity: { even: 'residual', odd: 'bio' },
  revision: '2027.1',
  source: {
    ...SOURCE,
    replacementsSourceUrl: 'https://servicebetrieb.koblenz.de/downloads/y.png',
  },
};

const RULES: HouseholdRules = {
  providerId: 'koblenz-servicebetrieb',
  cityId: 'koblenz',
  editions: [EDITION],
  checkedAt: '2026-09-23T08:00:00.000Z',
};

const readyWith = (
  rules: HouseholdRules,
  range: { from: string; to: string } = { from: '2026-09-21', to: '2026-10-19' },
): HouseholdState => ({
  status: 'ready',
  weekday: 1,
  rules,
  schedule: householdCollectionsIn(
    rules,
    {
      providerId: rules.providerId,
      serviceAreaId: 'koblenz-neuendorf',
      profile: 'both',
      weekday: 1,
    },
    range,
  ),
});

/** The single-edition case, with that edition's own fields overridable. */
const ready = (overrides: Partial<Edition> = {}): HouseholdState =>
  readyWith({ ...RULES, editions: [{ ...EDITION, ...overrides }] });

const show = (state: HouseholdState, locale: Locale = 'de') =>
  render(
    <LocaleProvider initial={locale}>
      <HouseholdPanel
        state={state}
        onDisable={() => undefined}
        onEnable={() => undefined}
        onRetry={() => undefined}
      />
    </LocaleProvider>,
  );

describe('the provenance of calculated household collections', () => {
  it('states the automatic check and when it ran, with everything verified', () => {
    show(ready());

    const checked = screen.getByTestId('household-checked');

    expect(checked).toHaveTextContent('Automatische Quellprüfung');
    expect(checked).toHaveTextContent('23.09.2026');
    expect(checked).toHaveTextContent('unverändert');
  });

  it('states the separate hand reading of the announcements, and its limit', () => {
    show(ready());

    const announcements = screen.getByTestId('household-announcements');

    expect(announcements).toHaveTextContent('20.09.2026');
    expect(announcements).toHaveTextContent('von Hand gelesen');
    expect(announcements).toHaveTextContent('nicht automatisch geprüft');
  });

  it('keeps the two facts apart, so neither can be read as the other', () => {
    show(ready());

    // The automatic line must not claim the announcements, and the manual line must not claim the check.
    expect(screen.getByTestId('household-checked')).not.toHaveTextContent('Mitteilungen');
    expect(screen.getByTestId('household-announcements')).not.toHaveTextContent('Quellprüfung');
  });

  it('keeps saying both while the automatic check could not run', () => {
    show(
      ready({
        checks: { table: 'unverified', parityRule: 'unverified', tableLink: 'unverified' },
        verification: 'unverified',
      }),
    );

    expect(screen.getByTestId('household-checked')).toHaveTextContent(
      'konnten nicht geprüft werden',
    );
    expect(screen.getByTestId('household-announcements')).toHaveTextContent('von Hand gelesen');
  });

  it('keeps saying both once the operator has moved on from the transcription', () => {
    show(
      ready({
        checks: { table: 'changed', parityRule: 'verified', tableLink: 'verified' },
        verification: 'changed',
      }),
    );

    // The dates are withheld in this state; what they rested on is still stated in full.
    expect(screen.getByTestId('household-checked')).toHaveTextContent('haben sich geändert');
    expect(screen.getByTestId('household-announcements')).toHaveTextContent('von Hand gelesen');
  });

  it.each([
    ['en' as const, 'Automatic source check', 'read by hand', 'not checked automatically'],
    ['uk' as const, 'Автоматична перевірка джерел', 'вручну', 'автоматично не перевіряються'],
    [
      'ru' as const,
      'Автоматическая проверка источников',
      'вручную',
      'автоматически не проверяются',
    ],
  ])('says both in %s', (locale, check, byHand, limit) => {
    show(ready(), locale);

    expect(screen.getByTestId('household-checked')).toHaveTextContent(check);
    expect(screen.getByTestId('household-announcements')).toHaveTextContent(byHand);
    expect(screen.getByTestId('household-announcements')).toHaveTextContent(limit);
  });

  it('says neither while the bins are off', () => {
    show({ status: 'off' });

    expect(screen.queryByTestId('household-checked')).not.toBeInTheDocument();
    expect(screen.queryByTestId('household-announcements')).not.toBeInTheDocument();
  });
});

/**
 * What the panel discloses when the dates rest on more than one published edition.
 *
 * Each year is its own document with its own revision, so one source link cannot stand for both, and
 * the older reading of the announcements cannot be improved by a newer transcription.
 */
describe('a range resting on two editions', () => {
  const BOTH: HouseholdRules = {
    ...RULES,
    editions: [
      { ...EDITION, announcementsReviewedThrough: '2026-09-20' },
      { ...EDITION_2027, announcementsReviewedThrough: '2026-12-09' },
    ],
  };

  const acrossTheYear = () => readyWith(BOTH, { from: '2026-12-14', to: '2027-01-31' });

  it('links each edition’s own published table, labelled by its year', () => {
    show(acrossTheYear());

    expect(screen.getByRole('link', { name: /2026/ })).toHaveAttribute(
      'href',
      'https://servicebetrieb.koblenz.de/downloads/x.jpg',
    );
    expect(screen.getByRole('link', { name: /2027/ })).toHaveAttribute(
      'href',
      'https://servicebetrieb.koblenz.de/downloads/y.png',
    );
  });

  it('states the earliest hand reading, never the most flattering one', () => {
    show(acrossTheYear());

    // The December reading was made for the 2027 table and says nothing about the 2026 one.
    expect(screen.getByTestId('household-announcements')).toHaveTextContent('20.09.2026');
    expect(screen.getByTestId('household-announcements')).not.toHaveTextContent('09.12.2026');
  });

  it('links only the edition the shown range actually rests on', () => {
    show(readyWith(BOTH, { from: '2026-09-21', to: '2026-10-19' }));

    expect(screen.queryByRole('link', { name: /2027/ })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /2026/ })).toBeInTheDocument();
  });

  /**
   * One edition failing its check must not take the other's dates down with it — the defect AR-010
   * exists to fix. The panel says a period was withheld while still showing what it can.
   */
  it('shows the sound edition’s dates and says a period was withheld', () => {
    const changed2027: HouseholdRules = {
      ...BOTH,
      editions: [
        BOTH.editions[0] as Edition,
        {
          ...(BOTH.editions[1] as Edition),
          checks: { table: 'verified', parityRule: 'changed', tableLink: 'verified' },
          verification: 'changed',
        },
      ],
    };
    const state = readyWith(changed2027, { from: '2026-12-14', to: '2027-01-31' });

    expect(state.status === 'ready' && state.schedule.collections.length).toBeGreaterThan(0);
    show(state);

    expect(screen.getByTestId('household-checked')).toHaveTextContent('haben sich geändert');
  });

  /**
   * A withheld period a reader can act on.
   *
   * The intact edition's dates are still on screen above this alert. "These dates are no longer
   * current" with none named is therefore read against a list that still has dates in it, and nothing
   * tells somebody which of them it means.
   */
  it('names the days a withheld period covers', () => {
    const changed2027: HouseholdRules = {
      ...BOTH,
      editions: [
        BOTH.editions[0] as Edition,
        { ...(BOTH.editions[1] as Edition), verification: 'changed' },
      ],
    };

    show(readyWith(changed2027, { from: '2026-12-14', to: '2027-01-31' }));

    const alert = screen.getByTestId('household-withheld');

    expect(alert).toHaveRole('alert');
    expect(alert).toHaveTextContent('28.12.2026');
    expect(alert).toHaveTextContent('25.01.2027');
  });

  /**
   * A hole between two published editions, described as a hole.
   *
   * "Calculated through the 26th, nothing published after that" would be read beside the later
   * edition's dates, which are on screen. The two statements cannot both be true.
   */
  it('describes a gap between editions rather than claiming the rules simply end', () => {
    const withGap: HouseholdRules = {
      ...BOTH,
      editions: [
        BOTH.editions[0] as Edition,
        {
          ...(BOTH.editions[1] as Edition),
          editionId: 'koblenz-2028',
          weekYear: 2028,
          coverage: { from: '2028-01-03', to: '2028-12-31' },
          replacementAuthority: { from: '2028-01-03', to: '2028-12-31' },
        },
      ],
    };

    show(readyWith(withGap, { from: '2026-12-21', to: '2028-01-10' }));

    expect(screen.queryByTestId('household-coverage')).not.toBeInTheDocument();
    expect(screen.getByTestId('household-coverage-gap')).toHaveTextContent('27.12.2026');
  });

  it('still says where the rules simply stop when nothing follows the gap', () => {
    show(readyWith(RULES, { from: '2026-12-01', to: '2027-03-31' }));

    expect(screen.getByTestId('household-coverage')).toHaveTextContent('26.12.2026');
    expect(screen.queryByTestId('household-coverage-gap')).not.toBeInTheDocument();
  });

  /** The published record with a year missing out of the middle of it. */
  const NON_CONTIGUOUS: HouseholdRules = {
    ...BOTH,
    editions: [
      BOTH.editions[0] as Edition,
      {
        ...(BOTH.editions[1] as Edition),
        editionId: 'koblenz-2028',
        weekYear: 2028,
        coverage: { from: '2028-01-03', to: '2028-12-31' },
        replacementAuthority: { from: '2028-01-03', to: '2028-12-31' },
        /*
         * The 2028 table moves its New Year Monday back onto 01.01.2028 — a day no parity rule covers.
         * A published collection landing in a period with no nominal rules is what the two gap
         * sentences exist to tell apart, so the fixture has to contain one.
         */
        replacements: [{ nominalDate: '2028-01-03', actualDate: '2028-01-01', reason: 'Neujahr' }],
      },
    ],
  };

  /**
   * A view that lies entirely inside the hole.
   *
   * Nothing is covered, so a verdict derived from the covered periods had nothing to contradict and
   * said "calculated through the 26th, nothing published after that" — to somebody looking at a month
   * the same operator has published a table for.
   */
  it('calls a view entirely inside a gap a gap, not the end of publication', () => {
    show(readyWith(NON_CONTIGUOUS, { from: '2027-05-01', to: '2027-05-10' }));

    expect(screen.queryByTestId('household-coverage')).not.toBeInTheDocument();

    const gap = screen.getByTestId('household-coverage-gap');

    expect(gap).toHaveTextContent('01.05.2027');
    expect(gap).toHaveTextContent('10.05.2027');
  });

  /**
   * The horizon is the end of the record, not the end of its first contiguous run.
   *
   * This assertion used to name 26.12.2026 — the end of the 2026 edition — to a reader with the 2028
   * dates in front of them. "The operator has not published holiday changes beyond that yet" is
   * disproved by the list on the same screen.
   */
  it('says both things about a view that crosses the gap and runs past the end', () => {
    show(readyWith(NON_CONTIGUOUS, { from: '2026-12-21', to: '2029-06-30' }));

    expect(screen.getByTestId('household-coverage')).toHaveTextContent('31.12.2028');
    expect(screen.getByTestId('household-coverage')).not.toHaveTextContent('26.12.2026');
    expect(screen.getAllByTestId('household-coverage-gap')[0]).toHaveTextContent('27.12.2026');
  });

  it('names the end of the record for a view lying entirely past it', () => {
    show(readyWith(NON_CONTIGUOUS, { from: '2029-01-01', to: '2029-01-31' }));

    expect(screen.getByTestId('household-coverage')).toHaveTextContent('31.12.2028');
    expect(screen.queryByTestId('household-coverage-gap')).not.toBeInTheDocument();
  });

  /**
   * A gap a published collection lands in, described without denying the date beside it.
   *
   * The 2028 table moves its New Year Monday back onto 01.01.2028, which no parity rule covers. The
   * date is on screen; "no dates are calculated for that period" would be false.
   */
  it('does not deny a calculated date that lands inside a gap', () => {
    show(readyWith(NON_CONTIGUOUS, { from: '2028-01-01', to: '2028-01-01' }), 'en');

    const gap = screen.getByTestId('household-coverage-gap');

    expect(gap).toHaveTextContent('No published rules cover Jan 1, 2028');
    expect(gap).toHaveTextContent('Only collections the operator has expressly moved into it');
    expect(gap).not.toHaveTextContent('No dates are calculated');
  });

  it('is denied for a gap no collection lands in', () => {
    show(readyWith(NON_CONTIGUOUS, { from: '2027-05-01', to: '2027-05-10' }), 'en');

    const gap = screen.getByTestId('household-coverage-gap');

    expect(gap).toHaveTextContent('No dates are calculated for that period');
    expect(gap).not.toHaveTextContent('expressly moved');
  });

  it.each([
    ['de', 'Berechnet werden nur Termine'],
    ['en', 'Only collections the operator has expressly moved into it'],
    ['uk', 'Обчислюються лише вивезення'],
    ['ru', 'Рассчитываются только вывозы'],
  ] as const)('words a gap that receives a collection in %s', (locale, fragment) => {
    show(readyWith(NON_CONTIGUOUS, { from: '2028-01-01', to: '2028-01-01' }), locale);

    expect(screen.getByTestId('household-coverage-gap')).toHaveTextContent(fragment);
  });

  it.each([
    ['de', 'liegen keine veröffentlichten Regeln vor'],
    ['en', 'No published rules cover'],
    ['uk', 'немає опублікованих правил'],
    ['ru', 'нет опубликованных правил'],
  ] as const)('words the gap in %s', (locale, fragment) => {
    show(readyWith(NON_CONTIGUOUS, { from: '2027-05-01', to: '2027-05-10' }), locale);

    expect(screen.getByTestId('household-coverage-gap')).toHaveTextContent(fragment);
  });

  /**
   * The same record, with the last table moving a date past its own final day.
   *
   * The horizon and an arrival are both true of 05.01.2029: complete coverage stops on 31.12.2028, and
   * a verified collection happens five days later. The plain horizon sentence was printed beside it.
   */
  const MOVED_PAST_THE_END: HouseholdRules = {
    ...NON_CONTIGUOUS,
    editions: [
      NON_CONTIGUOUS.editions[0] as Edition,
      {
        ...(NON_CONTIGUOUS.editions[1] as Edition),
        replacements: [
          ...((NON_CONTIGUOUS.editions[1] as Edition).replacements ?? []),
          { nominalDate: '2028-12-25', actualDate: '2029-01-05', reason: 'Weihnachten' },
        ],
      },
    ],
  };

  it('does not deny a calculated date that lands past the end of the record', () => {
    show(readyWith(MOVED_PAST_THE_END, { from: '2029-01-05', to: '2029-01-05' }), 'en');

    const horizon = screen.getByTestId('household-coverage');

    // The record still ends where it ends, and the sentence still names that day.
    expect(horizon).toHaveTextContent('Calculated to Dec 31, 2028');
    expect(horizon).toHaveTextContent('only collections the operator has expressly moved there');
    expect(horizon).not.toHaveTextContent('has not published holiday changes beyond that yet');
  });

  it('keeps the plain horizon sentence when nothing lands past the end', () => {
    show(readyWith(MOVED_PAST_THE_END, { from: '2029-02-01', to: '2029-02-28' }), 'en');

    const horizon = screen.getByTestId('household-coverage');

    expect(horizon).toHaveTextContent('has not published holiday changes beyond that yet');
    expect(horizon).not.toHaveTextContent('expressly moved there');
  });

  it.each([
    ['de', 'Danach werden nur Termine berechnet'],
    ['en', 'only collections the operator has expressly moved there'],
    ['uk', 'Після цієї дати обчислюються лише вивезення'],
    ['ru', 'После этой даты рассчитываются только вывозы'],
  ] as const)('words a horizon that receives a collection in %s', (locale, fragment) => {
    show(readyWith(MOVED_PAST_THE_END, { from: '2029-01-05', to: '2029-01-05' }), locale);

    expect(screen.getByTestId('household-coverage')).toHaveTextContent(fragment);
  });
});
