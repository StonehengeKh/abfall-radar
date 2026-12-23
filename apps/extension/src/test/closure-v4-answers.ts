import { AREA, body, paper, yellow } from './worker-world';

/**
 * The answers of the independent closure review of revision 4 (`AbfallRadar-AR-010-phase3-closure-v4-evidence-…/
 * fixtures`, and the revision 2 review's `valid0`, `valid7` and `valid21`), rebuilt with the worker-world builder.
 *
 * Each keeps what the extension can observe of the original: the requested range, its periods, both calendars with
 * their retrievals (the response's own `retrievedAt` is the older of the two, as the API reports it) and every
 * collection by date and type. Event identifiers are the builder's, one per date and type, exactly as the originals
 * name one occurrence each; the originals' content hashes carry nothing the extension reads.
 */

type Collection = ReturnType<typeof paper>;

const calendars = (calendar2026: string, calendar2027 = calendar2026) => [
  { id: 'calendar-2026', retrievedAt: calendar2026 },
  { id: 'calendar-2027', retrievedAt: calendar2027 },
];

const within = (from: string, to: string) => (event: Collection) =>
  event.date >= from && event.date <= to;

/**
 * The reviewer's move series (`moves.mts`): one source revision every seven hours from 19 December 00:00 UTC. The
 * subject moves A → B → C at revisions 0–2, is cancelled at revision 3 and confirmed again at C at revision 4. Every
 * revision also states two independent collections that never change.
 */
const REVISIONS = [
  '2026-12-19T00:00:00.000Z',
  '2026-12-19T07:00:00.000Z',
  '2026-12-19T14:00:00.000Z',
  '2026-12-19T21:00:00.000Z',
  '2026-12-20T04:00:00.000Z',
] as const;

export type Revision = 0 | 1 | 2 | 3 | 4;

const series =
  (dates: readonly [string, string, string], independent: readonly Collection[]) =>
  (revision: Revision, from: string, to: string, area = AREA) => {
    const subject = revision === 3 ? [] : [paper(dates[Math.min(revision, 2)] ?? dates[2], area)];
    const events = [...subject, ...independent.map((event) => ({ ...event, serviceAreaId: area }))]
      .filter(within(from, to))
      .toSorted((left, right) => (left.date < right.date ? -1 : left.date > right.date ? 1 : 0));

    return body(area, from, to, { events, editions: calendars(REVISIONS[revision]) });
  };

/** Paper on 21 → 22 → 23 December; yellow on 29 December and paper on 7 January throughout. */
const ordinarySeries = series(
  ['2026-12-21', '2026-12-22', '2026-12-23'],
  [yellow('2026-12-29'), paper('2027-01-07')],
);

/** Paper on 31 December → 1 → 2 January, across the two editions; the same independent collections. */
const annualSeries = series(
  ['2026-12-31', '2027-01-01', '2027-01-02'],
  [yellow('2026-12-29'), paper('2027-01-07')],
);

const MOVED_ORDINARY = ['2026-12-21', '2026-12-22', '2026-12-23'] as const;
const MOVED_ANNUAL = ['2026-12-31', '2027-01-01', '2027-01-02'] as const;

/** `all`: 20 December–10 January. `one`: the subject's date at that revision. `other`: 29 December alone. */
export const ordinary = {
  all: (revision: Revision, area = AREA) =>
    ordinarySeries(revision, '2026-12-20', '2027-01-10', area),
  one: (revision: Revision) => {
    const date = MOVED_ORDINARY[Math.min(revision, 2)] ?? MOVED_ORDINARY[2];

    return ordinarySeries(revision, date, date);
  },
  other: (revision: Revision) => ordinarySeries(revision, '2026-12-29', '2026-12-29'),
  range: (revision: Revision, from: string, to: string) => ordinarySeries(revision, from, to),
};

export const annual = {
  all: (revision: Revision) => annualSeries(revision, '2026-12-20', '2027-01-10'),
  one: (revision: Revision) => {
    const date = MOVED_ANNUAL[Math.min(revision, 2)] ?? MOVED_ANNUAL[2];

    return annualSeries(revision, date, date);
  },
};

/** The revision 2 review's answers for 20 December–31 January. */
const VALID_RANGE = { from: '2026-12-20', to: '2027-01-31' } as const;

const valid = (events: readonly Collection[], calendar2026: string, calendar2027 = calendar2026) =>
  body(AREA, VALID_RANGE.from, VALID_RANGE.to, {
    events,
    editions: calendars(calendar2026, calendar2027),
  });

/** `valid0`: paper on 21 December, read at 10:00 on 19 December. */
export const valid0 = (calendar2026 = '2026-12-19T10:00:00.000Z', calendar2027 = calendar2026) =>
  valid(
    [paper('2026-12-21'), yellow('2026-12-29'), paper('2027-01-07')],
    calendar2026,
    calendar2027,
  );

/** `valid7`: the same calendars read at 17:00, without the paper on 21 December. */
export const valid7 = (calendar2026 = '2026-12-19T17:00:00.000Z', calendar2027 = calendar2026) =>
  valid([yellow('2026-12-29'), paper('2027-01-07')], calendar2026, calendar2027);

/** `valid21`: read again at 07:00 on 20 December, the paper on 21 December stated once more. */
export const valid21 = () => valid0('2026-12-20T07:00:00.000Z');

const dateOf = (event: unknown): string | undefined =>
  typeof event === 'object' && event !== null && 'date' in event && typeof event.date === 'string'
    ? event.date
    : undefined;

/** A body cut to a narrower range, as the reviewer's `cut` did: the periods and events of that range only. */
export const cut = (answer: ReturnType<typeof body>, from: string, to = from) =>
  body(answer.meta.serviceArea.id, from, to, {
    events: answer.data.filter((event) => {
      const date = dateOf(event);

      return date !== undefined && date >= from && date <= to;
    }),
    editions: answer.meta.editions,
  });

/** The crossed retrievals of finding 3: each calendar's hour on 19 December. */
export const hour = (value: number) => `2026-12-19T${String(value).padStart(2, '0')}:00:00.000Z`;
