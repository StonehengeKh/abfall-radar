import { describe, expect, it } from 'vitest';
import { koblenzDiscovery } from './discovery';
import { matchesReview } from './press';
import { legacyListings, reviewedNotices } from './press-history';
import { digest } from './publication';

const press = koblenzDiscovery.find((w) => w.id === 'press');
if (!press) throw Error();
const page = (articles: string[], next = '') =>
  `<main>${articles.map((s) => `<article><a href="/presse/${s}/">item</a></article>`).join('')}${next ? `<a rel="next" href="${next}">more</a>` : ''}</main>`;
const one = '2028-07-12-news',
  two = '2028-07-09-route',
  three = '2028-07-13-update';
const continuation = '/presse/?page=2';
describe('press evidence', () => {
  it('pins all twelve owner decisions including the three distinct publication and URL days', async () => {
    // Computed from the authenticated owner table, independently of discovery.
    const records = reviewedNotices.map((r) => [r.publishedOn, r.slug, r.sha256, r.decision]);
    expect(digest(JSON.stringify(records))).toBe(
      '9b56baac4f89d57809ad0055b83c1df4d4687b76f241d92e7ed7d18cc8d67a9f',
    );
    expect(new Set(reviewedNotices.map((r) => r.slug)).size).toBe(12);
    for (const { slug, publishedOn, sha256 } of reviewedNotices) {
      expect(matchesReview(slug, publishedOn, sha256)).toBe(true);
      expect(matchesReview(slug, publishedOn, sha256.slice(0, 12))).toBe(false);
      expect(matchesReview(slug, '2026-12-20', sha256)).toBe(false);
      expect(matchesReview(`${slug}-new`, publishedOn, sha256)).toBe(false);
    }
    const previous = reviewedNotices.map(
      (r) => `human review required /presse/${r.slug}/ [${r.publishedOn}] (${r.sha256})`,
    );
    expect(digest(JSON.stringify([...legacyListings]))).toBe(
      'b77d451b5b03f079179232aff06ab79b575ec5c95add734fd08bc27a90c49c96',
    );
    const history = [...legacyListings].map((row) => `${row.replace(':', ':/presse/')}/`);
    const cleared = await press.inspect(
      history,
      async () => {
        throw Error('unexpected read');
      },
      previous,
    );
    expect(cleared.incomplete).toBe(false);
    expect(cleared.issues).toEqual([]);
    const altered = await press.inspect(
      press.parse(page(reviewedNotices.map((r) => r.slug))),
      async () => '<main>Collection cancelled</main>',
      previous,
    );
    expect(altered.evidence).toHaveLength(12);
    expect(altered.issues).toHaveLength(12);
    for (const r of reviewedNotices) {
      expect(altered.issues).toContainEqual(
        expect.stringContaining(`/${r.slug}/ [${r.publishedOn}]`),
      );
      expect(altered.issues.join()).not.toContain(r.sha256);
    }
    const vanished = await press.inspect(
      history,
      async () => '<main>Unused</main>',
      altered.issues,
    );
    expect(vanished.issues).toEqual(altered.issues.map((s) => `no longer listed: ${s}`));
  });

  it('does not silently clear a new historical identity on a cold start or in the archive', async () => {
    const insertions = [
      '2026-12-19-added',
      '2026-10-04-backdated',
      '2025-08-03-previously-unknown',
    ];
    const first = press.parse(page(insertions.slice(0, 2), '/presse/pressearchiv/'));
    const inspect = (prior: string[], previous: string[]) =>
      press.inspect(
        first,
        async (url) =>
          url.endsWith('/pressearchiv/')
            ? page(['pressearchiv/pressemeldungen-2025/2025-08-03-previously-unknown'])
            : '<main>Collection moved</main>',
        prior,
        previous,
      );
    const found = await inspect([], []);
    expect(found.incomplete).toBe(false);
    expect(found.issues).toHaveLength(3);
    for (const slug of insertions) expect(found.issues.join()).toContain(slug);
    expect(await inspect(found.issues, first)).toEqual(found);
  });

  it('does not use legacy membership to clear pending evidence or a changed listing day', async () => {
    const slug = '2026-08-28-dessauer-strasse';
    const prior = [`human review required /presse/${slug}/ [2026-08-28] (unverified)`];
    const read = async () => '<main>Changed</main>';
    expect((await press.inspect(press.parse(page([slug])), read, prior)).issues).toHaveLength(1);
    const shifted = await press.inspect([`2026-08-29:/presse/${slug}/`], read);
    expect(shifted.issues[0]).toContain(`/${slug}/ [2026-08-29]`);
  });

  it('rejects conflicting dates even if one card matches an approved publication', async () => {
    const path = '/presse/2026-10-08-internationaler-tag-der-reparatur/';
    const cards = ['2026-10-07', '2026-10-08'].map((day) => `${day}:${path}`);
    await expect(press.inspect(cards, async () => '<main>news</main>')).rejects.toThrow(
      'conflicting press publication dates',
    );
  });

  it('walks linked pages once, retains unresolved decisions and fingerprints changed content', async () => {
    const calls: string[] = [];
    const inspect = (slugs: string[], body: string, prior: string[] = []) =>
      press.inspect(
        press.parse(page(slugs, continuation)),
        async (url) => {
          calls.push(url);
          if (url.endsWith(continuation)) return page([one, two]);
          return `<main>${url.endsWith(`${one}/`) ? body : 'original'}</main>`;
        },
        prior,
      );
    const first = await inspect([three, one, one], 'original');
    expect(first.issues).toHaveLength(3);
    expect(calls).toHaveLength(4);
    expect(await inspect([one, three], 'original', first.issues)).toEqual(first);
    const changed = await inspect([one, three], 'edited', first.issues);
    expect(changed.evidence).not.toEqual(first.evidence);
    expect(changed.issues.filter((i) => !first.issues.includes(i))).toHaveLength(1);
    const missing = await press.inspect(
      press.parse(page([two])),
      async () => '<main>original</main>',
      changed.issues,
    );
    expect(missing.issues.filter((i) => i.startsWith('no longer listed'))).toHaveLength(2);
    expect(missing.issues.join()).toContain(three);
    expect(await inspect([three, one], 'edited', missing.issues)).toEqual(changed);
  });
  it('uses the Berlin listing date as well as an old slug and retains a vanished item', async () => {
    const stamp = Date.parse('2026-09-23T22:15Z');
    const old = '2025-09-20-old';
    const dated = page([old]).replace('<article>', `<article data-date="${stamp}">`);
    const read = async () => '<main>new</main>';
    const r = await press.inspect(press.parse(dated), read);
    expect(r.issues[0]).toContain('/presse/2025-09-20-old/ [2026-09-24]');
    const gone = await press.inspect(press.parse(page([two])), read, r.issues);
    expect(gone.issues.join()).toContain(old);
    expect(() => press.parse(dated.replace(String(stamp), 'bad'))).toThrow();
  });
  it('follows the municipal archive and preserves identity when a notice moves there', async () => {
    const root = page([one]).replace(
      '</main>',
      '<a href="/presse/pressearchiv/">Archive</a></main>',
    );
    const r = await press.inspect(press.parse(root), async (url) =>
      url.endsWith('/pressearchiv/')
        ? page([two]).replace('/presse/', '/presse/pressearchiv/pressemeldungen-2028/')
        : '<main>news</main>',
    );
    expect(r.issues).toHaveLength(2);
    expect(r.issues.join()).toContain(two);
    const lost = await press.inspect(
      press.parse(page([one])),
      async () => '<main>news</main>',
      r.issues,
      press.parse(root),
    );
    expect(lost.incomplete).toBe(true);
    expect(lost.issues.join()).toContain(two);
  });
  it('rejects repeated, circular, foreign, truncated and unbounded continuations', async () => {
    const root = press.parse(page([one], continuation));
    for (const html of [
      page([one]),
      page([two], continuation),
      page([]),
      page([two], 'https://invalid.test/presse/'),
    ])
      await expect(press.inspect(root, async () => html)).rejects.toThrow();
    let calls = 0;
    await expect(
      press.inspect(root, async () => page([two + ++calls], `/presse/?page=${calls + 2}`)),
    ).rejects.toThrow();
    expect(calls).toBe(7);
  });
});

// Navigation metadata in the operator's deferred icon grid. No article
// inside this subtree is publication evidence.
const tile = `<div data-nosnippet="true" id="unprocessed-components-ccldg-51a6b0cb-c740-43db-9b6c-da7842a54db1" style="display:none">
<div id="component-rwscsp" class="dynamic-grid-component id-component-rwscsp"><div class="component component-tile-icon"><div data-tile-component="icon-tile">
<div class="ccldg__icon-wrapper  "><a class="ccldg__icon layout-classic" href="https://servicebetrieb.koblenz.de/presse/pressearchiv/">Archiv</a></div>
</div></div></div><article><a href="/presse/2028-07-14-hidden/">hidden</a></article></div>`;
it('traverses the deferred archive, resumes after a failure and notices lost navigation', async () => {
  const root = page([one]).replace('</main>', `${tile}</main>`);
  const facts = press.parse(root);
  const archive = '/presse/pressearchiv/';
  expect(facts).toEqual([`/presse/${one}/`, `page:${archive}`]);
  const calls: string[] = [];
  const read = async (url: string) => {
    calls.push(new URL(url).pathname);
    return url.endsWith(archive)
      ? page(['2026-08-28-dessauer-strasse', 'pressearchiv/2026-09-24-archived'], continuation)
      : url.endsWith(continuation)
        ? page([two, one])
        : '<main>news</main>';
  };
  await expect(
    press.inspect(facts, async () => {
      throw Error('offline');
    }),
  ).rejects.toThrow('offline');
  const result = await press.inspect(facts, read);
  expect(calls).toEqual([
    archive,
    '/presse/',
    `/presse/${one}/`,
    `/presse/${two}/`,
    `${archive}2026-09-24-archived/`,
  ]);
  expect(result.issues).toHaveLength(3);
  expect(result.incomplete).toBe(false);
  expect(
    (await press.inspect(press.parse(page([one])), read, result.issues, facts)).incomplete,
  ).toBe(true);
  for (const hidden of [
    `<template>${tile}</template>`,
    tile.replace('icon-tile', 'article'),
    tile.replace('servicebetrieb.koblenz.de', 'other.invalid'),
    tile.replace('unprocessed-components', 'hidden'),
  ])
    expect(press.parse(root.replace(tile, hidden))).toEqual([`/presse/${one}/`]);
});

it('keeps substantive evidence stable across a move from the index to the archive', async () => {
  const hash = async (html: string, archived = false, slug = one) => {
    const p = (archived ? 'pressearchiv/' : '') + slug;
    const result = await press.inspect(press.parse(page([p])), async () => `<main>${html}</main>`);
    expect(result.incomplete).toBe(false);
    return result.evidence;
  };
  const content =
    '<h1>Collection</h1><p>Pickup on 21 December.</p><a href="/schedule.pdf">Schedule</a>';
  const hotline =
    'Weitere Informationen gibt es bei der Hotline 0261 129-4545 des Kommunalen Servicebetriebs Koblenz';
  const index = 'https://servicebetrieb.koblenz.de/presse/';
  const live = `${content}<p>${hotline} oder unter <a href="${index}">${index}</a>.</p>`;
  expect(await hash(live)).toEqual(await hash(`${content}<p>${hotline}.</p>`, true));
  expect(await hash(live)).not.toEqual(await hash(live.replace('4545', '4546'), true));
  expect(await hash(live)).not.toEqual(await hash(live.replace(index, `${index}warning/`), true));
  const original = await hash(
    `${content}<nav><a href="https://servicebetrieb.koblenz.de/presse/">Presse</a></nav>`,
  );
  expect(
    await hash(`<section>${content.replace('Pickup', '<strong>Pickup</strong>')}</section>`, true),
  ).toEqual(original);
  for (const changed of [
    content.replace('21', '23'),
    `${content}<p>Cancelled</p>`,
    `${content}<p>Except Friday</p>`,
    content.replace('schedule.pdf', 'changes.pdf'),
    `${content}<a href="/presse/">New condition</a>`,
  ]) {
    expect(await hash(changed, true)).not.toEqual(original);
  }
  expect(await hash(content, true, two)).not.toEqual(original);
});
