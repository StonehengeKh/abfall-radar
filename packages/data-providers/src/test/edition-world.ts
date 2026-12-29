import { expect } from 'vitest';
import type { FetchLike } from '../node/dependencies';
import type { SummaryMapping } from '../node/normalize';
import { createOfficialScheduleReader } from '../node/official-schedule';
import type { CollectionSourceManifest, DateRange, ServiceAreaSource } from '../source';
import { createMutableClock } from './fake-fetch';
import { allDayEvent, buildCalendar } from './ics-fixtures';

/**
 * A fixture service area with two calendar editions, `old` (2026) and `new` (2027), read through the real
 * provider reader with a settable clock. Each test publishes what each edition currently serves and reads.
 *
 * The fixture key follows the independent closure review of Phase 3 revision 1: `x`, `y` and `z` are `UID`s;
 * X1 is `x` on 21 December at `SEQUENCE:1`, Y the packaging round on 29 December, Z paper on 7 January.
 */

const HOST = 'calendar.example.test';
export const HOUR = 60 * 60 * 1000;
export const LATER = 7 * HOUR;

const mapping: SummaryMapping = new Map([
  ['Paper', { wasteTypes: ['paper'], timingKind: 'all_day', collectionMode: 'curbside' }],
  ['Packaging', { wasteTypes: ['yellow_bag'], timingKind: 'all_day', collectionMode: 'curbside' }],
]);

const edition = (
  editionId: string,
  validFrom: string,
  validTo: string,
): CollectionSourceManifest => ({
  providerId: 'fixture-provider',
  editionId,
  serviceAreaId: 'fixture-north',
  locality: 'Fixture City',
  areaName: 'North',
  sourceName: 'Fixture operator',
  attribution: 'Fixture operator',
  landingPageUrl: `https://${HOST}/`,
  calendarUrl: `https://${HOST}/${editionId}.ics`,
  origin: { scheme: 'https', hostname: HOST, port: 443 },
  acceptedContentTypes: ['text/calendar'],
  timeZone: 'Europe/Berlin',
  validFrom,
  validTo,
  coverage: ['paper', 'yellow_bag'],
});

export const OLD = edition('old', '2026-01-01', '2026-12-31');
export const NEW = edition('new', '2027-01-01', '2027-12-31');
export const AREA: ServiceAreaSource = {
  providerId: 'fixture-provider',
  serviceAreaId: 'fixture-north',
  locality: 'Fixture City',
  areaName: 'North',
  timeZone: 'Europe/Berlin',
  editions: [OLD, NEW],
};

export const WIDE: DateRange = { from: '2026-12-01', to: '2027-01-31' };
export const DECEMBER: DateRange = { from: '2026-12-01', to: '2026-12-31' };

export interface Entry {
  readonly uid: string;
  readonly date: string;
  readonly summary?: 'Paper' | 'Packaging';
  readonly sequence?: number;
  readonly lastModified?: string;
  readonly status?: 'CONFIRMED' | 'CANCELLED';
  /** Raw extra content lines, for decision properties stated more than once. */
  readonly extra?: readonly string[];
}

const block = ({
  uid,
  date,
  summary = 'Paper',
  sequence,
  lastModified,
  status,
  extra = [],
}: Entry) =>
  allDayEvent({
    uid,
    summary,
    date: date.replaceAll('-', ''),
    location: 'North',
    properties: [
      ...(sequence === undefined ? [] : [`SEQUENCE:${sequence}`]),
      ...(lastModified === undefined ? [] : [`LAST-MODIFIED:${lastModified}`]),
      ...(status === undefined ? [] : [`STATUS:${status}`]),
      ...extra,
    ],
  });

export const X1: Entry = { uid: 'x', date: '2026-12-21', sequence: 1, status: 'CONFIRMED' };
export const Y: Entry = { uid: 'y', date: '2026-12-29', summary: 'Packaging', sequence: 1 };
export const Z: Entry = { uid: 'z', date: '2027-01-07', sequence: 1 };
/** `x` moved into the next year's file. */
export const X2_MOVED: Entry = { uid: 'x', date: '2027-01-02', sequence: 2 };
/** `x` moved within its own file. */
export const X2_LOCAL: Entry = { uid: 'x', date: '2026-12-22', sequence: 2 };
export const X3_CANCELLED: Entry = {
  uid: 'x',
  date: '2026-12-21',
  sequence: 3,
  status: 'CANCELLED',
};

export type Reply = { readonly status: number; readonly body?: string };

export const file = (...entries: Entry[]): Reply => ({
  status: 200,
  body: buildCalendar({ events: entries.map(block) }),
});

export const DOWN: Reply = { status: 503 };

/** Each edition answers whatever it currently publishes; a step changes that and moves the clock. */
export const world = (initial: { old: Reply; new: Reply }) => {
  const published = { ...initial };
  const fetch: FetchLike = async (input) => {
    const path = new URL(String(input)).pathname;
    const reply = path.includes('/new') ? published.new : published.old;

    return new Response(reply.body ?? null, {
      status: reply.status,
      headers: { 'content-type': 'text/calendar' },
    });
  };
  const start = new Date('2026-12-02T09:00:00Z');
  const clock = createMutableClock(start);
  const reader = createOfficialScheduleReader({ fetch, clock, mapping });

  return {
    read: (range: DateRange = WIDE) => reader.read(AREA, range),
    publish: (next: { old?: Reply; new?: Reply }) => {
      Object.assign(published, next);
    },
    /** Hours since the first read: the clock is set, not nudged, so each step names its own instant. */
    at: (hours: number) => clock.set(new Date(start.getTime() + hours * HOUR)),
    later: () => clock.advance(LATER),
  };
};

export type Read = Awaited<ReturnType<ReturnType<typeof world>['read']>>;

export const dated = (result: Read) => result.events.map((event) => `${event.date} ${event.type}`);

export const stateOn = (result: Read, date: string) =>
  result.periods.find((period) => date >= period.from && date <= period.to)?.state;

const MILLISECONDS_PER_DAY = 24 * HOUR;

export const days = (range: DateRange): string[] => {
  const all: string[] = [];

  for (
    let at = Date.parse(`${range.from}T00:00:00Z`);
    at <= Date.parse(`${range.to}T00:00:00Z`);
    at += MILLISECONDS_PER_DAY
  ) {
    all.push(new Date(at).toISOString().slice(0, 10));
  }

  return all;
};

/** Every single day agrees with the wide answer filtered to it — events and the state of the day. */
export const expectRangeInvariant = async (
  w: ReturnType<typeof world>,
  range: DateRange = WIDE,
) => {
  const wide = await w.read(range);

  for (const day of days(range)) {
    const single = await w.read({ from: day, to: day });

    expect({ day, events: dated(single), state: stateOn(single, day) }).toEqual({
      day,
      events: dated(wide).filter((event) => event.startsWith(day)),
      state: stateOn(wide, day),
    });
  }
};
