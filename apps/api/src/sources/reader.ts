import {
  type Clock,
  type OfficialScheduleReader,
  systemClock,
} from '@abfall-radar/data-providers/node';
import type { Pool } from 'pg';
import { ApiProblem } from '../http/problem-details';
import { calendarRelease } from './calendar-release';
import { readCalendar } from './calendars';
import { readHousehold, UnverifiedHousehold } from './household';
import { admission, batch, headHints, ReadBusy } from './read-budget';
import { readiness } from './readiness';
import { registration } from './registration';
import type { Head } from './store';

// Driver errors and database payloads must not cross Fastify's logging
// boundary. A configured reader never falls through to a network provider.
const available = async <T>(run: () => Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ReadBusy) throw new ApiProblem('SERVICE_BUSY');
    if (error instanceof UnverifiedHousehold) throw new ApiProblem('SOURCE_NOT_VERIFIED');
    throw new ApiProblem('STORAGE_UNAVAILABLE');
  }
};
export const persistentReader = (pool: Pool, clock: Clock = systemClock, rate = 8) => {
  const hints = headHints(pool, { rate });
  const probeHints = headHints(pool);
  const probe = admission(1, 12);
  const ready = batch(async () =>
    probe() ? readiness(pool, clock, probeHints) : { ready: false, status: 'busy' },
  );
  // A hint returned by identity has just been confirmed by SQL. Decoding
  // its entire historical ledger again per caller would dominate CPU time.
  // Cache only immutable evidence. Dates, range and freshness stay per read.
  const decoded = new WeakMap<Head, ReturnType<typeof calendarRelease>>();
  const release: typeof calendarRelease = (source, head) => {
    if (!head) return calendarRelease(source, head);
    const cached = decoded.get(head);
    if (cached) return cached;
    const value = calendarRelease(source, head);
    decoded.set(head, value);
    return value;
  };
  const reader: OfficialScheduleReader = {
    read: (area, range) =>
      available(() =>
        readCalendar(pool, { area, mapping: registration.mapping }, range, clock, hints, release),
      ),
  };
  return {
    ready,
    reader,
    clock,
    householdRules: () => available(() => readHousehold(pool, clock, hints)),
  };
};
