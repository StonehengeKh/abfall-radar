import type { WasteType } from '@abfall-radar/domain';
import type { CollectionSourceManifest, ServiceAreaSource } from '../../source';

/**
 * The verified Kommunaler Servicebetrieb Koblenz sources.
 *
 * Stadtmitte was recorded from a manual verification of the live source on 2026-07-29, as documented in
 * `docs/tasks/AR-003-official-ics-provider.md`. The remaining 2026 areas were added on 2026-09-16 by
 * retrieving the operator's published area list and requesting each area's own calendar.
 *
 * On 2026-12-20 (AR-010 Phase 3) both editions were re-verified from the operator's **own download
 * listings** — the two `downloadItems.json` components the digital-calendar page embeds, paged exactly as
 * the page pages them — rather than from probed names. Each listing declares and returns 34 files; every
 * file below is one of them, answered `200 text/calendar` on the same path after the operator's `cid`
 * redirect, and was normalized by this package. `coverage` is the set of waste types that file publishes.
 * Nothing is copied from another area, and no URL, date, identifier or interval is guessed.
 *
 * `X-WR-CALNAME` is the single character `1` or `2` in every 2026 file and `Entsorgungstermine 2027` in every
 * 2027 file, so it does not attest the area; the area name comes from the operator's published list and
 * the year from the section and directory the operator publishes it under. If the operator republishes elsewhere, that derivation needs re-verifying.
 *
 * The volatile observations of a retrieval — the `cid` query value and the matching `ETag` — belong to
 * neither this manifest nor the public contract.
 */
export const KOBLENZ_PROVIDER_ID = 'koblenz-servicebetrieb';

export const KOBLENZ_PROVIDER_NAME = 'Kommunaler Servicebetrieb';

/** The city this adapter integrates, with a stable identifier of its own. */
export const KOBLENZ_CITY_ID = 'koblenz';

export const KOBLENZ_CITY_NAME = 'Koblenz';

export const KOBLENZ_LANDING_PAGE_URL =
  'https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine-digital/';

const KOBLENZ_ORIGIN = {
  scheme: 'https',
  hostname: 'servicebetrieb.koblenz.de',
  port: 443,
} as const;

/** Exactly the narrow set observed during verification: `text/calendar`, with no `charset` parameter. */
const ACCEPTED_CONTENT_TYPES = ['text/calendar'] as const;

/**
 * One published calendar year, as the operator's digital-calendar page presents it: its own section, its
 * own download component and its own directory.
 *
 * The period is the publication's declared year. It is **not** the span of the events in any file — a
 * calendar whose last collection is on 15 December still states the whole year, and every observed file of
 * both years was checked to contain no event outside it (AR-010 Phase 3 inventory, 2026-12-20).
 */
interface PublishedEdition {
  readonly editionId: string;
  readonly directoryUrl: string;
  readonly validFrom: string;
  readonly validTo: string;
}

const EDITION_2026: PublishedEdition = {
  editionId: 'calendar-2026',
  directoryUrl: `${KOBLENZ_LANDING_PAGE_URL}entsorgungstermine-2026-digital/`,
  validFrom: '2026-01-01',
  validTo: '2026-12-31',
};

const EDITION_2027: PublishedEdition = {
  editionId: 'calendar-2027',
  directoryUrl: `${KOBLENZ_LANDING_PAGE_URL}entsorgungstermine-2027-digital/`,
  validFrom: '2027-01-01',
  validTo: '2027-12-31',
};

/** What one area publishes in one edition. Every member is recorded, none derived. */
interface VerifiedAreaEdition {
  readonly edition: PublishedEdition;
  /**
   * The operator's own file name, copied from that edition's official download listing. Never derived:
   * `Industriegebiet Rheinhafen` is `ics-industriegebiet.ics` in 2026 and `industriegebiet-2027.ics` in
   * 2027, and Horchheimer Höhe is `ics-horch.-hoehe.ics` in 2026 — a name no rule would produce, which is
   * why probing names in AR-003 and in the Phase 1 discovery both concluded it did not exist.
   */
  readonly file: string;
  readonly coverage: readonly WasteType[];
  readonly curbsideLabelAliases?: readonly string[];
  readonly reviewedAllDayEntries?: CollectionSourceManifest['reviewedAllDayEntries'];
}

/** One verified area and every edition it currently publishes, in date order. */
interface VerifiedArea {
  readonly slug: string;
  readonly areaName: string;
  readonly editions: readonly VerifiedAreaEdition[];
}

const ALL_STREAMS: readonly WasteType[] = [
  'paper',
  'yellow_bag',
  'green_waste',
  'christmas_tree',
  'hazardous',
  'small_electronics',
];

/** Both years of an area whose file names follow the operator's usual form for each year. */
const yearly = (
  slug: string,
  areaName: string,
  coverage: readonly WasteType[] = ALL_STREAMS,
): VerifiedArea => ({
  slug,
  areaName,
  editions: [
    { edition: EDITION_2026, file: `ics-${slug}.ics`, coverage },
    { edition: EDITION_2027, file: `${slug}-2027.ics`, coverage },
  ],
});

const VERIFIED_AREAS: readonly VerifiedArea[] = [
  // Each line below was compared with both official download listings on 2026-12-20: the listed file of
  // each year is exactly the name `yearly` writes for it. The three areas whose names differ are spelled out.
  yearly('altstadt', 'Altstadt'),
  yearly('arenberg', 'Arenberg'),
  yearly('arzheim', 'Arzheim'),
  yearly('asterstein', 'Asterstein'),
  yearly('bubenheim', 'Bubenheim'),
  yearly('ehrenbreitstein', 'Ehrenbreitstein'),
  yearly('goldgrube', 'Goldgrube'),
  yearly('guels-1', 'Güls 1'),
  yearly('guels-2', 'Güls 2'),
  yearly('horchheim', 'Horchheim'),
  {
    slug: 'horchheimer-hoehe',
    areaName: 'Horchheimer Höhe',
    // The operator labels every curbside entry of both files `Horcheimer Höhe`. Each of those dates appears
    // in the Horchheimer Höhe table of that year's printed Abfallratgeber, and the listing titles the files
    // `Horchheimer Höhe_2026.ics` and `Horchheimer Höhe_Entsorgungstermine digital_2027`.
    editions: [
      {
        edition: EDITION_2026,
        file: 'ics-horch.-hoehe.ics',
        coverage: ALL_STREAMS,
        curbsideLabelAliases: ['Horcheimer Höhe'],
      },
      {
        edition: EDITION_2027,
        file: 'horchheimer-hoehe-2027.ics',
        coverage: ALL_STREAMS,
        curbsideLabelAliases: ['Horcheimer Höhe'],
      },
    ],
  },
  yearly('immendorf', 'Immendorf'),
  {
    slug: 'industriegebiet-rheinhafen',
    areaName: 'Industriegebiet Rheinhafen',
    editions: [
      {
        edition: EDITION_2026,
        file: 'ics-industriegebiet.ics',
        coverage: ['paper', 'yellow_bag', 'green_waste'],
      },
      {
        edition: EDITION_2027,
        file: 'industriegebiet-2027.ics',
        coverage: ['paper', 'yellow_bag', 'green_waste'],
      },
    ],
  },
  yearly('karthause-1', 'Karthause 1'),
  yearly('karthause-2', 'Karthause 2'),
  yearly('karthause-3', 'Karthause 3'),
  yearly('kesselheim', 'Kesselheim'),
  yearly('lay', 'Lay'),
  yearly('luetzel', 'Lützel'),
  yearly('metternich-1', 'Metternich 1'),
  yearly('metternich-2', 'Metternich 2'),
  yearly('moselweiss', 'Moselweiss'),
  yearly('neuendorf', 'Neuendorf'),
  yearly('niederberg', 'Niederberg'),
  yearly('oberwerth', 'Oberwerth'),
  yearly('pfaffendorf', 'Pfaffendorf'),
  {
    slug: 'pfaffendorfer-hoehe',
    areaName: 'Pfaffendorfer Höhe',
    // Three `Gelber Sack` entries are published as 00:00–01:00 Europe/Berlin instead of all day; every other
    // entry of that stream is all day. Each date is on the area's 21-day Friday rhythm and is printed in the
    // Pfaffendorfer Höhe table of that year's Abfallratgeber. Pinned exactly — summary, `LOCATION`, both instants — so an edited entry fails again.
    editions: [
      {
        edition: EDITION_2026,
        file: 'ics-pfaffendorfer-hoehe.ics',
        coverage: ALL_STREAMS,
        reviewedAllDayEntries: [
          {
            summary: 'Gelber Sack',
            location: 'Pfaffendorfer Höhe',
            startsAt: '2026-12-17T23:00:00Z',
            endsAt: '2026-12-18T00:00:00Z',
            date: '2026-12-18',
            evidence: 'Abfallratgeber 2026, Pfaffendorfer Höhe: Gelber Sack 18.12.26',
          },
        ],
      },
      {
        edition: EDITION_2027,
        file: 'pfaffendorfer-hoehe-2027.ics',
        coverage: ALL_STREAMS,
        reviewedAllDayEntries: [
          {
            summary: 'Gelber Sack',
            location: 'Pfaffendorfer Höhe',
            startsAt: '2027-12-09T23:00:00Z',
            endsAt: '2027-12-10T00:00:00Z',
            date: '2027-12-10',
            evidence: 'Abfallratgeber 2027, Pfaffendorfer Höhe: Gelber Sack 10.12.27',
          },
          {
            summary: 'Gelber Sack',
            location: 'Pfaffendorfer Höhe',
            startsAt: '2027-12-30T23:00:00Z',
            endsAt: '2027-12-31T00:00:00Z',
            date: '2027-12-31',
            evidence: 'Abfallratgeber 2027, Pfaffendorfer Höhe: Gelber Sack 31.12.27',
          },
        ],
      },
    ],
  },
  yearly('rauental', 'Rauental'),
  yearly('ruebenach-1', 'Rübenach 1'),
  yearly('ruebenach-2', 'Rübenach 2'),
  yearly('stadtmitte', 'Stadtmitte'),
  yearly('stolzenfels', 'Stolzenfels'),
  yearly('vorstadt', 'Vorstadt'),
  yearly('wallersheim', 'Wallersheim'),
];

const toManifest = (
  area: VerifiedArea,
  published: VerifiedAreaEdition,
): CollectionSourceManifest => ({
  providerId: KOBLENZ_PROVIDER_ID,
  editionId: published.edition.editionId,
  serviceAreaId: `${KOBLENZ_CITY_ID}-${area.slug}`,
  locality: KOBLENZ_CITY_NAME,
  areaName: area.areaName,
  sourceName: KOBLENZ_PROVIDER_NAME,
  attribution: 'Kommunaler Servicebetrieb, Koblenz',
  landingPageUrl: KOBLENZ_LANDING_PAGE_URL,
  calendarUrl: `${published.edition.directoryUrl}${published.file}`,
  origin: KOBLENZ_ORIGIN,
  acceptedContentTypes: ACCEPTED_CONTENT_TYPES,
  timeZone: 'Europe/Berlin',
  validFrom: published.edition.validFrom,
  validTo: published.edition.validTo,
  // Declared per area and edition from that file itself, never from another area's entry. `residual` and
  // `bio` are genuinely absent from this source: the official guide expresses them as odd/even week rules
  // rather than per-area dates, and nothing here generates them.
  coverage: published.coverage,
  ...(published.curbsideLabelAliases === undefined
    ? {}
    : { curbsideLabelAliases: published.curbsideLabelAliases }),
  ...(published.reviewedAllDayEntries === undefined
    ? {}
    : { reviewedAllDayEntries: published.reviewedAllDayEntries }),
});

/** Every edition of every area, area by area in the operator's order, editions in date order. */
export const koblenzManifests: readonly CollectionSourceManifest[] = VERIFIED_AREAS.flatMap(
  (area) => area.editions.map((published) => toManifest(area, published)),
);

/** Every area with every edition it publishes. */
export const koblenzServiceAreas: readonly ServiceAreaSource[] = VERIFIED_AREAS.map((area) => {
  const editions = area.editions.map((published) => toManifest(area, published));

  return {
    providerId: KOBLENZ_PROVIDER_ID,
    serviceAreaId: `${KOBLENZ_CITY_ID}-${area.slug}`,
    locality: KOBLENZ_CITY_NAME,
    areaName: area.areaName,
    timeZone: 'Europe/Berlin',
    editions,
  };
});

export const koblenzStadtmitteManifest: CollectionSourceManifest = (() => {
  const stadtmitte = koblenzManifests.find(
    (manifest) =>
      manifest.serviceAreaId === `${KOBLENZ_CITY_ID}-stadtmitte` &&
      manifest.editionId === EDITION_2026.editionId,
  );

  /* c8 ignore next 3 -- the list above always contains it; the guard keeps the export non-optional. */
  if (stadtmitte === undefined) {
    throw new Error('The Koblenz manifest list must contain Stadtmitte.');
  }

  return stadtmitte;
})();

/**
 * Official areas the operator lists but publishes **no** calendar for.
 *
 * Empty since 2026-12-20: Horchheimer Höhe, listed here since AR-003, has in fact been published for 2026 at
 * a file name nobody had probed for, and is now a verified area with both editions. The mechanism stays,
 * because the next municipality will have such areas. Kept in the catalogue deliberately. Dropping such an area would imply the municipality does not serve
 * it, and borrowing a neighbouring area's calendar would present one district's collection days as
 * another's. Having no manifest is exactly what makes the API report `availability: 'unavailable'`.
 */
export interface DeclaredArea {
  readonly slug: string;
  readonly areaName: string;
}

export const koblenzUnavailableAreas: readonly DeclaredArea[] = [];

/** Every official area, available or not, in the operator's own alphabetical order. */
export const koblenzAreaIds: readonly string[] = [
  ...koblenzServiceAreas.map((area) => area.serviceAreaId),
  ...koblenzUnavailableAreas.map((area) => `${KOBLENZ_CITY_ID}-${area.slug}`),
].sort((left, right) => left.localeCompare(right, 'de'));
