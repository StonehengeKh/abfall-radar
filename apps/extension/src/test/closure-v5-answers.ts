import { AREA, body, paper, yellow } from './worker-world';

/**
 * The inputs of the independent closure review of revision 5 (`AbfallRadar-AR-010-phase3-closure-review-v5`,
 * "Reproduction kit"), rebuilt with the worker-world builder.
 *
 * `plus(a, b)` is the review's X with calendar-2026 read `a` hours and calendar-2027 read `b` hours after midnight on
 * 19 December 2026 UTC (milliseconds allowed); `minus(a, b)` is the same without the paper on 21 December. The
 * response's own `retrievedAt` is the older of the two, as the API reports it. X = plus(10, 10), N = minus(17, 17).
 */

const MIDNIGHT = Date.UTC(2026, 11, 19);

/** The instant `hours` after midnight on 19 December 2026 UTC. */
export const at = (hours: number) =>
  new Date(MIDNIGHT + Math.round(hours * 3_600_000)).toISOString();

const WINDOW = { from: '2026-12-20', to: '2027-01-31' } as const;

const window = (
  events: readonly ReturnType<typeof paper>[],
  calendar2026: number,
  calendar2027: number,
) =>
  body(AREA, WINDOW.from, WINDOW.to, {
    events,
    editions: [
      { id: 'calendar-2026', retrievedAt: at(calendar2026) },
      { id: 'calendar-2027', retrievedAt: at(calendar2027) },
    ],
  });

export const plus = (calendar2026: number, calendar2027: number) =>
  window(
    [paper('2026-12-21'), yellow('2026-12-29'), paper('2027-01-07')],
    calendar2026,
    calendar2027,
  );

export const minus = (calendar2026: number, calendar2027: number) =>
  window([yellow('2026-12-29'), paper('2027-01-07')], calendar2026, calendar2027);

/**
 * Finding 4: the review's February correction, as the repository API answered it in one process (the review's
 * script, run against this tree's `buildTestApp`): on 31 January 2027 the ordinary request through 1 May states paper
 * on 3 February with both calendars read; on 1 February the ordinary request through 2 May states it moved to
 * 2 February with only calendar-2027 read; `wider` asks 31 January–2 May at the second tick.
 *
 * `februaryWithoutBasis` holds the bodies of an API that does not name each day's basis (revision 5 and earlier);
 * `february`, the same sequence answered by the current API, which names it (`meta.basis`).
 */
export const februaryWithoutBasis = {
  first: {
    data: [
      {
        id: 'koblenz-servicebetrieb-koblenz-neuendorf-paper-2027-02-03-92b614f16064b9d0',
        serviceAreaId: 'koblenz-neuendorf',
        wasteType: 'paper',
        date: '2027-02-03',
        title: 'Altpapier',
        source: 'municipal_ics',
        collectionMode: 'curbside',
        timing: { kind: 'all_day' },
      },
    ],
    meta: {
      provider: {
        id: 'koblenz-servicebetrieb',
        name: 'Kommunaler Servicebetrieb',
        sourceKind: 'official_ics',
      },
      serviceArea: { id: 'koblenz-neuendorf', locality: 'Koblenz', name: 'Neuendorf' },
      source: {
        name: 'Kommunaler Servicebetrieb',
        landingPageUrl:
          'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine-digital/',
        attribution: 'Kommunaler Servicebetrieb, Koblenz',
        timeZone: 'Europe/Berlin',
      },
      retrievedAt: '2027-01-31T17:00:00.000Z',
      validFrom: '2026-01-01',
      validTo: '2027-12-31',
      freshness: 'fresh',
      coverage: {
        wasteTypes: [
          'paper',
          'yellow_bag',
          'green_waste',
          'christmas_tree',
          'hazardous',
          'small_electronics',
        ],
        collectionModes: [
          { wasteType: 'paper', modes: ['curbside'] },
          { wasteType: 'yellow_bag', modes: ['curbside'] },
          { wasteType: 'green_waste', modes: ['curbside'] },
          { wasteType: 'christmas_tree', modes: ['curbside'] },
          { wasteType: 'hazardous', modes: ['mobile_drop_off'] },
          { wasteType: 'small_electronics', modes: ['mobile_drop_off'] },
        ],
      },
      range: { from: '2027-01-31', to: '2027-05-01' },
      periods: [{ from: '2027-01-31', to: '2027-05-01', state: 'fresh' }],
      editions: [
        { id: 'calendar-2026', retrievedAt: '2027-01-31T17:00:00.000Z' },
        { id: 'calendar-2027', retrievedAt: '2027-01-31T17:00:00.000Z' },
      ],
    },
  },
  second: {
    data: [
      {
        id: 'koblenz-servicebetrieb-koblenz-neuendorf-paper-2027-02-02-70e357110613d002',
        serviceAreaId: 'koblenz-neuendorf',
        wasteType: 'paper',
        date: '2027-02-02',
        title: 'Altpapier',
        source: 'municipal_ics',
        collectionMode: 'curbside',
        timing: { kind: 'all_day' },
      },
    ],
    meta: {
      provider: {
        id: 'koblenz-servicebetrieb',
        name: 'Kommunaler Servicebetrieb',
        sourceKind: 'official_ics',
      },
      serviceArea: { id: 'koblenz-neuendorf', locality: 'Koblenz', name: 'Neuendorf' },
      source: {
        name: 'Kommunaler Servicebetrieb',
        landingPageUrl:
          'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine-digital/',
        attribution: 'Kommunaler Servicebetrieb, Koblenz',
        timeZone: 'Europe/Berlin',
      },
      retrievedAt: '2027-02-01T17:00:00.000Z',
      validFrom: '2026-01-01',
      validTo: '2027-12-31',
      freshness: 'fresh',
      coverage: {
        wasteTypes: [
          'paper',
          'yellow_bag',
          'green_waste',
          'christmas_tree',
          'hazardous',
          'small_electronics',
        ],
        collectionModes: [
          { wasteType: 'paper', modes: ['curbside'] },
          { wasteType: 'yellow_bag', modes: ['curbside'] },
          { wasteType: 'green_waste', modes: ['curbside'] },
          { wasteType: 'christmas_tree', modes: ['curbside'] },
          { wasteType: 'hazardous', modes: ['mobile_drop_off'] },
          { wasteType: 'small_electronics', modes: ['mobile_drop_off'] },
        ],
      },
      range: { from: '2027-02-01', to: '2027-05-02' },
      periods: [{ from: '2027-02-01', to: '2027-05-02', state: 'fresh' }],
      editions: [{ id: 'calendar-2027', retrievedAt: '2027-02-01T17:00:00.000Z' }],
    },
  },
  wider: {
    data: [
      {
        id: 'koblenz-servicebetrieb-koblenz-neuendorf-paper-2027-02-02-70e357110613d002',
        serviceAreaId: 'koblenz-neuendorf',
        wasteType: 'paper',
        date: '2027-02-02',
        title: 'Altpapier',
        source: 'municipal_ics',
        collectionMode: 'curbside',
        timing: { kind: 'all_day' },
      },
    ],
    meta: {
      provider: {
        id: 'koblenz-servicebetrieb',
        name: 'Kommunaler Servicebetrieb',
        sourceKind: 'official_ics',
      },
      serviceArea: { id: 'koblenz-neuendorf', locality: 'Koblenz', name: 'Neuendorf' },
      source: {
        name: 'Kommunaler Servicebetrieb',
        landingPageUrl:
          'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine-digital/',
        attribution: 'Kommunaler Servicebetrieb, Koblenz',
        timeZone: 'Europe/Berlin',
      },
      retrievedAt: '2027-02-01T17:00:00.000Z',
      validFrom: '2026-01-01',
      validTo: '2027-12-31',
      freshness: 'fresh',
      coverage: {
        wasteTypes: [
          'paper',
          'yellow_bag',
          'green_waste',
          'christmas_tree',
          'hazardous',
          'small_electronics',
        ],
        collectionModes: [
          { wasteType: 'paper', modes: ['curbside'] },
          { wasteType: 'yellow_bag', modes: ['curbside'] },
          { wasteType: 'green_waste', modes: ['curbside'] },
          { wasteType: 'christmas_tree', modes: ['curbside'] },
          { wasteType: 'hazardous', modes: ['mobile_drop_off'] },
          { wasteType: 'small_electronics', modes: ['mobile_drop_off'] },
        ],
      },
      range: { from: '2027-01-31', to: '2027-05-02' },
      periods: [{ from: '2027-01-31', to: '2027-05-02', state: 'fresh' }],
      editions: [
        { id: 'calendar-2026', retrievedAt: '2027-02-01T17:00:00.000Z' },
        { id: 'calendar-2027', retrievedAt: '2027-02-01T17:00:00.000Z' },
      ],
    },
  },
} as const;

/** The same correction answered by the revision 6 API: every body names each day's basis. */
export const february = {
  first: {
    data: [
      {
        id: 'koblenz-servicebetrieb-koblenz-neuendorf-paper-2027-02-03-92b614f16064b9d0',
        serviceAreaId: 'koblenz-neuendorf',
        wasteType: 'paper',
        date: '2027-02-03',
        title: 'Altpapier',
        source: 'municipal_ics',
        collectionMode: 'curbside',
        timing: { kind: 'all_day' },
      },
    ],
    meta: {
      provider: {
        id: 'koblenz-servicebetrieb',
        name: 'Kommunaler Servicebetrieb',
        sourceKind: 'official_ics',
      },
      serviceArea: { id: 'koblenz-neuendorf', locality: 'Koblenz', name: 'Neuendorf' },
      source: {
        name: 'Kommunaler Servicebetrieb',
        landingPageUrl:
          'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine-digital/',
        attribution: 'Kommunaler Servicebetrieb, Koblenz',
        timeZone: 'Europe/Berlin',
      },
      retrievedAt: '2027-01-31T17:00:00.000Z',
      validFrom: '2026-01-01',
      validTo: '2027-12-31',
      freshness: 'fresh',
      coverage: {
        wasteTypes: [
          'paper',
          'yellow_bag',
          'green_waste',
          'christmas_tree',
          'hazardous',
          'small_electronics',
        ],
        collectionModes: [
          { wasteType: 'paper', modes: ['curbside'] },
          { wasteType: 'yellow_bag', modes: ['curbside'] },
          { wasteType: 'green_waste', modes: ['curbside'] },
          { wasteType: 'christmas_tree', modes: ['curbside'] },
          { wasteType: 'hazardous', modes: ['mobile_drop_off'] },
          { wasteType: 'small_electronics', modes: ['mobile_drop_off'] },
        ],
      },
      range: { from: '2027-01-31', to: '2027-05-01' },
      periods: [{ from: '2027-01-31', to: '2027-05-01', state: 'fresh' }],
      editions: [
        { id: 'calendar-2026', retrievedAt: '2027-01-31T17:00:00.000Z' },
        { id: 'calendar-2027', retrievedAt: '2027-01-31T17:00:00.000Z' },
      ],
      basis: [
        { from: '2027-01-31', to: '2027-01-31', editions: ['calendar-2026', 'calendar-2027'] },
        { from: '2027-02-01', to: '2027-05-01', editions: ['calendar-2027'] },
      ],
    },
  },
  second: {
    data: [
      {
        id: 'koblenz-servicebetrieb-koblenz-neuendorf-paper-2027-02-02-70e357110613d002',
        serviceAreaId: 'koblenz-neuendorf',
        wasteType: 'paper',
        date: '2027-02-02',
        title: 'Altpapier',
        source: 'municipal_ics',
        collectionMode: 'curbside',
        timing: { kind: 'all_day' },
      },
    ],
    meta: {
      provider: {
        id: 'koblenz-servicebetrieb',
        name: 'Kommunaler Servicebetrieb',
        sourceKind: 'official_ics',
      },
      serviceArea: { id: 'koblenz-neuendorf', locality: 'Koblenz', name: 'Neuendorf' },
      source: {
        name: 'Kommunaler Servicebetrieb',
        landingPageUrl:
          'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine-digital/',
        attribution: 'Kommunaler Servicebetrieb, Koblenz',
        timeZone: 'Europe/Berlin',
      },
      retrievedAt: '2027-02-01T17:00:00.000Z',
      validFrom: '2026-01-01',
      validTo: '2027-12-31',
      freshness: 'fresh',
      coverage: {
        wasteTypes: [
          'paper',
          'yellow_bag',
          'green_waste',
          'christmas_tree',
          'hazardous',
          'small_electronics',
        ],
        collectionModes: [
          { wasteType: 'paper', modes: ['curbside'] },
          { wasteType: 'yellow_bag', modes: ['curbside'] },
          { wasteType: 'green_waste', modes: ['curbside'] },
          { wasteType: 'christmas_tree', modes: ['curbside'] },
          { wasteType: 'hazardous', modes: ['mobile_drop_off'] },
          { wasteType: 'small_electronics', modes: ['mobile_drop_off'] },
        ],
      },
      range: { from: '2027-02-01', to: '2027-05-02' },
      periods: [{ from: '2027-02-01', to: '2027-05-02', state: 'fresh' }],
      editions: [{ id: 'calendar-2027', retrievedAt: '2027-02-01T17:00:00.000Z' }],
      basis: [{ from: '2027-02-01', to: '2027-05-02', editions: ['calendar-2027'] }],
    },
  },
  wider: {
    data: [
      {
        id: 'koblenz-servicebetrieb-koblenz-neuendorf-paper-2027-02-02-70e357110613d002',
        serviceAreaId: 'koblenz-neuendorf',
        wasteType: 'paper',
        date: '2027-02-02',
        title: 'Altpapier',
        source: 'municipal_ics',
        collectionMode: 'curbside',
        timing: { kind: 'all_day' },
      },
    ],
    meta: {
      provider: {
        id: 'koblenz-servicebetrieb',
        name: 'Kommunaler Servicebetrieb',
        sourceKind: 'official_ics',
      },
      serviceArea: { id: 'koblenz-neuendorf', locality: 'Koblenz', name: 'Neuendorf' },
      source: {
        name: 'Kommunaler Servicebetrieb',
        landingPageUrl:
          'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine-digital/',
        attribution: 'Kommunaler Servicebetrieb, Koblenz',
        timeZone: 'Europe/Berlin',
      },
      retrievedAt: '2027-02-01T17:00:00.000Z',
      validFrom: '2026-01-01',
      validTo: '2027-12-31',
      freshness: 'fresh',
      coverage: {
        wasteTypes: [
          'paper',
          'yellow_bag',
          'green_waste',
          'christmas_tree',
          'hazardous',
          'small_electronics',
        ],
        collectionModes: [
          { wasteType: 'paper', modes: ['curbside'] },
          { wasteType: 'yellow_bag', modes: ['curbside'] },
          { wasteType: 'green_waste', modes: ['curbside'] },
          { wasteType: 'christmas_tree', modes: ['curbside'] },
          { wasteType: 'hazardous', modes: ['mobile_drop_off'] },
          { wasteType: 'small_electronics', modes: ['mobile_drop_off'] },
        ],
      },
      range: { from: '2027-01-31', to: '2027-05-02' },
      periods: [{ from: '2027-01-31', to: '2027-05-02', state: 'fresh' }],
      editions: [
        { id: 'calendar-2026', retrievedAt: '2027-02-01T17:00:00.000Z' },
        { id: 'calendar-2027', retrievedAt: '2027-02-01T17:00:00.000Z' },
      ],
      basis: [
        { from: '2027-01-31', to: '2027-01-31', editions: ['calendar-2026', 'calendar-2027'] },
        { from: '2027-02-01', to: '2027-05-02', editions: ['calendar-2027'] },
      ],
    },
  },
} as const;
