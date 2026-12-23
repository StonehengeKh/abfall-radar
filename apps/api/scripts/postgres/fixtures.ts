import assert from 'node:assert/strict';
import { koblenzServiceAreas, koblenzSummaryMapping } from '@abfall-radar/data-providers/node';
import type { Runtime } from '../../src/sources/calendars';

export const sourceFor = (id = 'koblenz-neuendorf') => {
  const area = koblenzServiceAreas.find((a) => a.serviceAreaId === id);
  assert(area);
  return { area, mapping: koblenzSummaryMapping };
};
export const event = (
  uid: string,
  day: string,
  title = 'Altpapier',
  sequence = 0,
  modified = '20261101T000000Z',
  status = 'CONFIRMED',
) =>
  [
    'BEGIN:VEVENT',
    `UID:${uid}`,
    'DTSTAMP:20260901T000000Z',
    `DTSTART;VALUE=DATE:${day.replaceAll('-', '')}`,
    `SUMMARY:${title}`,
    'LOCATION:Neuendorf',
    `SEQUENCE:${sequence}`,
    `LAST-MODIFIED:${modified}`,
    `STATUS:${status}`,
    'END:VEVENT',
  ].join('\r\n');
export const calendar = (...events: string[]) =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Test//EN',
    'METHOD:PUBLISH',
    'X-WR-TIMEZONE:Europe/Berlin',
    ...events,
    'END:VCALENDAR',
    '',
  ].join('\r\n');
export const december = calendar(event('o', '2026-12-29', 'Gelber Sack'));
export const march = event('yy', '2027-03-05', 'Gelber Sack');
export const original = calendar(
  event('x', '2027-02-12', 'Altpapier', 0, '20270101T000000Z'),
  march,
);
export const moved = calendar(event('x', '2027-02-14', 'Altpapier', 0, '20270201T000000Z'), march);
export const cross = calendar(
  event('x', '2027-02-12', 'Altpapier', 0, '20270101T000000Z'),
  march,
  event('o', '2027-02-20', 'Gelber Sack', 1),
);
export const fixture = (
  time: string,
  second: string | number,
  first: string | number = december,
): Runtime => ({
  clock: { now: () => new Date(time) },
  fetch: async (input) => {
    const value = String(input).includes('2027') ? second : first;
    return typeof value === 'string'
      ? new Response(value, { headers: { 'content-type': 'text/calendar', etag: '"fixture"' } })
      : new Response(null, { status: value });
  },
});
export const route = (from: string, to = from, coverage = 'partial') =>
  '/api/v1/providers/koblenz-servicebetrieb/service-areas/koblenz-neuendorf/collection-events?from=' +
  from +
  '&to=' +
  to +
  '&coverage=' +
  coverage;
