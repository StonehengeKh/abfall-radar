import { describe, expect, it } from 'vitest';
import { type CoveragePeriod, SCHEDULE_MESSAGES, servedCoverageOf, uncoveredNotice } from './index';

const DECEMBER = { from: '2026-12-20', to: '2026-12-31' } as const;
const JANUARY = { from: '2027-01-01', to: '2027-01-31' } as const;
const FEBRUARY = { from: '2027-02-01', to: '2027-02-28' } as const;

const period = (range: { from: string; to: string }, state: CoveragePeriod['state']) => ({
  ...range,
  state,
});

describe('the one window a schedule response is presented for', () => {
  it('is the whole range when every day was read', () => {
    expect(servedCoverageOf([period({ from: DECEMBER.from, to: JANUARY.to }, 'fresh')])).toEqual({
      servedRange: { from: '2026-12-20', to: '2027-01-31' },
      uncovered: [],
    });
  });

  it('joins fresh and stale periods into one run, because both were read', () => {
    expect(
      servedCoverageOf([period(DECEMBER, 'stale'), period(JANUARY, 'fresh')])?.servedRange,
    ).toEqual({
      from: '2026-12-20',
      to: '2027-01-31',
    });
  });

  it('keeps December and names January when the new calendar could not be read', () => {
    expect(servedCoverageOf([period(DECEMBER, 'fresh'), period(JANUARY, 'unavailable')])).toEqual({
      servedRange: DECEMBER,
      uncovered: [period(JANUARY, 'unavailable')],
    });
  });

  it('starts at the first read day when the old calendar could not be read', () => {
    expect(servedCoverageOf([period(DECEMBER, 'invalid'), period(JANUARY, 'fresh')])).toEqual({
      servedRange: JANUARY,
      uncovered: [period(DECEMBER, 'invalid')],
    });
  });

  it('never bridges an interior gap: days read after it are named, not presented', () => {
    expect(
      servedCoverageOf([
        period(DECEMBER, 'fresh'),
        period(JANUARY, 'not_published'),
        period(FEBRUARY, 'fresh'),
      ]),
    ).toEqual({
      servedRange: DECEMBER,
      uncovered: [period(JANUARY, 'not_published'), period(FEBRUARY, 'fresh')],
    });
  });

  it('has no window at all when nothing was read', () => {
    expect(
      servedCoverageOf([period(DECEMBER, 'unavailable'), period(JANUARY, 'invalid')]),
    ).toBeUndefined();
    expect(servedCoverageOf([])).toBeUndefined();
  });
});

describe('the notice for a period that is not presented', () => {
  const january = (state: CoveragePeriod['state']) => period(JANUARY, state);

  it.each([
    [
      'unavailable',
      'Die offiziellen Termine für 01.01.2027 – 31.01.2027 konnten gerade nicht geladen werden.',
    ],
    [
      'invalid',
      'Die offiziellen Termine für 01.01.2027 – 31.01.2027 konnten nicht bestätigt werden. Unklare oder widersprüchliche Angaben werden nicht angezeigt.',
    ],
    [
      'not_published',
      'Für 01.01.2027 – 31.01.2027 hat der Betrieb noch keine offiziellen Termine veröffentlicht.',
    ],
    ['fresh', 'Die Termine für 01.01.2027 – 31.01.2027 werden nicht angezeigt'],
  ] as const)('names the days and the reason for %s', (state, expected) => {
    expect(uncoveredNotice(SCHEDULE_MESSAGES.de, 'de', january(state))).toContain(expected);
  });

  it('names a single day as one date', () => {
    expect(
      uncoveredNotice(
        SCHEDULE_MESSAGES.en,
        'en',
        period({ from: '2027-01-01', to: '2027-01-01' }, 'unavailable'),
      ),
    ).toMatch(/^The official dates for Jan 1, 2027 could not be loaded/);
  });

  it.each(['de', 'en', 'uk', 'ru'] as const)('has a sentence for every reason in %s', (locale) => {
    const messages = SCHEDULE_MESSAGES[locale];
    expect(uncoveredNotice(messages, locale, january('invalid'))).not.toEqual(
      uncoveredNotice(messages, locale, january('unavailable')),
    );
    for (const state of ['unavailable', 'invalid', 'not_published', 'fresh'] as const) {
      const notice = uncoveredNotice(SCHEDULE_MESSAGES[locale], locale, january(state));

      expect(notice.length).toBeGreaterThan(20);
      expect(notice).toMatch(/2027/);
    }
  });
});
