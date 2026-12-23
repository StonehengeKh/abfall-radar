import { afterEach, describe, expect, it } from 'vitest';
import type { CollectionSourceManifest } from '../source';
import { BERLIN_ZONE_LINE, buildCalendar } from '../test/ics-fixtures';
import { parseCalendar } from './calendar';
import { koblenzManifests } from './koblenz/manifest';
import { koblenzSummaryMapping } from './koblenz/summary-mapping';
import { normalizeCalendar } from './normalize';

/**
 * The time basis of every timed value, decided from the calendar text and never from the host.
 *
 * A date-time without `Z` and without `TZID` is *floating*: RFC 5545 gives it no instant at all, and the parser
 * builds it in whatever zone the process runs in. Comparing the resulting `Date` against a reviewed UTC instant
 * therefore matched on a UTC host and failed everywhere else, so whether an unreviewed entry was admitted as a
 * reviewed all-day collection depended on the server's `TZ`. These cases run the same calendar under three host
 * zones and require one decision for all of them.
 *
 * The reviewed entries are the real Pfaffendorfer Höhe manifests. The accepted forms are copied from the
 * operator's published files (2026-12-20): `DTSTART:20261217T230000Z` / `DTEND:20261218T000000Z`, and in 2027
 * `20271209T230000Z`–`20271210T000000Z` and `20271230T230000Z`–`20271231T000000Z`. Each is checked against the
 * printed Abfallratgeber in the manifest's own `evidence`: Gelber Sack on 18.12.26, 10.12.27 and 31.12.27.
 */

const HOST_ZONES = ['UTC', 'Europe/Berlin', 'America/New_York'] as const;

const ORIGINAL_TZ = process.env.TZ;

afterEach(() => {
  if (ORIGINAL_TZ === undefined) {
    delete process.env.TZ;
  } else {
    process.env.TZ = ORIGINAL_TZ;
  }
});

const pfaffendorferHoehe = (editionId: string): CollectionSourceManifest => {
  const found = koblenzManifests.find(
    (candidate) =>
      candidate.serviceAreaId === 'koblenz-pfaffendorfer-hoehe' &&
      candidate.editionId === editionId,
  );

  if (found === undefined) {
    throw new Error(`No Pfaffendorfer Höhe manifest for ${editionId}`);
  }

  return found;
};

const event = (lines: readonly string[], summary = 'Gelber Sack') =>
  [
    'BEGIN:VEVENT',
    'UID:reviewed',
    'DTSTAMP:20251203T124843Z',
    ...lines,
    'LOCATION:Pfaffendorfer Höhe',
    `SUMMARY:${summary}`,
    'END:VEVENT',
  ].join('\r\n');

/** Normalizes under one host zone, returning the events or the refusal reason. */
const underHostZone = (
  zone: string,
  manifest: CollectionSourceManifest,
  lines: readonly string[],
  summary?: string,
) => {
  process.env.TZ = zone;

  try {
    return {
      events: normalizeCalendar({
        manifest,
        mapping: koblenzSummaryMapping,
        calendar: parseCalendar(
          buildCalendar({ zoneLines: [BERLIN_ZONE_LINE], events: [event(lines, summary)] }),
          manifest,
        ),
      }).map(({ type, date, timing, collectionMode }) => ({ type, date, timing, collectionMode })),
    };
  } catch (error) {
    return { refused: (error as { reason?: string }).reason ?? String(error) };
  }
};

const decisions = (
  manifest: CollectionSourceManifest,
  lines: readonly string[],
  summary?: string,
) => HOST_ZONES.map((zone) => underHostZone(zone, manifest, lines, summary));

const ALL_DAY = (type: string, date: string) => ({
  events: [{ type, date, timing: { kind: 'all_day' }, collectionMode: 'curbside' }],
});

describe('the reviewed Pfaffendorfer Höhe entries, under every host zone', () => {
  it.each([
    ['calendar-2026', '20261217T230000Z', '20261218T000000Z', '2026-12-18'],
    ['calendar-2027', '20271209T230000Z', '20271210T000000Z', '2027-12-10'],
    ['calendar-2027', '20271230T230000Z', '20271231T000000Z', '2027-12-31'],
  ])('%s %s–%s is Gelber Sack on %s, independently of the host', (edition, start, end, date) => {
    const manifest = pfaffendorferHoehe(edition);

    expect(decisions(manifest, [`DTSTART:${start}`, `DTEND:${end}`])).toEqual(
      HOST_ZONES.map(() => ALL_DAY('yellow_bag', date)),
    );
  });
});

describe('what the reviewed exception never covers, under every host zone', () => {
  const manifest = pfaffendorferHoehe('calendar-2026');
  const refusedEverywhere = (reason: string) => HOST_ZONES.map(() => ({ refused: reason }));

  it.each([
    ['floating start and end', ['DTSTART:20261217T230000', 'DTEND:20261218T000000']],
    ['a floating end', ['DTSTART:20261217T230000Z', 'DTEND:20261218T000000']],
    ['a floating start', ['DTSTART:20261217T230000', 'DTEND:20261218T000000Z']],
    [
      'an explicit zone instead of UTC',
      ['DTSTART;TZID=Europe/Berlin:20261218T000000', 'DTEND;TZID=Europe/Berlin:20261218T010000'],
    ],
    [
      'an explicit VALUE=DATE-TIME without Z',
      ['DTSTART;VALUE=DATE-TIME:20261217T230000', 'DTEND;VALUE=DATE-TIME:20261218T000000'],
    ],
    ['a duration instead of an end', ['DTSTART:20261217T230000Z', 'DURATION:PT1H']],
    ['no end at all', ['DTSTART:20261217T230000Z']],
    ['an all-day end on a timed start', ['DTSTART:20261217T230000Z', 'DTEND;VALUE=DATE:20261218']],
  ])('refuses %s identically on every host', (_name, lines) => {
    expect(decisions(manifest, lines)).toEqual(refusedEverywhere('event-invalid'));
  });

  it.each([
    ['another night', ['DTSTART:20261210T230000Z', 'DTEND:20261211T000000Z']],
    ['a longer window', ['DTSTART:20261217T230000Z', 'DTEND:20261218T010000Z']],
    ['an earlier start', ['DTSTART:20261217T220000Z', 'DTEND:20261218T000000Z']],
  ])('refuses %s as the mapping mismatch it is, on every host', (_name, lines) => {
    expect(decisions(manifest, lines)).toEqual(refusedEverywhere('timing-mode-mismatch'));
  });

  it('refuses the reviewed instants under a different category', () => {
    expect(
      decisions(manifest, ['DTSTART:20261217T230000Z', 'DTEND:20261218T000000Z'], 'Altpapier'),
    ).toEqual(refusedEverywhere('timing-mode-mismatch'));
  });

  it('refuses the reviewed instants in the other edition', () => {
    expect(
      decisions(pfaffendorferHoehe('calendar-2027'), [
        'DTSTART:20261217T230000Z',
        'DTEND:20261218T000000Z',
      ]),
    ).toEqual(refusedEverywhere('timing-mode-mismatch'));
  });

  it('keeps a corrected all-day entry as the date it states, on every host', () => {
    expect(
      decisions(manifest, ['DTSTART;VALUE=DATE:20261218', 'DTEND;VALUE=DATE:20261219']),
    ).toEqual(HOST_ZONES.map(() => ALL_DAY('yellow_bag', '2026-12-18')));
  });
});

describe('the global timing rule, under every host zone', () => {
  const manifest = pfaffendorferHoehe('calendar-2026');
  const dropOff = (lines: readonly string[]) =>
    decisions(
      manifest,
      lines.map((line) => line),
      'Schadstoffe / Elektrokleinteile',
    );

  it('reads a UTC drop-off window as the same local date and instants on every host', () => {
    const results = dropOff(['DTSTART:20261031T080000Z', 'DTEND:20261031T100000Z']);

    for (const result of results) {
      expect(result).not.toHaveProperty('refused');
    }

    expect(new Set(results.map((result) => JSON.stringify(result))).size).toBe(1);
  });

  it.each([
    ['floating', ['DTSTART:20261031T090000', 'DTEND:20261031T110000']],
    [
      'zoned',
      ['DTSTART;TZID=Europe/Berlin:20261031T090000', 'DTEND;TZID=Europe/Berlin:20261031T110000'],
    ],
  ])(
    'refuses a %s drop-off window on every host rather than reading it in the host zone',
    (_name, lines) => {
      expect(dropOff(lines)).toEqual(HOST_ZONES.map(() => ({ refused: 'event-invalid' })));
    },
  );
});

describe('recurrence in any form, under every host zone', () => {
  const manifest = pfaffendorferHoehe('calendar-2026');

  it.each([
    ['RRULE', 'RRULE:FREQ=WEEKLY;COUNT=2'],
    ['RDATE', 'RDATE;VALUE=DATE:20261225'],
    ['EXDATE', 'EXDATE;VALUE=DATE:20261218'],
    ['RECURRENCE-ID', 'RECURRENCE-ID;VALUE=DATE:20261218'],
  ])('refuses an entry carrying %s', (_name, line) => {
    expect(
      decisions(manifest, ['DTSTART;VALUE=DATE:20261218', 'DTEND;VALUE=DATE:20261219', line]),
    ).toEqual(HOST_ZONES.map(() => ({ refused: 'recurrence-unsupported' })));
  });
});

/**
 * The exception also needs its place: the reviewed entries name the area itself, `Pfaffendorfer Höhe`, exactly.
 *
 * The instants and the summary alone are not that evidence. A copy with no `LOCATION`, a blank one, another area's
 * name, or the area name with a qualifier the reviewed entries never carried is not the reviewed entry, and is
 * refused like any other timed `Gelber Sack` — while the ordinary all-day rule keeps its own, wider tolerance.
 */
describe('the reviewed exception requires the reviewed place, under every host zone', () => {
  const PAIRS = [
    ['calendar-2026', '20261217T230000Z', '20261218T000000Z'],
    ['calendar-2027', '20271209T230000Z', '20271210T000000Z'],
    ['calendar-2027', '20271230T230000Z', '20271231T000000Z'],
  ] as const;

  const withLocation = (zone: string, editionId: string, lines: readonly string[]) => {
    process.env.TZ = zone;

    const manifest = pfaffendorferHoehe(editionId);

    try {
      return normalizeCalendar({
        manifest,
        mapping: koblenzSummaryMapping,
        calendar: parseCalendar(
          buildCalendar({
            zoneLines: [BERLIN_ZONE_LINE],
            events: [
              [
                'BEGIN:VEVENT',
                'UID:reviewed',
                'DTSTAMP:20251203T124843Z',
                ...lines,
                'SUMMARY:Gelber Sack',
                'END:VEVENT',
              ].join('\r\n'),
            ],
          }),
          manifest,
        ),
      }).map(({ type, date }) => `${date} ${type}`);
    } catch (error) {
      return (error as { reason?: string }).reason ?? String(error);
    }
  };

  // Not the reviewed entry, so the ordinary rule applies to it: a timed `Gelber Sack` is a timing mismatch.
  it.each([
    ['no LOCATION at all', []],
    ['a blank LOCATION', ['LOCATION:']],
    ['another area', ['LOCATION:Pfaffendorf']],
    ['the area with a qualifier', ['LOCATION:Pfaffendorfer Höhe (Neuendorf)']],
    ['the area with a slash pair', ['LOCATION:Pfaffendorfer Höhe / Neuendorf']],
    ['the area in other letter case', ['LOCATION:pfaffendorfer höhe']],
  ])('refuses %s on every reviewed pair', (_case, location) => {
    for (const [editionId, start, end] of PAIRS) {
      expect(
        HOST_ZONES.map((zone) =>
          withLocation(zone, editionId, [`DTSTART:${start}`, `DTEND:${end}`, ...location]),
        ),
      ).toEqual(HOST_ZONES.map(() => 'timing-mode-mismatch'));
    }
  });

  // A place stated twice is not one place: refused while reading the entry, before any exception is looked up.
  it('refuses two LOCATION lines on every reviewed pair', () => {
    for (const [editionId, start, end] of PAIRS) {
      expect(
        HOST_ZONES.map((zone) =>
          withLocation(zone, editionId, [
            `DTSTART:${start}`,
            `DTEND:${end}`,
            'LOCATION:Pfaffendorfer Höhe',
            'LOCATION:Pfaffendorfer Höhe',
          ]),
        ),
      ).toEqual(HOST_ZONES.map(() => 'event-invalid'));
    }
  });

  it('accepts each reviewed pair with its own place, on every host', () => {
    for (const [editionId, start, end] of PAIRS) {
      const date = `${end.slice(0, 4)}-${end.slice(4, 6)}-${end.slice(6, 8)}`;

      expect(
        HOST_ZONES.map((zone) =>
          withLocation(zone, editionId, [
            `DTSTART:${start}`,
            `DTEND:${end}`,
            'LOCATION:Pfaffendorfer Höhe',
          ]),
        ),
      ).toEqual(HOST_ZONES.map(() => [`${date} yellow_bag`]));
    }
  });

  it('leaves the ordinary all-day rule as it was: a corrected entry with a qualified label still reads', () => {
    expect(
      HOST_ZONES.map((zone) =>
        withLocation(zone, 'calendar-2026', [
          'DTSTART;VALUE=DATE:20261218',
          'DTEND;VALUE=DATE:20261219',
          'LOCATION:Pfaffendorfer Höhe (Ost)',
        ]),
      ),
    ).toEqual(HOST_ZONES.map(() => ['2026-12-18 yellow_bag']));
  });
});
