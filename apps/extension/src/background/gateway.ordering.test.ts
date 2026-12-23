import { createApiClient } from '@abfall-radar/api-client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing';
import { defaultSettings } from '@/src/storage/settings';
import { writeSettings } from '@/src/storage/settings-repository';
import { modesFor } from '@/src/test/fixtures';
import { storedSchedule } from '@/src/test/schedule-store';
import { createGateway } from './gateway';
import { showReminder } from './reminder';

/**
 * Late responses, ordered by evidence rather than by completion.
 *
 * Every case holds each HTTP response behind its own barrier and releases them in a chosen order, through the
 * real API client, the real gateway, the real persisted cache and the real reminder. Only the network and the
 * notification surface are replaced.
 *
 * The defect: two responses for one area can share `meta.retrievedAt` — the **oldest** retrieval across
 * calendars — while disagreeing about a newer calendar. Equal timestamps were taken as permission to overwrite,
 * so an older response that finished last restored a collection the newer one had already cancelled, and the
 * reminder then announced it. Ordering is now decided per calendar from `meta.editions`.
 */

const ORIGIN = 'http://127.0.0.1:3000';
const PROVIDER = 'koblenz-servicebetrieb';
const AREA = 'koblenz-neuendorf';
const OTHER_AREA = 'koblenz-karthause-1';

const T0 = '2026-12-01T05:00:00.000Z';
const T1 = '2027-01-05T05:00:00.000Z';
const T2 = '2027-01-07T05:00:00.000Z';
const T3 = '2027-01-08T05:00:00.000Z';

const NOW = new Date('2027-01-08T17:00:00.000Z');

const curbside = (area: string, date: string, wasteType: string, title: string) => ({
  id: `${PROVIDER}-${area}-${wasteType}-${date}`,
  serviceAreaId: area,
  wasteType,
  date,
  title,
  source: 'municipal_ics',
  collectionMode: 'curbside',
  timing: { kind: 'all_day' },
});

const dropOff = (area: string) => ({
  id: `${PROVIDER}-${area}-hazardous-2027-01-09`,
  serviceAreaId: area,
  wasteType: 'hazardous',
  date: '2027-01-09',
  title: 'Schadstoffe / Elektrokleinteile',
  source: 'municipal_ics',
  collectionMode: 'mobile_drop_off',
  timing: {
    kind: 'time_window',
    startsAt: '2027-01-09T07:00:00Z',
    endsAt: '2027-01-09T09:00:00Z',
    timeZone: 'Europe/Berlin',
  },
  location: { name: 'Kirmesplatz (Am Ufer)' },
});

interface Answer {
  readonly events: readonly unknown[];
  readonly editions: readonly { id: string; retrievedAt: string }[];
  /** Days of the requested range the API could not read, if any. */
  readonly unreadFrom?: string;
}

const body = (area: string, from: string, to: string, answer: Answer) => {
  const read = answer.unreadFrom === undefined ? to : previousDay(answer.unreadFrom);

  return {
    data: answer.events,
    meta: {
      provider: { id: PROVIDER, name: 'Kommunaler Servicebetrieb', sourceKind: 'official_ics' },
      serviceArea: { id: area, locality: 'Koblenz', name: area },
      source: {
        name: 'Kommunaler Servicebetrieb',
        landingPageUrl:
          'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine-digital/',
        attribution: 'Kommunaler Servicebetrieb, Koblenz',
        timeZone: 'Europe/Berlin',
      },
      // The oldest retrieval across calendars: identical for every answer below, on purpose.
      retrievedAt: T0,
      validFrom: '2026-01-01',
      validTo: '2027-12-31',
      freshness: 'fresh',
      coverage: {
        wasteTypes: ['hazardous', 'paper', 'small_electronics', 'yellow_bag'],
        collectionModes: modesFor(['hazardous', 'paper', 'small_electronics', 'yellow_bag']),
      },
      range: { from, to },
      periods:
        answer.unreadFrom === undefined
          ? [{ from, to, state: 'fresh' }]
          : [
              { from, to: read, state: 'fresh' },
              { from: answer.unreadFrom, to, state: 'unavailable' },
            ],
      editions: answer.editions,
    },
  };
};

const previousDay = (date: string) =>
  new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });

/** One held HTTP response, released by the test. */
interface Barrier {
  readonly release: (answer: Answer) => void;
  readonly requested: Promise<void>;
}

const harness = () => {
  const pending: { area: string; from: string; to: string; settle: (answer: Answer) => void }[] =
    [];
  const arrivals: (() => void)[] = [];

  const gateway = createGateway({
    client: createApiClient({
      baseUrl: ORIGIN,
      fetch: async (url) => {
        const text = String(url);

        if (text.includes('/collection-events')) {
          const query = new URL(text).searchParams;
          const area = text.includes(OTHER_AREA) ? OTHER_AREA : AREA;
          const from = query.get('from') ?? '';
          const to = query.get('to') ?? '';

          return await new Promise<Response>((resolve) => {
            pending.push({
              area,
              from,
              to,
              settle: (answer) => resolve(json(body(area, from, to, answer))),
            });
            arrivals.shift()?.();
          });
        }

        return json({ data: [] });
      },
    }),
    logger: { warn: () => {} },
    now: () => NOW,
  });

  /** Starts a request and returns its barrier once the request has actually reached the network. */
  const start = (area: string, from: string, to: string) => {
    let arrived: () => void = () => {};
    const requested = new Promise<void>((resolve) => {
      arrived = resolve;
    });

    arrivals.push(arrived);

    const result = gateway.listCollectionEvents({
      providerId: PROVIDER,
      serviceAreaId: area,
      from,
      to,
    });
    const barrier: Barrier = {
      requested,
      release: (answer) => {
        const index = pending.findIndex(
          (entry) => entry.area === area && entry.from === from && entry.to === to,
        );
        const [entry] = pending.splice(index, 1);

        entry?.settle(answer);
      },
    };

    return { barrier, result };
  };

  /** Everything the persisted entry holds, unfiltered by any display window. */
  const stored = async (area = AREA) => {
    const entry = await storedSchedule(
      { origin: ORIGIN, providerId: PROVIDER, serviceAreaId: area },
      NOW,
    );

    return entry?.events.map((event) => `${event.date} ${event.wasteType}`) ?? null;
  };

  return { gateway, start, stored };
};

const OLDER: Answer = {
  events: [curbside(AREA, '2027-01-05', 'paper', 'Altpapier'), dropOff(AREA)],
  editions: [
    { id: 'calendar-2026', retrievedAt: T0 },
    { id: 'calendar-2027', retrievedAt: T1 },
  ],
};

/** The 2027 calendar re-read later, and the 2027-01-09 drop-off is cancelled. */
const NEWER: Answer = {
  events: [curbside(AREA, '2027-01-05', 'paper', 'Altpapier')],
  editions: [
    { id: 'calendar-2026', retrievedAt: T0 },
    { id: 'calendar-2027', retrievedAt: T2 },
  ],
};

const settle = async () => {
  await writeSettings({
    ...defaultSettings,
    selection: { providerId: PROVIDER, serviceAreaId: AREA },
    visibleWasteTypes: ['paper', 'hazardous', 'small_electronics', 'yellow_bag'],
    household: null,
  });
};

afterEach(() => {
  vi.restoreAllMocks();
  fakeBrowser.reset();
});

describe('an older response finishing last', () => {
  it('never restores a collection a newer response already cancelled', async () => {
    const { start, stored } = harness();
    const older = start(AREA, '2027-01-01', '2027-01-31');
    const newer = start(AREA, '2027-01-02', '2027-01-31');

    await Promise.all([older.barrier.requested, newer.barrier.requested]);

    newer.barrier.release(NEWER);
    await newer.result;
    older.barrier.release(OLDER);
    await older.result;

    expect(await stored()).toEqual(['2027-01-05 paper']);
  });

  it('presents the newer state to the caller of the older request, not the older response', async () => {
    const { start } = harness();
    const older = start(AREA, '2027-01-01', '2027-01-31');
    const newer = start(AREA, '2027-01-02', '2027-01-31');

    await Promise.all([older.barrier.requested, newer.barrier.requested]);
    newer.barrier.release(NEWER);
    await newer.result;
    older.barrier.release(OLDER);

    const answer = await older.result;

    expect(answer.ok).toBe(true);

    if (answer.ok) {
      const events =
        answer.data.kind === 'live'
          ? answer.data.schedule.events
          : answer.data.restored.schedule.events;

      expect(events.map((event) => event.date)).not.toContain('2027-01-09');
    }
  });

  it('gives the reminder no notification for the cancelled collection', async () => {
    await settle();

    const { gateway, start } = harness();
    const older = start(AREA, '2027-01-01', '2027-01-31');
    const newer = start(AREA, '2027-01-02', '2027-01-31');

    await Promise.all([older.barrier.requested, newer.barrier.requested]);
    newer.barrier.release(NEWER);
    await newer.result;
    older.barrier.release(OLDER);
    await older.result;

    const created = vi.spyOn(fakeBrowser.notifications, 'create');

    await showReminder({ gateway, now: () => NOW });

    expect(created).not.toHaveBeenCalled();
  });

  it('keeps complete newer data when an earlier partial response arrives after it', async () => {
    const { start, stored } = harness();
    const partial = start(AREA, '2026-12-20', '2027-01-31');
    const complete = start(AREA, '2026-12-21', '2027-01-31');

    await Promise.all([partial.barrier.requested, complete.barrier.requested]);
    complete.barrier.release(NEWER);
    await complete.result;
    partial.barrier.release({
      events: [],
      editions: [{ id: 'calendar-2026', retrievedAt: T0 }],
      unreadFrom: '2027-01-01',
    });
    await partial.result;

    expect(await stored()).toEqual(['2027-01-05 paper']);
  });
});

describe('responses that may replace what is stored', () => {
  it('accepts a newer response finishing last, and recovers after a refused stale one', async () => {
    const { start, stored } = harness();
    const first = start(AREA, '2027-01-02', '2027-01-31');

    await first.barrier.requested;
    first.barrier.release(NEWER);
    await first.result;

    const stale = start(AREA, '2027-01-01', '2027-01-31');

    await stale.barrier.requested;
    stale.barrier.release(OLDER);
    await stale.result;
    expect(await stored()).toEqual(['2027-01-05 paper']);

    const later = start(AREA, '2027-01-03', '2027-01-31');

    await later.barrier.requested;
    later.barrier.release({
      events: [curbside(AREA, '2027-01-05', 'paper', 'Altpapier'), dropOff(AREA)],
      editions: [
        { id: 'calendar-2026', retrievedAt: T0 },
        { id: 'calendar-2027', retrievedAt: T3 },
      ],
    });
    await later.result;

    // Reinstated by evidence newer than the cancellation, not by finishing last.
    expect(await stored()).toEqual(['2027-01-05 paper', '2027-01-09 hazardous']);
  });

  it('treats an equal state as the same state, whichever finishes last', async () => {
    const { start, stored } = harness();
    const one = start(AREA, '2027-01-01', '2027-01-31');
    const two = start(AREA, '2027-01-02', '2027-01-31');

    await Promise.all([one.barrier.requested, two.barrier.requested]);
    two.barrier.release(NEWER);
    await two.result;
    one.barrier.release(NEWER);
    await one.result;

    expect(await stored()).toEqual(['2027-01-05 paper']);
  });

  it('orders two areas independently', async () => {
    const { start, stored } = harness();
    const here = start(AREA, '2027-01-01', '2027-01-31');
    const there = start(OTHER_AREA, '2027-01-01', '2027-01-31');

    await Promise.all([here.barrier.requested, there.barrier.requested]);
    there.barrier.release({
      events: [curbside(OTHER_AREA, '2027-01-07', 'paper', 'Altpapier')],
      editions: [{ id: 'calendar-2027', retrievedAt: T3 }],
    });
    await there.result;
    here.barrier.release(NEWER);
    await here.result;

    expect(await stored(AREA)).toEqual(['2027-01-05 paper']);
    expect(await stored(OTHER_AREA)).toEqual(['2027-01-07 paper']);
  });
});
