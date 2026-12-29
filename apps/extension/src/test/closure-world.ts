import { vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing';
import { showReminder } from '@/src/background/reminder';
import {
  type ApiBody,
  deferred,
  deliver,
  eveningOf,
  notifications,
  rebuild,
  SELECTION,
  server,
  settle,
  type WorkerGateway,
  type World,
} from './worker-world';
export const CLOCK = '2026-12-20T17:00:00.000Z';

/**
 * Deterministic storage faults by **storage key substring**, as the review injected them: `refuse(operation, name,
 * times)` makes the next `times` calls of that operation that name a key containing `name` reject. One spy per
 * operation, installed once per test.
 */
export const faults = () => {
  const local = fakeBrowser.storage.local;
  const rules: { operation: 'get' | 'set' | 'remove'; name: string; left: number }[] = [];
  const reached: string[] = [];
  const names = (keys: unknown): string => JSON.stringify(keys ?? null) ?? '';
  const refused = (operation: 'get' | 'set' | 'remove', keys: unknown): boolean => {
    const rule = rules.find(
      (candidate) =>
        candidate.operation === operation &&
        candidate.left > 0 &&
        names(keys).includes(candidate.name),
    );

    if (rule === undefined) {
      return false;
    }

    rule.left -= 1;
    reached.push(`${operation} ${rule.name}`);

    return true;
  };
  const get = local.get.bind(local);
  const set = local.set.bind(local);
  const remove = local.remove.bind(local);

  vi.spyOn(local, 'get').mockImplementation(async (keys) => {
    if (refused('get', keys)) {
      throw new Error('refused get');
    }

    return get(keys);
  });
  let gate: { arrive: () => void; release: Promise<boolean> } | undefined;
  vi.spyOn(local, 'set').mockImplementation(async (items) => {
    if (refused('set', Object.keys(items))) {
      throw new Error('refused set');
    }

    if (gate && names(Object.keys(items)).includes('schedule-cache:')) {
      const held = gate;
      gate = undefined;
      held.arrive();
      if (await held.release) throw new Error('held refusal');
    }
    return set(items);
  });
  vi.spyOn(local, 'remove').mockImplementation(async (keys) => {
    if (refused('remove', keys)) {
      throw new Error('refused remove');
    }

    return remove(keys);
  });

  return {
    gateNextRecord: () => {
      const arrival = deferred();
      const release = deferred<boolean>();
      gate = { arrive: arrival.resolve, release: release.promise };
      return { entered: arrival.promise, finish: release.resolve };
    },
    refuse: (
      operation: 'get' | 'set' | 'remove',
      name: string,
      times = Number.POSITIVE_INFINITY,
    ) => {
      rules.push({ operation, name, left: times });
    },
    allow: (operation: 'get' | 'set' | 'remove', name: string) => {
      for (const rule of rules) {
        if (rule.operation === operation && rule.name === name) {
          rule.left = 0;
        }
      }
    },
    /** Which refusals were actually reached, so a test proves its fault happened. */
    reached,
  };
};

/** One independent row: empty storage, settings with reminders on and no household, an offline API. */
export const world = async (instant = CLOCK) => {
  let clock = instant;
  const now = () => new Date(clock);
  const api: World = server();

  await settle(null);

  let gateway = api.gateway(now);
  const shown = notifications();

  return {
    api,
    now,
    shown,
    get gateway(): WorkerGateway {
      return gateway;
    },
    setClock: (value: string) => {
      clock = value;
    },
    feed: (answer: ApiBody) => deliver(api, gateway, answer),
    restart: () => {
      gateway = rebuild(api, now);
    },
    /** The evening alarm of `date`, on the clock it would fire at. */
    alarm: async (date: string) => {
      clock = eveningOf(date).toISOString();
      await showReminder({ gateway, now });
      clock = instant;
    },
    /** What a restore of one day presents, as the reminder asks for it; `null` for nothing. */
    day: async (date: string) => {
      const result = await gateway.restoreCachedSchedule(SELECTION, undefined, {
        daysAhead: 0,
        at: new Date(`${date}T10:00:00.000Z`),
      });

      return result === null
        ? null
        : result.schedule.events.map((event) => `${event.date} ${event.wasteType}`);
    },
  };
};
