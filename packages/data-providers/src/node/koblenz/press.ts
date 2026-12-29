import type { DiscoverySource } from '../discovery';
import { attributeOf, type HtmlElement, isHiddenElement } from '../html/document';
import { KOBLENZ_HOUSEHOLD_EDITIONS } from './household-rules';
import { legacyListings, reviewedNotices } from './press-history';
import { digest, main, origin, problem, textOf, under } from './publication';

const pressPath = '/presse/';
const archive = '/presse/pressearchiv/';
const identity =
  /^\/presse\/(?:pressearchiv\/(?:pressemeldungen-\d{4}\/)?)?((\d{4}-\d{2}-\d{2})-[^/]+)\/$/;
// The site's epoch and date in the slug can disagree, even by a year.
// Neither alone is sufficient to exclude a notice at the review boundary.
const publishedDay = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Berlin',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const pageMarker = 'page:';
const pressPage = (raw: string) => {
  const u = under(raw, pressPath);
  if (
    ![pressPath, archive].includes(u.pathname) ||
    [...u.searchParams].some(([k, v]) => k !== 'page' || !/^[1-9]\d{0,2}$/.test(v)) ||
    u.searchParams.size > 1
  )
    return problem('unknown press pagination');
  return u.pathname + u.search;
};
// The municipality defers its archive navigation tile. Inspect only the
// direct component path and exact navigation target, never hidden content.
const archiveTile = (root: HtmlElement) => {
  if (!attributeOf(root, 'id')?.startsWith('unprocessed-components-ccldg-')) return false;
  let nodes = [root];
  for (const match of [
    'dynamic-grid-component',
    'component-tile-icon',
    'icon-tile',
    'ccldg__icon-wrapper',
    'ccldg__icon',
  ]) {
    nodes = nodes.flatMap((node) =>
      node.childNodes.flatMap((child) => {
        if (
          !('tagName' in child) ||
          child.tagName !== (match === 'ccldg__icon' ? 'a' : 'div') ||
          isHiddenElement(child)
        )
          return [];
        const value =
          match === 'icon-tile'
            ? attributeOf(child, 'data-tile-component')
            : attributeOf(child, 'class');
        return value?.split(/\s+/).includes(match) ? [child] : [];
      }),
    );
  }
  return nodes.some((link) =>
    [origin + archive, archive].includes(attributeOf(link, 'href') ?? ''),
  );
};
const pressIndex = (html: string, page = pressPath) => {
  const entries = new Set<string>(),
    pages = new Set<string>();
  for (const e of main(html, (hidden) => {
    if (page === pressPath && archiveTile(hidden)) pages.add(pageMarker + archive);
  })) {
    if (e.tagName === 'article') {
      const links = new Set(
        e.childNodes.flatMap((a) =>
          'tagName' in a && a.tagName === 'a' ? [attributeOf(a, 'href') ?? ''] : [],
        ),
      );
      const link = links.values().next().value;
      if (!link || links.size !== 1) return problem('unknown press article layout');
      const u = under(link, pressPath);
      if (!identity.test(u.pathname)) problem('unknown press article identity');
      const stamp = attributeOf(e, 'data-date');
      if (stamp !== null && !/^\d{13}$/.test(stamp))
        return problem('invalid press publication time');
      entries.add(
        stamp === null
          ? u.pathname
          : `${publishedDay.format(new Date(Number(stamp)))}:${u.pathname}`,
      );
    }
    const rel = attributeOf(e, 'rel')?.split(/\s+/);
    const href = attributeOf(e, 'href');
    if (
      rel?.includes('next') ||
      (e.tagName === 'a' && href && [origin + archive, archive].includes(href))
    ) {
      if (!href) return problem('missing press continuation');
      pages.add(pageMarker + pressPage(href.startsWith('?') ? page.split('?')[0] + href : href));
    } else if (
      e.tagName === 'a' &&
      href &&
      !rel?.includes('prev') &&
      (href.startsWith('?page=') ||
        href.includes('/presse/?') ||
        /^(weiter|nächste seite|mehr laden)$/iu.test(textOf(e)))
    ) {
      problem('unrecognized press continuation');
    }
  }
  if (!entries.size) problem('missing press announcements');
  return [...entries, ...pages].sort();
};

// Ignore only an identifiable navigation link. In particular a link
// embedded in a municipal instruction is still article content.
const noticeDigest = (html: string) => {
  const elements = main(html);
  const root = elements[0];
  if (!root) return problem('empty notice');
  const navigation = new Set<HtmlElement>();
  const references: string[] = [];
  for (const e of elements) {
    const href = attributeOf(e, 'href');
    const src = attributeOf(e, 'src');
    if (src) references.push(src);
    if (!href) continue;
    if (
      e.tagName === 'a' &&
      [origin + pressPath, pressPath, origin + archive, archive].includes(href)
    ) {
      const label = textOf(e);
      if (
        /^(?:zurück (?:zur presse(?:übersicht)?|zum pressearchiv)|presse|pressearchiv)$/iu.test(
          label,
        ) &&
        e.parentNode &&
        'tagName' in e.parentNode &&
        e.parentNode.tagName === 'nav'
      ) {
        navigation.add(e);
        continue;
      }
      // The live Christmas notice prints the full URL after the hotline.
      // Unlinking that literal text does not change its destination.
      if (label === href && href.startsWith(origin)) continue;
    }
    references.push(href);
  }
  // In the December notice this is inline contact boilerplate. Only
  // the terminal, literal index destination can disappear. Keep every
  // word of the hotline and every link to a specific publication.
  const content = textOf(root, navigation).replace(
    /(Weitere Informationen gibt es bei der Hotline [\d -]+ des Kommunalen Servicebetriebs Koblenz) oder unter https:\/\/servicebetrieb\.koblenz\.de\/presse\/ ?\.$/u,
    '$1.',
  );
  if (!content) return problem('empty notice');
  return digest(JSON.stringify([digest(content), references]));
};

// Archive placement may change. An explicit new publication day, a different
// identity or a changed body must never inherit an earlier decision.
const decisions = new Map(reviewedNotices.map((notice) => [notice.slug, notice]));
export const matchesReview = (slug: string, date: string, hash: string) => {
  const decision = decisions.get(slug);
  return decision?.sha256 === hash && decision.publishedOn === date;
};

export const press: DiscoverySource = {
  id: 'press',
  url: origin + pressPath,
  cadence: 'daily',
  advisory: true,
  // Also upgrade first-page-only Phase 5 projections on a conditional origin.
  unconditional: true,
  parse: pressIndex,
  async inspect(first, read, unresolved = [], previous = []) {
    const review =
      KOBLENZ_HOUSEHOLD_EDITIONS.map((e) => e.announcementsReviewedThrough).toSorted()[0] ?? '';
    const queue = [pressPath],
      pages = new Set<string>(),
      articles = new Map<string, { path: string; date: string }>();
    const pending = new Map<string, string>();
    // Preserve previously pending decisions through disappearance, outages
    // and deployment over the Phase 5 (short hash) format.
    for (const issue of unresolved) {
      const path = issue.match(/human review required (\/presse\/[^ ]+)/)?.[1];
      const slug = path && identity.exec(path)?.[1];
      if (!slug) continue;
      const [, date, hash] = issue.match(/\[(\d{4}-\d{2}-\d{2})\] \(([0-9a-f]{64})\)$/) ?? [];
      if (!date || !hash || !matchesReview(slug, date, hash)) pending.set(slug, issue);
    }
    const issues: string[] = [],
      evidence: string[] = [];
    let incomplete = false;
    if (previous.includes(pageMarker + archive) && !first.includes(pageMarker + archive)) {
      incomplete = true;
      issues.push('previously linked press archive missing');
    }
    for (const page of queue) {
      if (pages.size >= 8 || pages.has(page)) return problem('press pagination cycle or limit');
      pages.add(page);
      const facts =
        page === pressPath ? first : pressIndex(await read(origin + page, 'text/html'), page);
      const before = articles.size;
      for (const fact of facts) {
        if (fact.startsWith(pageMarker)) {
          const next = pressPage(fact.slice(pageMarker.length));
          if (next === archive && queue.includes(next) && page !== archive) continue;
          queue.push(next);
          continue;
        }
        const datePrefix = /^(\d{4}-\d{2}-\d{2}):/.exec(fact)?.[1];
        const path = datePrefix ? fact.slice(11) : fact;
        const slug = identity.exec(path)?.[1];
        if (!slug) return problem('invalid article identity');
        const prior = articles.get(slug);
        if (prior && prior.path !== path) return problem('conflicting press destinations');
        const date = datePrefix ?? decisions.get(slug)?.publishedOn ?? slug.slice(0, 10);
        if (prior && prior.date !== date) return problem('conflicting press publication dates');
        articles.set(slug, { path, date });
      }
      if (articles.size === before) return problem('repeated or empty press page');
    }

    // The cutoff records human progress. It cannot authorize an unknown article
    // dated before it, even on the first crawl after a release.
    const current = [...articles]
      .filter(
        ([slug, { date }]) =>
          date > review ||
          slug.slice(0, 10) > review ||
          pending.has(slug) ||
          decisions.has(slug) ||
          !legacyListings.has(`${date}:${slug}`),
      )
      .sort(([a], [b]) => b.localeCompare(a));
    for (const [slug, { path, date }] of current.slice(0, 64)) {
      try {
        const body = await read(under(path, pressPath).href, 'text/html');
        const hash = noticeDigest(body);
        evidence.push(`${slug} ${hash}`);
        if (matchesReview(slug, date, hash)) pending.delete(slug);
        else pending.set(slug, `human review required ${path} [${date}] (${hash})`);
      } catch {
        incomplete = true;
        issues.push(`verify inaccessible or malformed notice ${path}`);
        if (!pending.has(slug))
          pending.set(slug, `human review required ${path} [${date}] (unverified)`);
      }
    }
    if (current.length > 64) {
      incomplete = true;
      issues.push('press review backlog exceeds per-run limit');
      for (const [slug, { path, date }] of current.slice(64))
        if (!pending.has(slug))
          pending.set(slug, `human review required ${path} [${date}] (unverified)`);
    }
    for (const [slug, issue] of pending)
      issues.push(
        articles.has(slug)
          ? issue
          : `no longer listed: ${issue.replace(/^no longer listed: /, '')}`,
      );
    return { incomplete, matched: [], issues: issues.sort(), evidence };
  },
};
