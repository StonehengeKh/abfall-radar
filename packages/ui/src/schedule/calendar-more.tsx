import {
  addCalendarDays,
  type CoveragePeriod,
  isUnreadable,
  type ScheduleMessages,
} from '@abfall-radar/schedule-format';
import { useRef, useState } from 'react';

export type LoadCalendar = (to: string) => Promise<boolean>;

/** The owner publishes a replacement covering schedule. The control owns
 * only the pending interaction and keeps focus during loading and retry. */
export const CalendarMore = ({
  through,
  until,
  uncovered,
  load,
  messages,
}: {
  readonly through: string;
  readonly until: string;
  readonly uncovered: readonly CoveragePeriod[];
  readonly load: LoadCalendar;
  readonly messages: ScheduleMessages;
}) => {
  const busy = useRef(false);
  const [state, setState] = useState<'ready' | 'loaded' | 'loading' | 'failed'>('ready');
  const text = messages.browse;
  const more = through < until;
  const hidden = uncovered.some((p) => p.state === 'fresh' || p.state === 'stale');
  const retry = uncovered.some((p) => isUnreadable(p.state));
  const done = !more && !hidden && !retry;
  const pending = state === 'loading';
  const failed = state === 'failed';
  const run = async () => {
    if (busy.current || done) return;
    busy.current = true;
    setState('loading');
    const to = addCalendarDays(through, 90);
    try {
      const ok = await load(to < until ? to : until);
      setState(ok ? 'loaded' : 'failed');
    } catch {
      setState('failed');
    } finally {
      busy.current = false;
    }
  };
  return (
    <div className="flex min-w-0 flex-col gap-1 [overflow-anchor:none]">
      <button
        type="button"
        className="min-h-11 w-full rounded-ar-md border border-ar-border bg-ar-surface px-3 py-2 text-sm font-semibold text-ar-text wrap-anywhere enabled:cursor-pointer aria-disabled:cursor-default focus-visible:outline-ar-focus"
        aria-disabled={pending || done}
        onClick={run}
      >
        {pending
          ? text.loading
          : done
            ? text.end
            : failed || (!more && !hidden)
              ? text.retry
              : text.more}
      </button>
      <span
        role="status"
        aria-atomic="true"
        className={failed ? 'text-sm text-ar-danger' : 'sr-only'}
      >
        {pending
          ? text.loading
          : failed
            ? text.failure
            : done
              ? text.end
              : state === 'loaded'
                ? text.loaded
                : ''}
      </span>
    </div>
  );
};
