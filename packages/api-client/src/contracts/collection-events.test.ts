import { describe, expect, it } from 'vitest';
import {
  COLLECTION_EVENTS_BODY,
  CURBSIDE_EVENT,
  coverageOf,
  MOBILE_DROP_OFF_EVENT,
  mutableCopy,
} from '../test/response-fixtures';
import { CollectionEventListResponseSchema, CollectionEventSchema } from './collection-events';

describe('CollectionEventSchema', () => {
  it('parses a curbside event', () => {
    expect(CollectionEventSchema.parse(CURBSIDE_EVENT)).toEqual(CURBSIDE_EVENT);
  });

  it('parses a mobile drop-off event with its window, zone, and place', () => {
    expect(CollectionEventSchema.parse(MOBILE_DROP_OFF_EVENT)).toEqual(MOBILE_DROP_OFF_EVENT);
  });

  it('rejects an unknown collection mode', () => {
    // Intended: ADR 0003 chose a closed variant set so that adding one is a contract change for every
    // client. A loud failure is the cost of making an incomplete event unrepresentable.
    const event = { ...mutableCopy(CURBSIDE_EVENT), collectionMode: 'smart_bin' };

    expect(CollectionEventSchema.safeParse(event).success).toBe(false);
  });

  it('rejects a mobile drop-off missing its location', () => {
    const event = mutableCopy(MOBILE_DROP_OFF_EVENT);

    delete event.location;

    expect(CollectionEventSchema.safeParse(event).success).toBe(false);
  });

  /**
   * A place name has **one** canonical spelling, and a non-canonical one is refused rather than tidied.
   *
   * Trimming here would make this validator hand on a value it had silently altered, while the domain — which
   * refuses the untrimmed form outright — mapped something the transport had changed behind its back. The same
   * place would then be able to arrive under two spellings depending on which layer saw it first.
   */
  describe('a mobile-drop-off location name that is not canonical', () => {
    const withName = (name: string): unknown => ({
      ...mutableCopy(MOBILE_DROP_OFF_EVENT),
      location: { name },
    });

    it.each([
      ['leading whitespace', ' Rizzastraße Ecke Südallee'],
      ['trailing whitespace', 'Rizzastraße Ecke Südallee '],
      ['whitespace at both ends', ' Rizzastraße Ecke Südallee '],
      ['a leading tab', '\tRizzastraße'],
      ['a trailing newline', 'Rizzastraße\n'],
      ['nothing but whitespace', '   '],
      ['nothing at all', ''],
    ])('is rejected for %s', (_reason, name) => {
      expect(CollectionEventSchema.safeParse(withName(name)).success).toBe(false);
    });

    it('is rejected rather than trimmed and accepted', () => {
      // Stated as its own case: a validator that normalized would *succeed* here, with a different value.
      const parsed = CollectionEventSchema.safeParse(withName(' Rizzastraße '));

      expect(parsed.success).toBe(false);
    });
  });

  describe('a canonical mobile-drop-off location name', () => {
    const withName = (name: string): unknown => ({
      ...mutableCopy(MOBILE_DROP_OFF_EVENT),
      location: { name },
    });

    it.each([
      ['internal spaces', 'Rizzastraße Ecke Südallee'],
      ['German characters', 'Löhrstraße/Görgenstraße'],
      ['an umlaut and an eszett', 'Am Wöllershof 3, Koblenz-Süß'],
      ['internal punctuation and digits', 'Parkplatz P+R, Tor 2'],
      ['a single character', 'A'],
    ])('passes unchanged with %s', (_reason, name) => {
      const parsed = CollectionEventSchema.safeParse(withName(name));

      expect(parsed.success).toBe(true);
      // Unchanged, not normalized: the value that came in is the value that comes out.
      expect(
        parsed.success && parsed.data.collectionMode === 'mobile_drop_off' && parsed.data.location,
      ).toEqual({ name });
    });
  });

  it('rejects a mobile drop-off whose timing carries no zone', () => {
    expect(
      CollectionEventSchema.safeParse({
        ...mutableCopy(MOBILE_DROP_OFF_EVENT),
        timing: {
          kind: 'time_window',
          startsAt: '2026-03-21T10:00:00Z',
          endsAt: '2026-03-21T12:00:00Z',
        },
      }).success,
    ).toBe(false);
  });

  it('rejects a curbside event carrying a time window', () => {
    expect(
      CollectionEventSchema.safeParse({
        ...mutableCopy(CURBSIDE_EVENT),
        timing: {
          kind: 'time_window',
          startsAt: '2026-03-21T10:00:00Z',
          endsAt: '2026-03-21T12:00:00Z',
          timeZone: 'Europe/Berlin',
        },
      }).success,
    ).toBe(false);
  });

  it('strips an unknown member rather than forwarding it', () => {
    const parsed = CollectionEventSchema.parse({
      ...mutableCopy(CURBSIDE_EVENT),
      addedLater: 'ignored',
    });

    expect(Object.keys(parsed)).not.toContain('addedLater');
  });

  it.each([
    ['an unrecognized waste type', { wasteType: 'nuclear' }],
    ['a date that is not a calendar date', { date: '14.08.2026' }],
    ['an empty title', { title: '' }],
    ['an unrecognized source', { source: 'guessed' }],
  ])('rejects %s', (_reason, override) => {
    expect(
      CollectionEventSchema.safeParse({ ...mutableCopy(CURBSIDE_EVENT), ...override }).success,
    ).toBe(false);
  });
});

describe('CollectionEventListResponseSchema', () => {
  it('parses a response carrying both event variants', () => {
    const parsed = CollectionEventListResponseSchema.parse(COLLECTION_EVENTS_BODY);

    expect(parsed.data.map((event) => event.collectionMode)).toEqual([
      'curbside',
      'mobile_drop_off',
    ]);
  });

  it('parses an empty result inside a covered range, which is a different statement from no coverage', () => {
    const parsed = CollectionEventListResponseSchema.parse({
      ...mutableCopy(COLLECTION_EVENTS_BODY),
      data: [],
    });

    expect(parsed.data).toEqual([]);
    expect(parsed.meta.coverage.wasteTypes).toContain('paper');
  });

  it('keeps the provenance a surface needs to label what it shows', () => {
    const { meta } = CollectionEventListResponseSchema.parse(COLLECTION_EVENTS_BODY);

    expect(meta.source.name).toBe('Kommunaler Servicebetrieb');
    expect(meta.source.landingPageUrl).toContain('servicebetrieb.koblenz.de');
    expect(meta.source.timeZone).toBe('Europe/Berlin');
    expect(meta.retrievedAt).toBe('2026-07-29T08:14:02.000Z');
    expect(meta.freshness).toBe('fresh');
    expect(meta.validFrom).toBe('2026-01-01');
    expect(meta.validTo).toBe('2026-12-31');
  });

  it('parses a stale response without relabelling it', () => {
    const meta = { ...mutableCopy(COLLECTION_EVENTS_BODY.meta), freshness: 'stale' };
    const parsed = CollectionEventListResponseSchema.parse({
      ...mutableCopy(COLLECTION_EVENTS_BODY),
      meta,
    });

    expect(parsed.meta.freshness).toBe('stale');
  });

  it('accepts an unknown property and strips it at every level', () => {
    const parsed = CollectionEventListResponseSchema.parse({
      ...mutableCopy(COLLECTION_EVENTS_BODY),
      links: { next: '/page/2' },
    });

    expect(Object.keys(parsed).toSorted()).toEqual(['data', 'meta']);
  });

  it.each([
    ['a missing meta', { data: [] }],
    ['a missing data array', { meta: COLLECTION_EVENTS_BODY.meta }],
    [
      'an unrecognized freshness state',
      { data: [], meta: { ...mutableCopy(COLLECTION_EVENTS_BODY.meta), freshness: 'guessed' } },
    ],
    [
      'a retrieval time that is not a timestamp',
      { data: [], meta: { ...mutableCopy(COLLECTION_EVENTS_BODY.meta), retrievedAt: 'yesterday' } },
    ],
    [
      'a source landing page that is not a URL',
      {
        data: [],
        meta: {
          ...mutableCopy(COLLECTION_EVENTS_BODY.meta),
          source: { ...mutableCopy(COLLECTION_EVENTS_BODY.meta.source), landingPageUrl: 'nope' },
        },
      },
    ],
  ])('rejects %s', (_reason, body) => {
    expect(CollectionEventListResponseSchema.safeParse(body).success).toBe(false);
  });
});

describe('the per-day basis', () => {
  const withBasis = (basis: unknown) => ({
    ...mutableCopy(COLLECTION_EVENTS_BODY),
    meta: { ...mutableCopy(COLLECTION_EVENTS_BODY.meta), basis },
  });
  const { range } = COLLECTION_EVENTS_BODY.meta;
  const ids = COLLECTION_EVENTS_BODY.meta.editions.map((edition) => edition.id);

  it('accepts a response from a server that does not send it', () => {
    const parsed = CollectionEventListResponseSchema.parse(COLLECTION_EVENTS_BODY);

    expect('basis' in COLLECTION_EVENTS_BODY.meta).toBe(false);
    expect(parsed.meta.basis).toBeUndefined();
  });

  it('keeps a basis that partitions the range and names only calendars of the response', () => {
    const basis = [{ from: range.from, to: range.to, editions: ids }];

    expect(CollectionEventListResponseSchema.parse(withBasis(basis)).meta.basis).toEqual(basis);
  });

  it.each([
    ['a gap', [{ from: range.from, to: range.from, editions: ids }]],
    ['an unknown calendar', [{ from: range.from, to: range.to, editions: ['calendar-1999'] }]],
    ['a calendar named twice', [{ from: range.from, to: range.to, editions: [...ids, ...ids] }]],
    ['no calendar behind a day that was read', [{ from: range.from, to: range.to, editions: [] }]],
    ['an empty list', []],
  ])('rejects %s', (_reason, basis) => {
    expect(CollectionEventListResponseSchema.safeParse(withBasis(basis)).success).toBe(false);
  });
});

/**
 * Coverage and events are two halves of one claim, and they have to agree.
 *
 * `coverage.wasteTypes` is the source's own declaration of what it publishes. An event whose type is missing from it
 * makes the response contradict itself — it contains a collection the source says it does not publish — and every
 * reader then has to pick a half to believe. The dashboard would render the event while reporting that type as
 * uncovered; the reminder would notify about a collection it also reports as unavailable.
 */
describe('the agreement between coverage and events', () => {
  const bodyWith = ({
    events,
    wasteTypes,
  }: {
    events: unknown[];
    wasteTypes: string[];
  }): Record<string, unknown> => {
    const body = mutableCopy(COLLECTION_EVENTS_BODY);

    body.data = events;
    body.meta = {
      ...mutableCopy(COLLECTION_EVENTS_BODY.meta),
      coverage: coverageOf(wasteTypes),
    };

    return body;
  };

  it('rejects a response whose only event carries an undeclared type', () => {
    const parsed = CollectionEventListResponseSchema.safeParse(
      bodyWith({ events: [CURBSIDE_EVENT], wasteTypes: ['hazardous'] }),
    );

    expect(parsed.success).toBe(false);
  });

  it('reports the issue at the offending event’s own waste type', () => {
    // So a log or a build names the event that is wrong rather than the response that contains it.
    const parsed = CollectionEventListResponseSchema.safeParse(
      bodyWith({ events: [CURBSIDE_EVENT], wasteTypes: ['hazardous'] }),
    );

    expect(parsed.success).toBe(false);
    expect(parsed.success === false && parsed.error.issues[0]?.path).toEqual([
      'data',
      0,
      'wasteType',
    ]);
  });

  it('rejects the whole response when only a later event is undeclared', () => {
    /**
     * Coverage is a claim about the entire answer, so a contradicting response cannot be partially trusted:
     * dropping the event would silently change what the source said.
     */
    const parsed = CollectionEventListResponseSchema.safeParse(
      bodyWith({
        events: [CURBSIDE_EVENT, MOBILE_DROP_OFF_EVENT],
        wasteTypes: ['paper'],
      }),
    );

    expect(parsed.success).toBe(false);
    expect(parsed.success === false && parsed.error.issues[0]?.path).toEqual([
      'data',
      1,
      'wasteType',
    ]);
  });

  it('accepts an empty event array against a declared coverage', () => {
    // The ordinary quiet period: nothing scheduled inside a covered range is not a contradiction.
    expect(
      CollectionEventListResponseSchema.safeParse(
        bodyWith({ events: [], wasteTypes: ['paper', 'hazardous'] }),
      ).success,
    ).toBe(true);
  });

  it('accepts declared types that have no events at all', () => {
    expect(
      CollectionEventListResponseSchema.safeParse(
        bodyWith({ events: [CURBSIDE_EVENT], wasteTypes: ['paper', 'bio', 'residual'] }),
      ).success,
    ).toBe(true);
  });

  it('accepts both event variants when every type is declared', () => {
    expect(
      CollectionEventListResponseSchema.safeParse(
        bodyWith({
          events: [CURBSIDE_EVENT, MOBILE_DROP_OFF_EVENT],
          wasteTypes: ['paper', 'hazardous'],
        }),
      ).success,
    ).toBe(true);
  });

  it('accepts the genuine fixture unchanged, so the rule is not refusing everything', () => {
    expect(CollectionEventListResponseSchema.safeParse(COLLECTION_EVENTS_BODY).success).toBe(true);
  });

  it('never infers coverage from the events it was given', () => {
    // The rule runs one way only. An empty declaration with events present is a contradiction, not a reason to
    // conclude the source publishes what it just sent.
    expect(
      CollectionEventListResponseSchema.safeParse(
        bodyWith({ events: [CURBSIDE_EVENT], wasteTypes: [] }),
      ).success,
    ).toBe(false);
  });

  it('still strips an unknown additive member rather than refusing it', () => {
    // The established behaviour for additive contract changes is unaffected by the cross-field check.
    const body = bodyWith({ events: [CURBSIDE_EVENT], wasteTypes: ['paper'] });
    const parsed = CollectionEventListResponseSchema.safeParse({ ...body, somethingNew: true });

    expect(parsed.success).toBe(true);
    expect(parsed.success && 'somethingNew' in parsed.data).toBe(false);
  });
});

/**
 * How each declared type is collected, and the events that contradict it.
 *
 * A reminder turns `collectionMode` into an instruction. The closure review of Phase 3 revision 1 showed a
 * response with `wasteType: 'hazardous'` and `collectionMode: 'curbside'` passing this boundary and ending as
 * "put it out tonight" for a category the source accepts only at a staffed drop-off. The source now declares the
 * modes of every type it publishes, and an event outside its declaration refuses the response.
 */
describe('the agreement between declared collection modes and events', () => {
  const curbside = (wasteType: string) => ({
    ...CURBSIDE_EVENT,
    id: `koblenz-servicebetrieb-koblenz-stadtmitte-${wasteType}-2026-08-14-9f2c1d7ab3e45608`,
    wasteType,
  });
  const bodyWith = (events: unknown[], coverage: unknown): Record<string, unknown> => {
    const body = mutableCopy(COLLECTION_EVENTS_BODY);

    body.data = events;
    body.meta = { ...mutableCopy(COLLECTION_EVENTS_BODY.meta), coverage };

    return body;
  };
  const DECLARED = coverageOf(['paper', 'hazardous', 'small_electronics']);

  it.each(['hazardous', 'small_electronics'])(
    'refuses %s published as a curbside collection, at that event’s own mode',
    (wasteType) => {
      const parsed = CollectionEventListResponseSchema.safeParse(
        bodyWith([curbside(wasteType)], DECLARED),
      );

      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues.map((issue) => issue.path.join('.'))).toEqual([
        'data.0.collectionMode',
      ]);
    },
  );

  it('refuses a drop-off for a type declared as curbside only', () => {
    expect(
      CollectionEventListResponseSchema.safeParse(
        bodyWith([{ ...MOBILE_DROP_OFF_EVENT, wasteType: 'paper' }], DECLARED),
      ).success,
    ).toBe(false);
  });

  it('accepts a type declared with both modes in either mode', () => {
    const both = {
      wasteTypes: ['hazardous'],
      collectionModes: [{ wasteType: 'hazardous', modes: ['curbside', 'mobile_drop_off'] }],
    };

    expect(
      CollectionEventListResponseSchema.safeParse(
        bodyWith([curbside('hazardous'), MOBILE_DROP_OFF_EVENT], both),
      ).success,
    ).toBe(true);
  });

  it.each([
    ['no declaration at all, as an older server sends', { wasteTypes: ['paper'] }],
    ['a declared type with no modes', { ...coverageOf(['paper']), collectionModes: [] }],
    [
      'a mode list with no mode',
      { wasteTypes: ['paper'], collectionModes: [{ wasteType: 'paper', modes: [] }] },
    ],
    [
      'a mode listed twice',
      {
        wasteTypes: ['paper'],
        collectionModes: [{ wasteType: 'paper', modes: ['curbside', 'curbside'] }],
      },
    ],
    [
      'one type declared twice',
      {
        wasteTypes: ['paper'],
        collectionModes: [
          { wasteType: 'paper', modes: ['curbside'] },
          { wasteType: 'paper', modes: ['mobile_drop_off'] },
        ],
      },
    ],
    [
      'modes for a type not declared',
      {
        wasteTypes: ['paper'],
        collectionModes: [
          { wasteType: 'paper', modes: ['curbside'] },
          { wasteType: 'hazardous', modes: ['mobile_drop_off'] },
        ],
      },
    ],
    [
      'declarations out of order',
      {
        wasteTypes: ['paper', 'hazardous'],
        collectionModes: [
          { wasteType: 'hazardous', modes: ['mobile_drop_off'] },
          { wasteType: 'paper', modes: ['curbside'] },
        ],
      },
    ],
    [
      'an unknown mode',
      { wasteTypes: ['paper'], collectionModes: [{ wasteType: 'paper', modes: ['kerbside'] }] },
    ],
  ])('refuses %s, even with no events', (_case, coverage) => {
    expect(CollectionEventListResponseSchema.safeParse(bodyWith([], coverage)).success).toBe(false);
  });
});

describe('area snapshot', () => {
  const { editions } = COLLECTION_EVENTS_BODY.meta;
  const parse = (snapshot: unknown) =>
    CollectionEventListResponseSchema.safeParse({
      ...COLLECTION_EVENTS_BODY,
      meta: { ...COLLECTION_EVENTS_BODY.meta, snapshot },
    });
  it('admits additional accepted calendars without assigning those calendars to this range', () => {
    const snapshot = [...editions, { id: 'earlier', retrievedAt: '2026-01-01T10:00:00Z' }];
    expect(parse(snapshot).data?.meta.snapshot).toEqual(snapshot);
  });
  it('rejects repeated, absent or inconsistent contributors', () => {
    for (const vector of [
      [],
      [...editions, ...editions],
      editions.slice(1),
      editions.map((e) => ({ ...e, retrievedAt: '2025-01-01T00:00:00Z' })),
    ])
      expect(parse(vector).success).toBe(false);
  });
});

describe('optional revision evidence', () => {
  const { data, meta } = COLLECTION_EVENTS_BODY;
  const basis = [{ ...meta.range, editions: meta.editions.map((e) => e.id) }];
  const statement = {
    key: '0123456789abcdef',
    sequence: 1,
    modified: null,
    cancelled: false,
    ids: data.map((e) => e.id),
  };
  const accepts = (extra: Record<string, unknown>) =>
    CollectionEventListResponseSchema.safeParse({
      data,
      meta: { ...meta, basis, snapshot: meta.editions, revisions: [statement], ...extra },
    }).success;
  it('accepts a source revision without a modification time', () => expect(accepts({})).toBe(true));
  it.each([
    { sequence: -1 },
    { sequence: 1.5 },
    { modified: 'today' },
    { key: 'uid' },
    { ids: [] },
    { ids: [data[0].id, data[0].id] },
    { cancelled: true },
  ])('rejects invalid or incomplete statements %j', (delta) => {
    expect(accepts({ revisions: [{ ...statement, ...delta }] })).toBe(false);
  });
  it('never accepts a spillover for a fully served day', () => {
    expect(accepts({ spillovers: [data[0]] })).toBe(false);
  });
});

it('rejects confirmations contradicted by their own source metadata', () => {
  const { data, meta } = COLLECTION_EVENTS_BODY;
  const positive = {
    key: '0123456789abcdef',
    sequence: 1,
    modified: null,
    cancelled: false,
    ids: data.map((e) => e.id),
  };
  const accepts = (revisions: unknown[]) =>
    CollectionEventListResponseSchema.safeParse({ data, meta: { ...meta, revisions } }).success;
  expect(accepts([{ ...positive, extension: 'additive' }])).toBe(true);
  expect(accepts([positive, { ...positive, cancelled: true }])).toBe(false);
  expect(accepts([positive, { ...positive, ids: ['a different date'] }])).toBe(false);
});
