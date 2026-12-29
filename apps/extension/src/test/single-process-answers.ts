/**
 * Three answers one API process gave for Neuendorf, byte for byte as its real reader, ledger, reconciliation and route
 * produced them (independent closure review of revision 3, finding A: `natural.mts`, `natural2.json`–`natural4.json`).
 * The municipal changes behind them are fixtures, not a statement about the published calendars:
 *
 * - `BEFORE` (20 December, 16:59:59 UTC): the 2026 calendar read at 11:00 states paper X on 21 December and px on
 *   22 December; the 2027 calendar was last read on 13 December, so January onwards is stale.
 * - `AFTER` (17:00:01 UTC): the 2026 calendar read again omits X (so 21 December is `invalid`) and cancels px at
 *   sequence 2; the 2027 retrieval has expired, so January onwards is `unavailable` and only 2026 is named.
 * - `STRONGER` (21 December, 00:00 UTC): both calendars read again.
 *
 * Neither of `BEFORE` and `AFTER` is newer than the other for every calendar, and both validate.
 */

export const BEFORE = {
  data: [
    {
      id: 'koblenz-servicebetrieb-koblenz-neuendorf-paper-2026-12-21-6989f821ca4315bc',
      serviceAreaId: 'koblenz-neuendorf',
      wasteType: 'paper',
      date: '2026-12-21',
      title: 'Altpapier',
      source: 'municipal_ics',
      collectionMode: 'curbside',
      timing: {
        kind: 'all_day',
      },
    },
    {
      id: 'koblenz-servicebetrieb-koblenz-neuendorf-paper-2026-12-22-5eec4ecb72e6b51c',
      serviceAreaId: 'koblenz-neuendorf',
      wasteType: 'paper',
      date: '2026-12-22',
      title: 'Altpapier',
      source: 'municipal_ics',
      collectionMode: 'curbside',
      timing: {
        kind: 'all_day',
      },
    },
    {
      id: 'koblenz-servicebetrieb-koblenz-neuendorf-yellow_bag-2026-12-29-4d9893d337fcbfab',
      serviceAreaId: 'koblenz-neuendorf',
      wasteType: 'yellow_bag',
      date: '2026-12-29',
      title: 'Gelber Sack',
      source: 'municipal_ics',
      collectionMode: 'curbside',
      timing: {
        kind: 'all_day',
      },
    },
    {
      id: 'koblenz-servicebetrieb-koblenz-neuendorf-paper-2027-01-07-d25bc4d147e492d7',
      serviceAreaId: 'koblenz-neuendorf',
      wasteType: 'paper',
      date: '2027-01-07',
      title: 'Altpapier',
      source: 'municipal_ics',
      collectionMode: 'curbside',
      timing: {
        kind: 'all_day',
      },
    },
  ],
  meta: {
    provider: {
      id: 'koblenz-servicebetrieb',
      name: 'Kommunaler Servicebetrieb',
      sourceKind: 'official_ics',
    },
    serviceArea: {
      id: 'koblenz-neuendorf',
      locality: 'Koblenz',
      name: 'Neuendorf',
    },
    source: {
      name: 'Kommunaler Servicebetrieb',
      landingPageUrl:
        'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine-digital/',
      attribution: 'Kommunaler Servicebetrieb, Koblenz',
      timeZone: 'Europe/Berlin',
    },
    retrievedAt: '2026-12-13T17:00:00.000Z',
    validFrom: '2026-01-01',
    validTo: '2027-12-31',
    freshness: 'stale',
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
        {
          wasteType: 'paper',
          modes: ['curbside'],
        },
        {
          wasteType: 'yellow_bag',
          modes: ['curbside'],
        },
        {
          wasteType: 'green_waste',
          modes: ['curbside'],
        },
        {
          wasteType: 'christmas_tree',
          modes: ['curbside'],
        },
        {
          wasteType: 'hazardous',
          modes: ['mobile_drop_off'],
        },
        {
          wasteType: 'small_electronics',
          modes: ['mobile_drop_off'],
        },
      ],
    },
    range: {
      from: '2026-12-20',
      to: '2027-03-19',
    },
    periods: [
      {
        from: '2026-12-20',
        to: '2026-12-31',
        state: 'fresh',
      },
      {
        from: '2027-01-01',
        to: '2027-03-19',
        state: 'stale',
      },
    ],
    editions: [
      {
        id: 'calendar-2026',
        retrievedAt: '2026-12-20T11:00:00.000Z',
      },
      {
        id: 'calendar-2027',
        retrievedAt: '2026-12-13T17:00:00.000Z',
      },
    ],
  },
} as const;

export const AFTER = {
  data: [
    {
      id: 'koblenz-servicebetrieb-koblenz-neuendorf-yellow_bag-2026-12-29-4d9893d337fcbfab',
      serviceAreaId: 'koblenz-neuendorf',
      wasteType: 'yellow_bag',
      date: '2026-12-29',
      title: 'Gelber Sack',
      source: 'municipal_ics',
      collectionMode: 'curbside',
      timing: {
        kind: 'all_day',
      },
    },
  ],
  meta: {
    provider: {
      id: 'koblenz-servicebetrieb',
      name: 'Kommunaler Servicebetrieb',
      sourceKind: 'official_ics',
    },
    serviceArea: {
      id: 'koblenz-neuendorf',
      locality: 'Koblenz',
      name: 'Neuendorf',
    },
    source: {
      name: 'Kommunaler Servicebetrieb',
      landingPageUrl:
        'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine-digital/',
      attribution: 'Kommunaler Servicebetrieb, Koblenz',
      timeZone: 'Europe/Berlin',
    },
    retrievedAt: '2026-12-20T17:00:01.000Z',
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
        {
          wasteType: 'paper',
          modes: ['curbside'],
        },
        {
          wasteType: 'yellow_bag',
          modes: ['curbside'],
        },
        {
          wasteType: 'green_waste',
          modes: ['curbside'],
        },
        {
          wasteType: 'christmas_tree',
          modes: ['curbside'],
        },
        {
          wasteType: 'hazardous',
          modes: ['mobile_drop_off'],
        },
        {
          wasteType: 'small_electronics',
          modes: ['mobile_drop_off'],
        },
      ],
    },
    range: {
      from: '2026-12-20',
      to: '2027-03-20',
    },
    periods: [
      {
        from: '2026-12-20',
        to: '2026-12-20',
        state: 'fresh',
      },
      {
        from: '2026-12-21',
        to: '2026-12-21',
        state: 'invalid',
      },
      {
        from: '2026-12-22',
        to: '2026-12-31',
        state: 'fresh',
      },
      {
        from: '2027-01-01',
        to: '2027-03-20',
        state: 'unavailable',
      },
    ],
    editions: [
      {
        id: 'calendar-2026',
        retrievedAt: '2026-12-20T17:00:01.000Z',
      },
    ],
  },
} as const;

export const STRONGER = {
  data: [
    {
      id: 'koblenz-servicebetrieb-koblenz-neuendorf-yellow_bag-2026-12-29-4d9893d337fcbfab',
      serviceAreaId: 'koblenz-neuendorf',
      wasteType: 'yellow_bag',
      date: '2026-12-29',
      title: 'Gelber Sack',
      source: 'municipal_ics',
      collectionMode: 'curbside',
      timing: {
        kind: 'all_day',
      },
    },
    {
      id: 'koblenz-servicebetrieb-koblenz-neuendorf-paper-2027-01-07-d25bc4d147e492d7',
      serviceAreaId: 'koblenz-neuendorf',
      wasteType: 'paper',
      date: '2027-01-07',
      title: 'Altpapier',
      source: 'municipal_ics',
      collectionMode: 'curbside',
      timing: {
        kind: 'all_day',
      },
    },
  ],
  meta: {
    provider: {
      id: 'koblenz-servicebetrieb',
      name: 'Kommunaler Servicebetrieb',
      sourceKind: 'official_ics',
    },
    serviceArea: {
      id: 'koblenz-neuendorf',
      locality: 'Koblenz',
      name: 'Neuendorf',
    },
    source: {
      name: 'Kommunaler Servicebetrieb',
      landingPageUrl:
        'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine-digital/',
      attribution: 'Kommunaler Servicebetrieb, Koblenz',
      timeZone: 'Europe/Berlin',
    },
    retrievedAt: '2026-12-21T00:00:00.000Z',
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
        {
          wasteType: 'paper',
          modes: ['curbside'],
        },
        {
          wasteType: 'yellow_bag',
          modes: ['curbside'],
        },
        {
          wasteType: 'green_waste',
          modes: ['curbside'],
        },
        {
          wasteType: 'christmas_tree',
          modes: ['curbside'],
        },
        {
          wasteType: 'hazardous',
          modes: ['mobile_drop_off'],
        },
        {
          wasteType: 'small_electronics',
          modes: ['mobile_drop_off'],
        },
      ],
    },
    range: {
      from: '2026-12-20',
      to: '2027-03-20',
    },
    periods: [
      {
        from: '2026-12-20',
        to: '2026-12-20',
        state: 'fresh',
      },
      {
        from: '2026-12-21',
        to: '2026-12-21',
        state: 'invalid',
      },
      {
        from: '2026-12-22',
        to: '2027-03-20',
        state: 'fresh',
      },
    ],
    editions: [
      {
        id: 'calendar-2026',
        retrievedAt: '2026-12-21T00:00:00.000Z',
      },
      {
        id: 'calendar-2027',
        retrievedAt: '2026-12-21T00:00:00.000Z',
      },
    ],
  },
} as const;
