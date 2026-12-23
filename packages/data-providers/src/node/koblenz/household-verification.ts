import { createHash } from 'node:crypto';
import type {
  HouseholdCollectionRules,
  HouseholdRuleChecks,
  HouseholdRuleEdition,
  RuleVerification,
} from '@abfall-radar/domain';
import type { SourceOrigin } from '../../source';
import type { Clock, FetchLike } from '../dependencies';
import { systemClock, systemFetch } from '../dependencies';
import {
  approvedPublicationDigest,
  type EditionReading,
  readPublications,
} from './household-publications';
import {
  KOBLENZ_EDITION_SOURCES,
  KOBLENZ_HOUSEHOLD_EDITIONS,
  KOBLENZ_SCHEDULE_PAGE_URL,
  type KoblenzEditionSource,
} from './household-rules';
import { KOBLENZ_CITY_ID, KOBLENZ_PROVIDER_ID } from './manifest';

export {
  type EditionReading,
  type PageReading,
  readPublications,
  type UnaccountedEvidence,
} from './household-publications';

/**
 * What can be checked automatically, per **edition**, and — just as importantly — what cannot.
 *
 * The rules are maintained transcriptions of published documents: one sentence per year on the
 * schedule page, and one image per year linked from beside it. Three things about each year can be
 * checked by a machine, and they are checked separately because they fail separately:
 *
 * 1. **the table** — the linked image is byte-for-byte the one that was transcribed;
 * 2. **the parity claim** — that year's section still says which bin goes out in which week parity;
 * 3. **the link** — that section still points at the same table, rather than at a newer one.
 *
 * ## Everything here is scoped to one year's section
 *
 * This is the correction AR-010 exists for. The original check matched the parity sentence **globally**
 * across the page. When the operator added a 2027 section beside the 2026 one — changing nothing about
 * 2026 — the global match found six facts instead of three and reported the untouched 2026
 * transcription as `changed`, which withheld every household date in the product.
 *
 * So each year is judged on **that year's own publication**, as `household-publications.ts` reads the
 * page: not by recognising statements, but by checking that each publication the page opens for the year
 * still publishes exactly the text a person approved, completely and on its own, and nothing unapproved
 * that bears on it. A year that is not on the page is
 * `changed` for that year alone; a year whose publication is intact stays `verified` no matter how many
 * other years appear beside it, in whatever order. A page that publishes anything about a year that the
 * approval does not account for is `changed` for that year, because deciding whether the new text means
 * the same would be inventing a rule.
 *
 * That module reads; this one attests. The reading is compared with **approved reference evidence** —
 * the approved publication and its pinned digest, the pinned digest of the canonical parity claim, and
 * the pinned table address — and with nothing else. New wording, a new table or a changed parity
 * assignment is never approved here, and nothing at runtime adopts what the page now says: it can only
 * fail to match, until a person reviews it and records a new approval.
 *
 * Each document's **representation** is checked before any of that: an image for a table, HTML for the
 * page. A digest establishes only that bytes match, so without this a response of the wrong type that
 * happened to carry the pinned bytes — from a proxy, an error endpoint, or a changed origin — would be
 * reported as a freshly verified schedule.
 *
 * **What is not checked at all: later announcements.** The operator publishes per-holiday notices that
 * restate, and could in principle amend, a row of an annual table. They are free prose on a news page,
 * and a parser guessing at them would be a machine inventing collection dates. They are a documented
 * human responsibility, and each transcription records how far they have been reviewed. Retrieving a
 * page never advances that date.
 */

/** The same deadline the calendar retrieval uses; a slow check must not hold a request open. */
export const VERIFICATION_DEADLINE_MS = 5_000;

/** A published image is small; anything larger is not the table and is refused before it is read. */
export const MAX_TABLE_BYTES = 4 * 1024 * 1024;

/** The schedule page is a page; a response far larger than one is not it. */
export const MAX_PAGE_BYTES = 2 * 1024 * 1024;

/**
 * How many same-origin, same-path hops a published document may take.
 *
 * The operator serves every static document from a stable path and redirects it to the same path
 * carrying a `cid` fingerprint, so one hop is the norm and a bounded few leave room for it to add
 * another without an outage. Unbounded following is what turns a municipal redirect into somebody
 * else's request.
 */
export const MAX_REDIRECTS = 3;

export const PAGE_MEDIA_TYPES = ['text/html', 'application/xhtml+xml'] as const;

/**
 * The media type alone: lower-cased, with parameters and whitespace removed.
 *
 * `Content-Type: TEXT/HTML; charset=UTF-8` and `text/html` are the same representation, and a check that
 * treated them differently would fail on an ordinary server rather than on a wrong one. A header that is
 * absent entirely yields `null`, which is never accepted: a response that does not say what it is has not
 * established what it is.
 */
export const mediaTypeOf = (response: Response): string | null => {
  const header = response.headers.get('content-type');

  if (header === null) {
    return null;
  }

  const type = header.split(';')[0]?.trim().toLowerCase() ?? '';

  return type === '' ? null : type;
};

/**
 * The one origin this module may contact, pinned the way every other municipal fetch is: scheme,
 * hostname and effective port, so neither a downgrade nor a different port on the same name is reachable.
 */
const KOBLENZ_ORIGIN: SourceOrigin = {
  scheme: 'https',
  hostname: 'servicebetrieb.koblenz.de',
  port: 443,
};

const isApprovedOrigin = (url: URL): boolean =>
  url.protocol === `${KOBLENZ_ORIGIN.scheme}:` &&
  url.hostname === KOBLENZ_ORIGIN.hostname &&
  (url.port === '' ? 443 : Number(url.port)) === KOBLENZ_ORIGIN.port;

const sha256 = (value: string | Uint8Array): string =>
  createHash('sha256')
    .update(typeof value === 'string' ? Buffer.from(value, 'utf8') : Buffer.from(value))
    .digest('hex');

interface Retrieved {
  readonly ok: true;
  readonly body: ArrayBuffer;
}

type Retrieval = Retrieved | { readonly ok: false };

/**
 * One bounded, origin-pinned retrieval that may follow the operator's own fingerprint redirect.
 *
 * Redirects are followed **manually** so every hop is inspected rather than trusted. A target must be
 * absolute-resolvable, keep HTTPS, keep the exact approved hostname and port, **and keep the same
 * pathname** — the operator's redirect only ever adds its volatile `cid` query to the identical path.
 * Anything that moves to a different document is refused rather than followed, which keeps "the table
 * we pinned" and "the bytes we hashed" the same statement.
 *
 * The deadline spans the whole chain rather than resetting per hop, so a sequence of individually fast
 * responses cannot add up to an unbounded wait.
 *
 * Every failure is the same answer — it could not be read — because that is all a failed fetch says. It
 * is never an assertion about the document's content.
 */
const retrieve = async (
  url: string,
  fetchImpl: FetchLike,
  maxBytes: number,
  accepted: readonly string[],
): Promise<Retrieval> => {
  let parsed: URL;

  try {
    parsed = new URL(url);
  } catch {
    return { ok: false };
  }

  if (!isApprovedOrigin(parsed)) {
    // These URLs are constants in this repository, so reaching here means a constant is wrong. Refusing
    // is the only safe answer: it must never fetch an origin nobody approved.
    return { ok: false };
  }

  const controller = new AbortController();
  const deadline = setTimeout(() => {
    controller.abort();
  }, VERIFICATION_DEADLINE_MS);

  try {
    const visited = new Set<string>([parsed.toString()]);
    let current = parsed;

    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const response = await fetchImpl(current.toString(), {
        redirect: 'manual',
        signal: controller.signal,
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');

        await response.body?.cancel().catch(() => undefined);

        if (location === null) {
          return { ok: false };
        }

        let next: URL;

        try {
          next = new URL(location, current);
        } catch {
          return { ok: false };
        }

        /*
         * Same origin and the **same document**. A hop that changes the path is a different resource,
         * whatever it contains, and following it would let the pinned digest describe something the
         * manifest never named.
         */
        if (!isApprovedOrigin(next) || next.pathname !== parsed.pathname) {
          return { ok: false };
        }

        if (visited.has(next.toString())) {
          return { ok: false };
        }

        visited.add(next.toString());
        current = next;

        continue;
      }

      if (response.status !== 200) {
        await response.body?.cancel().catch(() => undefined);

        return { ok: false };
      }

      const mediaType = mediaTypeOf(response);

      if (mediaType === null || !accepted.includes(mediaType)) {
        /*
         * Not the document this check is about. Refused before the body is read, and reported as "could
         * not be checked" rather than as a change: a wrong representation says nothing about whether the
         * operator altered the rules, only that this response did not establish anything.
         */
        await response.body?.cancel().catch(() => undefined);

        return { ok: false };
      }

      if (!response.body) return { ok: false };
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          size += chunk.value.byteLength;
          if (size > maxBytes) {
            await reader.cancel().catch(() => undefined);
            return { ok: false };
          }
          chunks.push(chunk.value);
        }
      } finally {
        reader.releaseLock();
      }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return { ok: true, body: bytes.buffer };
    }

    // More hops than the chain is allowed. Treated as unreadable, never as a change.
    return { ok: false };
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(deadline);
  }
};

/** The canonical form a pinned parity digest is taken over. */
export const canonicalParityClaim = (claim: {
  readonly year: number;
  readonly even: string;
  readonly odd: string;
}): string => `gilt-fuer:${claim.year}|geraden:${claim.even}|ungeraden:${claim.odd}`;

export interface EditionChecksInput {
  readonly source: KoblenzEditionSource;
  readonly tableBody: ArrayBuffer | null;
  /** The page's reading for this edition; `null` when the page could not be read at all. */
  readonly page: EditionReading | null;
}

/**
 * The three checks for one edition: the reading of the page attested against the approved evidence.
 *
 * - `table` — the table's bytes match the digest of the document a person transcribed.
 * - `parityRule` — every publication opened for this year states its approved introduction and both
 *   rule lines itself, the rule they state still produces the pinned parity digest, and nothing
 *   unapproved bearing on the rule is attributed to this year.
 * - `tableLink` — the approved link to the pinned table is offered for this year by current content (not
 *   archive), and nothing unapproved bearing on the table — another table, a replacement, a cancelled
 *   link — is attributed to this year.
 *
 * Both page checks also require the approved publication text itself to match its pinned digest, so the
 * reference evidence cannot be edited without the edit being visible in review.
 *
 * Absence of contradicting evidence is never enough on its own: each page check needs its approved
 * evidence positively present.
 */
export const checksForEdition = ({
  source,
  tableBody,
  page,
}: EditionChecksInput): HouseholdRuleChecks => {
  const table: RuleVerification =
    tableBody === null
      ? 'unverified'
      : sha256(new Uint8Array(tableBody)) === source.tableDigest
        ? 'verified'
        : 'changed';

  if (page === null) {
    return { table, parityRule: 'unverified', tableLink: 'unverified' };
  }

  const approvalIntact = approvedPublicationDigest(source) === source.publicationDigest;
  const bears = (check: 'parityRule' | 'tableLink') =>
    page.unaccounted.some((evidence) => evidence.checks.includes(check));
  const parityStated =
    page.parityClaim !== null &&
    sha256(canonicalParityClaim(page.parityClaim)) === source.parityClaimDigest;

  return {
    table,
    parityRule:
      approvalIntact &&
      !page.missing.some((role) => role === 'opener' || role === 'even' || role === 'odd') &&
      parityStated &&
      !bears('parityRule')
        ? 'verified'
        : 'changed',
    tableLink:
      approvalIntact && !page.missing.includes('table') && !bears('tableLink')
        ? 'verified'
        : 'changed',
  };
};

/**
 * One word for one edition's three checks.
 *
 * `changed` dominates, because one changed document is enough to make that transcription out of date,
 * and `verified` requires all three: saying "verified" while one check could not run would describe the
 * schedule as freshly verified when only part of it was.
 */
export const overallVerification = (checks: HouseholdRuleChecks): RuleVerification => {
  const states = [checks.table, checks.parityRule, checks.tableLink];

  if (states.includes('changed')) {
    return 'changed';
  }

  return states.every((state) => state === 'verified') ? 'verified' : 'unverified';
};

export interface VerifyHouseholdRuleSourceOptions {
  readonly fetch?: FetchLike;
  readonly editionSources?: readonly KoblenzEditionSource[];
  readonly pageUrl?: string;
}

/**
 * Runs the three checks for every edition and reports each edition separately.
 *
 * The schedule page is fetched **once** for all of them: it is one shared resource carrying every
 * year's section, and fetching it per edition would multiply requests against a municipal host for no
 * extra evidence.
 *
 * Deliberately total: no failure throws. The caller is answering a request for rules that were already
 * transcribed, and being unable to *check* a source is not a reason to withhold them — it is a reason
 * to say they could not be checked.
 */
export const verifyHouseholdRuleSource = async ({
  fetch: fetchImpl = systemFetch,
  editionSources = KOBLENZ_EDITION_SOURCES,
  pageUrl = KOBLENZ_SCHEDULE_PAGE_URL,
}: VerifyHouseholdRuleSourceOptions = {}): Promise<ReadonlyMap<string, HouseholdRuleChecks>> => {
  const [page, ...tables] = await Promise.all([
    retrieve(pageUrl, fetchImpl, MAX_PAGE_BYTES, PAGE_MEDIA_TYPES),
    ...editionSources.map((source) =>
      retrieve(source.tableUrl, fetchImpl, MAX_TABLE_BYTES, source.tableMediaTypes),
    ),
  ]);

  const reading = page.ok
    ? readPublications(new TextDecoder('utf-8').decode(page.body), editionSources, pageUrl)
    : null;

  return new Map(
    editionSources.map((source, index) => [
      source.editionId,
      checksForEdition({
        source,
        tableBody: tables[index]?.ok === true ? tables[index].body : null,
        page: reading === null ? null : (reading.get(source.editionId) ?? null),
      }),
    ]),
  );
};

export interface HouseholdRulesOptions {
  readonly fetch?: FetchLike;
  readonly clock?: Clock;
}

/**
 * The Koblenz household rule editions with each one's verification state established at read time.
 *
 * `checkedAt` is the moment the checks ran, not the moment any transcription was made: a client showing
 * "checked at" is saying how current the *check* is. How current the reading is, is each edition's
 * revision and the date through which announcements were reviewed.
 */
export const getKoblenzHouseholdRules = async ({
  fetch: fetchImpl = systemFetch,
  clock = systemClock,
}: HouseholdRulesOptions = {}): Promise<HouseholdCollectionRules> => {
  const checksByEdition = await verifyHouseholdRuleSource({ fetch: fetchImpl });

  const editions: HouseholdRuleEdition[] = KOBLENZ_HOUSEHOLD_EDITIONS.map((edition) => {
    const checks = checksByEdition.get(edition.editionId) ?? {
      table: 'unverified',
      parityRule: 'unverified',
      tableLink: 'unverified',
    };

    return { ...edition, checks, verification: overallVerification(checks) };
  });

  return {
    providerId: KOBLENZ_PROVIDER_ID,
    cityId: KOBLENZ_CITY_ID,
    editions,
    checkedAt: clock.now().toISOString(),
  };
};
