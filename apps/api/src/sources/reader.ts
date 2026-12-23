import {
  type Clock,
  type OfficialScheduleReader,
  systemClock,
} from '@abfall-radar/data-providers/node';
import type { Pool } from 'pg';
import { ApiProblem } from '../http/problem-details';
import { readCalendar } from './calendars';
import { readHousehold } from './household';
import { registration } from './registration';

// Driver errors and database payloads must not cross Fastify's logging
// boundary. A configured reader never falls through to a network provider.
const available = async <T>(run: () => Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch {
    throw ApiProblem.upstreamSourceUnavailable();
  }
};
export const persistentReader = (pool: Pool, clock: Clock = systemClock) => {
  const reader: OfficialScheduleReader = {
    read: (area, range) =>
      available(() => readCalendar(pool, { area, mapping: registration.mapping }, range, clock)),
  };
  return { reader, clock, householdRules: () => available(() => readHousehold(pool, clock)) };
};
