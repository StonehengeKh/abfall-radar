import { formatCalendarPeriod } from './format';
import type { Locale } from './locale';
import type { ScheduleMessages } from './messages';
import type { IsoDate } from './source-day';

/**
 * What a schedule response says about the days it was asked for, and the one window a surface presents.
 *
 * The API partitions a requested range into periods: read (`fresh`, `stale`), unreadable (`unavailable`,
 * `invalid`) and unpublished (`not_published`). Both surfaces initially present one contiguous window as the
 * schedule, because the featured card, the countdown, "no collection in this period" and the extension's
 * cache and reminder are all built on one window being complete. That window is the first run of read
 * days; every other period is named, so its silence is never presented as an absence of collections.
 *
 * Shared, so the website and the extension cannot disagree about which days a schedule covers.
 */

export type CoverageState = 'fresh' | 'stale' | 'unavailable' | 'invalid' | 'not_published';

export interface CoveragePeriod {
  readonly from: IsoDate;
  readonly to: IsoDate;
  readonly state: CoverageState;
}

export interface ServedCoverage {
  /** The first contiguous run of read days: the only window presented as a complete schedule. */
  readonly servedRange: { readonly from: IsoDate; readonly to: IsoDate };
  /**
   * Every other period, in order. A read period after a gap is listed too, with its own state: it is not
   * shown, and saying nothing about it would present its days as empty.
   */
  readonly uncovered: readonly CoveragePeriod[];
}

const isRead = (state: CoverageState): boolean => state === 'fresh' || state === 'stale';

/** Whether a period's days are unknown because a calendar could not be read, rather than unpublished. */
export const isUnreadable = (state: CoverageState): boolean =>
  state === 'unavailable' || state === 'invalid';

/**
 * The window to present and what lies outside it, or `undefined` when no day was read at all — which a
 * validated response never carries, so it is treated as no schedule rather than an empty one.
 */
export const servedCoverageOf = (
  periods: readonly CoveragePeriod[],
): ServedCoverage | undefined => {
  const first = periods.findIndex((period) => isRead(period.state));

  if (first === -1) {
    return undefined;
  }

  let last = first;

  for (let next = first + 1; next < periods.length; next += 1) {
    const period = periods[next];

    if (period === undefined || !isRead(period.state)) {
      break;
    }

    last = next;
  }

  const head = periods[first];
  const tail = periods[last];

  if (head === undefined || tail === undefined) {
    return undefined;
  }

  return {
    servedRange: { from: head.from, to: tail.to },
    uncovered: periods
      .filter((_, index) => index < first || index > last)
      .map(({ from, to, state }) => ({ from, to, state })),
  };
};

/** One sentence for one period a schedule could not present, naming its days and why. */
export const uncoveredNotice = (
  messages: Pick<ScheduleMessages, 'uncovered'>,
  locale: Locale,
  period: CoveragePeriod,
): string => {
  const days = formatCalendarPeriod(locale, period.from, period.to);

  if (period.state === 'invalid') return messages.uncovered.invalid(days);
  if (period.state === 'unavailable') {
    return messages.uncovered.unreadable(days);
  }

  return period.state === 'not_published'
    ? messages.uncovered.notPublished(days)
    : messages.uncovered.notShown(days);
};

/** In a covering browse response, later confirmed runs are visible even across a
 * gap. The range is the display envelope. Its holes travel with it. */
export const browsingCoverageOf = (
  periods: readonly CoveragePeriod[],
): ServedCoverage | undefined => {
  const first = periods.find((p) => isRead(p.state));
  const last = periods.findLast((p) => isRead(p.state));
  return first && last
    ? {
        servedRange: { from: first.from, to: last.to },
        uncovered: periods.filter((p) => !isRead(p.state)),
      }
    : undefined;
};

export const inGap = (date: IsoDate, periods: readonly CoveragePeriod[]): boolean =>
  periods.some((p) => !isRead(p.state) && p.from <= date && date <= p.to);

/** A failed first edition need not make a subsequent year unreachable. Try
 * one covering read on a source problem only. No ordinary network retries. */
export const canSearchLaterYears = (code: string, end: string, horizon: string) =>
  end.slice(0, 4) < horizon.slice(0, 4) &&
  (code === 'UPSTREAM_SOURCE_UNAVAILABLE' ||
    code === 'UPSTREAM_SOURCE_INVALID' ||
    code === 'SCHEDULE_RANGE_NOT_COVERED');
