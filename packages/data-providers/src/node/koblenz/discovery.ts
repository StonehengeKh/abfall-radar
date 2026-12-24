import { createHash } from 'node:crypto';
import type { ServiceAreaSource } from '../../source';
import {
  catalogueKey,
  DiscoveryProblem,
  type DiscoverySource,
  type ReadDocument,
} from '../discovery';
import {
  attributeOf,
  type HtmlElement,
  isHiddenElement,
  parseHtmlDocument,
} from '../html/document';
import {
  KOBLENZ_HOUSEHOLD_EDITIONS,
  KOBLENZ_SCHEDULE_PAGE_URL,
  KOBLENZ_TRANSITION_NOTICE_URL,
} from './household-rules';
import { KOBLENZ_LANDING_PAGE_URL, koblenzServiceAreas } from './manifest';

const origin = new URL(KOBLENZ_LANDING_PAGE_URL).origin;
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const problem = (reason: string): never => {
  throw new DiscoveryProblem(reason);
};
const under = (raw: string, path: string) => {
  let url: URL;
  try {
    url = new URL(raw, origin);
  } catch {
    return problem('malformed municipal URL');
  }
  if (
    url.origin !== origin ||
    url.username ||
    url.password ||
    url.hash ||
    !url.pathname.startsWith(path) ||
    url.href.length > 2048
  )
    return problem('unexpected municipal destination');
  return url;
};
const visible = (e: HtmlElement) =>
  !isHiddenElement(e) && !['script', 'style', 'template', 'noscript'].includes(e.tagName);
const main = (html: string) => {
  const elements: HtmlElement[] = [];
  const stack = [...parseHtmlDocument(html).childNodes]
    .reverse()
    .map((node) => ({ node, inside: false, depth: 0 }));
  let sections = 0;
  while (stack.length) {
    const entry = stack.pop();
    if (!entry || !('tagName' in entry.node) || !visible(entry.node)) continue;
    if (entry.depth > 100 || elements.length > 30000) problem('complex publication layout');
    const root = entry.node.tagName === 'main';
    if (root) sections++;
    const inside = entry.inside || root;
    if (inside) elements.push(entry.node);
    for (const child of entry.node.childNodes.toReversed())
      stack.push({ node: child, inside, depth: entry.depth + 1 });
  }
  if (sections !== 1) problem('unknown publication layout');
  return elements;
};
const textOf = (el: HtmlElement): string =>
  el.childNodes
    .map((n) => ('value' in n ? n.value : 'tagName' in n && visible(n) ? textOf(n) : ''))
    .join(' ')
    .replace(/\s+/gu, ' ')
    .trim();
const signature = (html: string) => {
  const body = main(html)[0];
  if (!body) return problem('empty document');
  const value = textOf(body);
  return value ? digest(value) : problem('empty publication');
};
const bounded = (s: string | null, max: number) => {
  const n = Number(s);
  return n > 0 && Number.isSafeInteger(n) && n <= max ? n : problem('invalid listing size');
};
const listingPage = (raw: string, id: string) => {
  const url = under(raw, '/abfallwirtschaft/entsorgungstermine-digital/');
  if (
    url.pathname !== new URL('downloadItems.json', KOBLENZ_LANDING_PAGE_URL).pathname ||
    !/^[a-zA-Z0-9-]+$/.test(id) ||
    url.searchParams.get('id') !== id ||
    [...url.searchParams.keys()].some(
      (k) => !['i4xpath', 'h', 'h_', 'id'].includes(k) || url.searchParams.getAll(k).length !== 1,
    )
  )
    problem('unexpected download component');
  return url;
};

export const catalogueSections = (html: string) => {
  const facts: string[] = [];
  let year = '';
  const seen = new Set<string>();
  for (const e of main(html)) {
    if (e.tagName === 'h2') {
      const title = textOf(e);
      if (/^\d{4}$/.test(title)) {
        if (year || seen.has(title)) problem('ambiguous annual section');
        year = title;
      } else if (year && title !== 'Downloads') problem('unrecognized annual heading');
    }
    if (e.tagName !== 'filterable-downloads') continue;
    const attr = (name: string) => attributeOf(e, name) ?? '';
    const id = attr('component-id'),
      block = attr('paged-block-id');
    if (!year || !/^[-a-zA-Z0-9]+$/.test(block) || seen.has(id))
      problem('ambiguous download component');
    const url = listingPage(attr('pseudofile-url'), id);
    const count = bounded(attr(':initial-total-count'), 500),
      limit = bounded(attr(':items-per-page'), 100);
    if (Math.ceil(count / limit) > 32 || facts.length >= 8) problem('listing exceeds budget');
    facts.push([year, id, block, count, limit, url.href].join('|'));
    seen.add(year);
    seen.add(id);
    year = '';
  }
  if (year || !facts.length) problem('missing annual listing');
  return facts;
};

const label = (s: string) => s.toLowerCase().replaceAll('ß', 'ss').replace(/\s+/gu, '');
const areaLabel = (name: string) =>
  label(name === 'Industriegebiet Rheinhafen' ? 'Industriegebiet' : name);
const object = (o: unknown): o is Record<string, unknown> =>
  !!o && typeof o === 'object' && !Array.isArray(o);
const itemsOf = async (fact: string, read: ReadDocument) => {
  const [year = '', id = '', block = '', total, size, raw = '', ...extra] = fact.split('|');
  const count = bounded(total ?? null, 500),
    limit = bounded(size ?? null, 100);
  if (
    !/^\d{4}$/.test(year) ||
    !/^[-a-zA-Z0-9]+$/.test(block) ||
    extra.length ||
    Math.ceil(count / limit) > 32
  )
    problem('invalid listing projection');
  const url = listingPage(raw, id);
  const items: unknown[] = [];
  for (let page = 1; items.length < count; page++) {
    url.searchParams.set('page', String(page));
    url.searchParams.set('limit', String(limit));
    url.searchParams.set('pagedBlockID', block);
    const doc = await read(url.href, 'application/json');
    let body: unknown;
    try {
      body = JSON.parse(doc);
    } catch {
      return problem('invalid listing JSON');
    }
    if (
      !object(body) ||
      body.id !== id ||
      body.totalCount !== count ||
      !Array.isArray(body.downloadItems) ||
      body.downloadItems.length !== Math.min(limit, count - items.length)
    )
      return problem('incomplete or inconsistent listing');
    items.push(...body.downloadItems);
  }
  return { year, items };
};

export const calendarDiscovery = (
  areas: readonly ServiceAreaSource[] = koblenzServiceAreas,
): DiscoverySource => ({
  id: 'digital',
  url: KOBLENZ_LANDING_PAGE_URL,
  catalogue: true,
  cadence: 'discovery',
  parse: catalogueSections,
  inspect: async (facts, read) => {
    const expected = areas.flatMap((a) => a.editions);
    const byUrl = new Map<string, typeof expected>();
    for (const entry of expected) {
      const rows = byUrl.get(entry.calendarUrl) ?? [];
      rows.push(entry);
      byUrl.set(entry.calendarUrl, rows);
    }
    const block = (url: string) => {
      for (const e of byUrl.get(url) ?? []) conflicts.add(catalogueKey(e));
    };
    const issues = new Set<string>(),
      matched = new Set<string>(),
      conflicts = new Set<string>(),
      seen = new Set<string>(),
      ambiguous = new Set<string>();
    const evidence: string[] = [];
    if (!facts.length || facts.length > 8) problem('inconsistent annual catalogue');
    let incomplete: unknown;
    let pages = 0,
      complete = 0;
    for (const fact of facts) {
      // Keep other annual components independent. Never admit a partial
      // listing as proof that an identity is unique within its edition.
      let section: Awaited<ReturnType<typeof itemsOf>>;
      try {
        section = await itemsOf(fact, async (u, m) => {
          if (++pages > 64) throw new DiscoveryProblem('catalogue request budget exceeded');
          return read(u, m);
        });
      } catch (error) {
        incomplete = error;
        issues.add(`incomplete annual listing ${fact.slice(0, 4)}`);
        continue;
      }
      complete++;
      const { year, items } = section;
      for (const item of items) {
        if (
          !object(item) ||
          typeof item.downloadHref !== 'string' ||
          typeof item.title !== 'string' ||
          item.fileType !== 'ics'
        ) {
          if (object(item) && typeof item.downloadHref === 'string') {
            const url = under(item.downloadHref, new URL(KOBLENZ_LANDING_PAGE_URL).pathname);
            url.searchParams.delete('cid');
            block(url.href);
          }
          issues.add(`unsupported listing entry in ${year}`);
          continue;
        }
        const url = under(item.downloadHref, new URL(KOBLENZ_LANDING_PAGE_URL).pathname);
        url.searchParams.delete('cid');
        const path = url.href;
        const candidates = byUrl.get(path) ?? [];
        const allowed = candidates.filter((e) => e.validFrom.slice(0, 4) === year);
        const entry = allowed.length === 1 ? allowed[0] : undefined;
        for (const e of candidates) if (e !== entry) conflicts.add(catalogueKey(e));
        const name = /^(.+?)_(?:Entsorgungstermine digital_)?(\d{4})(?:\.ics)?$/iu.exec(
          item.title.trim(),
        );
        const key = `${year}/${label(name?.[1] ?? '')}`;
        evidence.push(digest(JSON.stringify([year, path, item.title])));
        if (seen.has(path) || seen.has(key)) {
          issues.add(`duplicate download in ${year}: ${url.pathname}`);
          ambiguous.add(key);
          block(path);
          seen.add(path);
          continue;
        }
        seen.add(path);
        seen.add(key);
        if (!entry) {
          ambiguous.add(key);
          issues.add(`review new location or edition ${year}: ${url.pathname}`);
          continue;
        }
        if (!name || name[2] !== year || areaLabel(entry.areaName) !== label(name[1] ?? '')) {
          block(path);
          ambiguous.add(key);
          issues.add(`ambiguous identity ${entry.serviceAreaId} ${entry.editionId}`);
          continue;
        }
        matched.add(catalogueKey(entry));
      }
    }
    if (!complete) throw incomplete;
    for (const e of expected) {
      const path = catalogueKey(e);
      if (ambiguous.has(`${e.validFrom.slice(0, 4)}/${areaLabel(e.areaName)}`)) conflicts.add(path);
      if (conflicts.has(path)) matched.delete(path);
      if (!matched.has(path)) issues.add(`missing or ambiguous ${e.serviceAreaId} ${e.editionId}`);
    }
    return {
      incomplete: !!incomplete,
      matched: [...matched].sort(),
      conflicts: [...conflicts].sort(),
      issues: [...issues].sort(),
      evidence: evidence.sort(),
    };
  },
});

const pressPath = '/presse/';
const press: DiscoverySource = {
  id: 'press',
  url: origin + pressPath,
  cadence: 'daily',
  parse(html) {
    const entries = new Set<string>();
    for (const el of main(html).filter((e) => e.tagName === 'article')) {
      const links = new Set<string>();
      for (const a of el.childNodes) {
        if ('tagName' in a && a.tagName === 'a') links.add(attributeOf(a, 'href') ?? '');
      }
      const link = links.values().next().value;
      if (!link || links.size !== 1) return problem('unknown press article layout');
      const u = under(link, pressPath);
      if (!/^\/presse\/\d{4}-\d{2}-\d{2}-[^/]+\/$/.test(u.pathname))
        problem('unknown press article identity');
      if (entries.has(u.pathname)) problem('duplicate press article');
      entries.add(u.pathname);
    }
    if (entries.size === 0) problem('missing press announcements');
    return [...entries].sort().reverse();
  },
  async inspect(paths, read) {
    const review =
      KOBLENZ_HOUSEHOLD_EDITIONS.map((e) => e.announcementsReviewedThrough).toSorted()[0] ?? '';
    const pending = paths.filter((p) => p.slice(8, 18) > review);
    const evidence: string[] = [],
      issues: string[] = [];
    let incomplete = false;
    for (const path of pending.slice(0, 32)) {
      const u = under(path, pressPath);
      let hash: string;
      try {
        hash = signature(await read(u.href, 'text/html'));
      } catch {
        incomplete = true;
        issues.push(`verify inaccessible or malformed notice ${u.pathname}`);
        continue;
      }
      issues.push(`human review required ${u.pathname} (${hash.slice(0, 12)})`);
      evidence.push(hash);
    }
    if (pending.length > 32) issues.push('press review backlog exceeds per-run limit');
    return { incomplete, matched: [], issues, evidence };
  },
};
const guide: DiscoverySource = {
  id: 'guides',
  url: `${origin}/abfallwirtschaft/abfallratgeber/`,
  cadence: 'discovery',
  parse(html) {
    const links = main(html).flatMap((e) => {
      if (e.tagName !== 'a') return [];
      const href = attributeOf(e, 'href');
      if (!href) return [];
      const u = under(href, '/');
      if (!u.pathname.endsWith('.pdf')) return problem('unrecognized guide format');
      return [u.pathname + u.search];
    });
    if (new Set(links).size !== links.length) problem('duplicate guide');
    if (!links.length) problem('missing annual guides');
    return links.sort();
  },
  async inspect(entries) {
    const known = [
      '/bilder/abfallratgeber/2027-ksk-abfallratgeber-ai.pdf',
      '/downloads/broschueren/ksk-abfallratgeber-26-ai.pdf',
    ];
    const links = entries.map((e) => new URL(e, origin).pathname);
    return {
      matched: [],
      issues: [
        ...links.filter((l) => !known.includes(l)),
        ...known.filter((l) => !links.includes(l)),
      ].map((l) => `guide listing changed: ${l}`),
      evidence: [...entries],
    };
  },
};
const rules: DiscoverySource = {
  id: 'rule-index',
  url: KOBLENZ_SCHEDULE_PAGE_URL,
  cadence: 'daily',
  unconditional: true,
  parse(html) {
    const facts: string[] = [];
    for (const node of main(html)) {
      if (node.tagName === 'h2' && /^\d{4}$/.test(textOf(node))) facts.push(textOf(node));
      if (node.tagName === 'a') {
        const href = attributeOf(node, 'href');
        if (href) {
          const u = under(href, '/');
          if (!u.pathname.endsWith('/')) facts.push(u.pathname);
        }
      }
    }
    if (!facts.length) problem('unknown rule listing');
    return facts.sort();
  },
  async inspect(entries) {
    const expected = KOBLENZ_HOUSEHOLD_EDITIONS.flatMap((e) => [
      String(e.weekYear),
      new URL(e.source.replacementsSourceUrl).pathname,
    ]).sort();
    const changed = entries.length !== expected.length || entries.some((e, i) => expected[i] !== e);
    return {
      matched: [],
      issues: changed ? [`review rule sections and replacement links: ${entries.join(', ')}`] : [],
      evidence: [...entries],
    };
  },
};
const transition: DiscoverySource = {
  id: 'transition',
  url: KOBLENZ_TRANSITION_NOTICE_URL,
  cadence: 'daily',
  parse: (html) => [signature(html)],
  async inspect(entries) {
    return {
      matched: [],
      issues:
        entries[0] === '3377037e9eb07ff8a3d8167ec81194188d92c7ceaf2ff9663020aaae2edee853'
          ? []
          : ['review changed transition notice'],
      evidence: [...entries],
    };
  },
};
export const koblenzDiscovery = [calendarDiscovery(), guide, transition, rules, press];
