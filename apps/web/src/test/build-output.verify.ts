/**
 * The emitted-artifact verifier — the only module that reads a build's output directory.
 *
 * It must run through Turbo (`turbo run test:build-output --filter=@abfall-radar/web`), whose declared
 * dependency builds the web workspace first. It inspects artifacts and builds nothing, and it fails when
 * an expected artifact is absent or empty rather than passing over a missing or stale output directory.
 *
 * **Which artifact, and what it was configured with, are decided by `vitest.build-output.config.ts`** and
 * arrive here as data. Resolving them in the test was the defect: by then Vitest has loaded `.env.test`
 * into the process environment, where the resolver cannot tell it from a genuine external override.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { JSDOM, requestInterceptor } from 'jsdom';
import postcss from 'postcss';
import { describe, expect, inject, it } from 'vitest';
import { API_V1_PREFIX, parseApiBaseUrl } from '@abfall-radar/api-client';
import { API_BASE_URL_ENV_KEY, readApiBaseUrl } from '@/src/config/api-base-url';
import { cities, KOBLENZ_CITY } from '@/src/test/fixtures';
import {
  type BlockedAttempt,
  blockXmlHttpRequest,
  withBlockedSockets,
} from '@/src/test/offline-window';
import {
  decodeCssEscapes,
  type Occurrence,
  REQUIRED_VIEWPORT,
  readDocumentFoundation,
  type ScanResult,
  scanCss,
  scanHtml,
  scanJavaScript,
} from '@/src/test/build-output-scanner';

declare module 'vitest' {
  interface ProvidedContext {
    readonly artifact: {
      /** The mode whose configuration this artifact was built with. */
      readonly mode: string;
      readonly distDir: string;
      /** The raw configured value, or `null` when nothing configured one. Never conflated. */
      readonly configured: string | null;
    };
  }
}

const ARTIFACT = inject('artifact');
// `__dirname` rather than `import.meta.url`: under jsdom the latter is not a `file:` URL.
const WEB_ROOT = resolve(__dirname, '../..');
const DIST = isAbsolute(ARTIFACT.distDir) ? ARTIFACT.distDir : resolve(WEB_ROOT, ARTIFACT.distDir);

const listFiles = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);

    return entry.isDirectory() ? listFiles(path) : [path];
  });

const readNonEmpty = (path: string): string => {
  expect(existsSync(path), `expected emitted file ${relative(DIST, path)}`).toBe(true);
  const text = readFileSync(path, 'utf8');
  expect(text.length, `emitted file ${relative(DIST, path)} is empty`).toBeGreaterThan(0);

  return text;
};

const describeOccurrence = (occurrence: Occurrence): string =>
  `${occurrence.file} ${occurrence.locator} (${occurrence.context}): ${occurrence.value}`;

/** Generated selectors, decoded, so an escaped arbitrary-value class compares as written in source. */
const generatedSelectors = (css: string): Set<string> => {
  const selectors = new Set<string>();

  postcss.parse(css).walkRules((rule) => {
    const decoded = decodeCssEscapes(rule.selector);

    if (decoded !== undefined) {
      selectors.add(decoded);
    }
  });

  return selectors;
};

const hasClass = (selectors: ReadonlySet<string>, className: string): boolean =>
  [...selectors].some((selector) =>
    selector.split(/[\s,>+~]+/).some((part) => part.startsWith(`.${className}`)),
  );

/**
 * The one origin this build was configured to contact.
 *
 * The raw value is resolved by the runner's configuration — the same contract, mode and env directory the
 * build used — and handed here as data. What this function does is **judge** it, through the shared
 * `parseApiBaseUrl` rather than the build's own copy of the rules: the audit is a check *on* the build,
 * and asking the thing being checked what it considers correct would make a semantic omission invisible.
 *
 * An invalid value is a hard failure, not `undefined`. Treating it as "nothing configured" turned a
 * misconfigured audit into an empty allowlist that quietly passed.
 */
const sanctionedOrigin = (): string | undefined => {
  const configured = ARTIFACT.configured;

  if (configured === null || configured === '') {
    return undefined;
  }

  const parsed = parseApiBaseUrl(configured);

  expect(
    parsed.ok,
    `${API_BASE_URL_ENV_KEY} is not a usable API origin (${parsed.ok ? '' : parsed.rejection}) for mode ${ARTIFACT.mode}; this audit cannot establish what the artifact may contain`,
  ).toBe(true);

  // Independent of the build-time validator, and consistent with it: `readApiBaseUrl` agrees per the
  // shared contract table, so a divergence is a contract-test failure rather than a silent exemption.
  expect(readApiBaseUrl(configured).kind).toBe('configured');

  return parsed.ok ? parsed.baseUrl.origin : undefined;
};

/** The synthetic page the artifact is served from. Any same-origin request resolves against this. */
const PAGE_ORIGIN = 'https://audited-page.example';

/** How long the shipped application gets to start up before that counts as a failure. */
const STARTUP_DEADLINE_MS = 10_000;

/** The API operation a correctly configured build must perform on startup. */
const EXPECTED_ENDPOINT = `${API_V1_PREFIX}/cities`;

interface ObservedRequest {
  readonly origin: string;
  readonly path: string;
  readonly method: string;
  /** True when the audit answered it from the artifact itself — a script, a stylesheet, the favicon. */
  readonly asset: boolean;
}

interface Observation {
  /**
   * Structural problems found **before** any application code ran. Non-empty means nothing was executed:
   * the document was never constructed and the entry was never evaluated.
   */
  readonly refusedBeforeExecution: readonly string[];
  readonly requests: readonly ObservedRequest[];
  /** Network attempts the window refused outright: any socket, and any `XMLHttpRequest` at all. */
  readonly blocked: readonly BlockedAttempt[];
  readonly mountedText: string;
  readonly presentShellIds: readonly string[];
}

/** Every emitted file, grouped the way the four-category scan consumes them. */
const artifactFiles = () => {
  const files = listFiles(DIST);

  return {
    html: files.filter((file) => extname(file) === '.html'),
    javascript: files.filter((file) => ['.js', '.mjs', '.cjs'].includes(extname(file))),
    css: files.filter((file) => extname(file) === '.css'),
  };
};

/**
 * The static four-category scan over the whole artifact, as occurrence descriptions.
 *
 * Shared, because the behavioural check has to apply the same policy **itself** rather than trusting that
 * Vitest happened to run the scan test first. It did not: the scan correctly rejected an inline URL in the
 * emitted HTML while the behavioural test, a separate `it`, went on to execute that same HTML anyway.
 */
const scanArtifact = (): { readonly unresolved: string[]; readonly violations: string[] } => {
  const options = { apiOrigin: sanctionedOrigin() };
  const { html, javascript, css } = artifactFiles();
  const results: ScanResult[] = [
    ...html.map((file) => scanHtml(readNonEmpty(file), relative(DIST, file), options)),
    ...javascript.map((file) => scanJavaScript(readNonEmpty(file), relative(DIST, file), options)),
    ...css.map((file) => scanCss(readNonEmpty(file), relative(DIST, file), options)),
  ];

  return {
    unresolved: results.flatMap((result) => result.unresolved).map(describeOccurrence),
    violations: results.flatMap((result) => result.violations).map(describeOccurrence),
  };
};

/** The element ids the **source** shell declares. The emitted document has to still provide them. */
const shellElementIds = (): readonly string[] =>
  [...readNonEmpty(join(WEB_ROOT, 'index.html')).matchAll(/\bid="([^"]+)"/g)].map(
    ([, id = '']) => id,
  );

/** The one module script the emitted document names, as a path inside the artifact. */
const entryAsset = (): string => {
  const document = readNonEmpty(join(DIST, 'index.html'));
  const sources = [...document.matchAll(/<script\b[^>]*\btype="module"[^>]*>/g)]
    .map(([tag]) => /\bsrc="([^"]+)"/.exec(tag)?.[1])
    .filter((source): source is string => source !== undefined);

  expect(sources, 'the emitted document must name exactly one module script').toHaveLength(1);

  const [source = ''] = sources;
  const asset = join(DIST, source.replace(/^\//, ''));
  const emittedScripts = artifactFiles().javascript.map((file) => relative(DIST, file));

  // It has to be something this build emitted, not an arbitrary path the document happens to name.
  expect(emittedScripts).toContain(relative(DIST, asset));

  return asset;
};

/**
 * Runs the emitted application and reports what it did.
 *
 * This replaced two weaker checks in turn. A substring search over the emitted JavaScript proved only
 * that a string was present, which a React diagnostic URL or an unrelated literal satisfied. Then a
 * behavioural check on a *synthetic* document proved only that something, somewhere, had called `fetch`
 * on the right origin — so renaming the real mount node still passed, and an entry replaced by a bare
 * `fetch("https://origin")` passed as well. Neither ran the deployed application.
 *
 * What runs here is the artifact: the **emitted** `index.html`, with its own shell and mount node, and
 * the **emitted** entry asset's bytes. jsdom cannot execute `<script type="module">`, so the asset is
 * evaluated as a classic script — which is faithful only because the chunk carries no module syntax, and
 * that is asserted as its own test rather than assumed.
 *
 * **The document is inert.** It is parsed with `runScripts: 'outside-only'`, so no script the artifact
 * contains runs by itself — not an inline `<script>`, not a referenced one. `runScripts: 'dangerously'`
 * executed inline scripts *synchronously during construction*, before any guard could be installed, so an
 * inline synchronous `XMLHttpRequest` in the emitted HTML reached a real listener while the audit was
 * still setting up. The static scan rejected that HTML, but it is a separate test and could not stop this
 * one from executing it. So this check now applies that scan **itself**, before constructing anything, and
 * the only code that ever runs is the named entry asset, evaluated explicitly once the guards are in
 * place. The emitted HTML is used exactly as emitted: nothing is removed from it to make the audit pass.
 *
 * **Nothing reaches the network.** Subresources and `WebSocket` go through the `resources` interceptor,
 * which answers from the artifact or refuses; `window.fetch`, which jsdom does not implement, is given the
 * same policy; `XMLHttpRequest` is refused outright, because a *synchronous* one is reconstructed inside a
 * jsdom worker thread that neither the interceptor nor the socket patch can reach, and the application
 * needs none — it transports everything through `fetch`. Underneath all of it, every outbound socket is
 * blocked and recorded, so the guarantee does not rest on having enumerated the browser APIs correctly.
 * `offline-window.ts` owns both mechanisms and their restoration; a real request escaping this harness is
 * a failing test, not a silent pass.
 */
const runEmittedApplication = async (expectedOrigin: string): Promise<Observation> => {
  const requests: ObservedRequest[] = [];

  // 1. The artifact as emitted: the document, and the one entry it names.
  const document = readNonEmpty(join(DIST, 'index.html'));
  const entry = readNonEmpty(entryAsset());

  /*
   * 2. Validate it before anything can run.
   *
   * The structural checks and the protected-asset scan are applied here, by this check, rather than being
   * assumed to have run in some other `it`. An artifact that fails them is never constructed and never
   * evaluated, so a refusal cannot be preceded by the very execution it was meant to prevent.
   */
  const scanned = scanArtifact();
  const missingShellIds = shellElementIds().filter(
    (id) => !new RegExp(`\\bid="${id}"`).test(document),
  );
  const refusedBeforeExecution = [
    ...scanned.unresolved.map((occurrence) => `unresolved: ${occurrence}`),
    ...scanned.violations.map((occurrence) => `violation: ${occurrence}`),
    ...missingShellIds.map((id) => `the emitted document declares no element with id "${id}"`),
  ];

  if (refusedBeforeExecution.length > 0) {
    return {
      refusedBeforeExecution,
      requests,
      blocked: [],
      mountedText: '',
      presentShellIds: [],
    };
  }

  /** One policy for every request, whichever API issued it. */
  const respond = (rawUrl: string, method: string): Response => {
    const url = new URL(rawUrl, `${PAGE_ORIGIN}/`);
    const verb = method.toUpperCase();
    const record = (asset: boolean): void => {
      requests.push({ origin: url.origin, path: url.pathname, method: verb, asset });
    };

    if (url.origin === PAGE_ORIGIN) {
      const candidate = resolve(DIST, `.${url.pathname}`);

      // Never outside the artifact, whatever the document asks for.
      if ((candidate === DIST || candidate.startsWith(`${DIST}${sep}`)) && existsSync(candidate)) {
        record(true);

        return new Response(readFileSync(candidate), {
          status: 200,
          headers: { 'content-type': url.pathname.endsWith('.css') ? 'text/css' : 'text/plain' },
        });
      }
    }

    record(false);

    if (url.origin === expectedOrigin && url.pathname === EXPECTED_ENDPOINT && verb === 'GET') {
      // A valid response by the client's own contract, so startup cannot be rejected by validation.
      return new Response(JSON.stringify(cities(KOBLENZ_CITY)), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    return new Response('refused by the emitted-artifact audit', { status: 599 });
  };

  return withBlockedSockets(async (blocked) => {
    let dom: JSDOM | undefined;

    try {
      /*
       * 3. The real emitted document, parsed **inert**.
       *
       * `outside-only` gives the window an `eval` while refusing to run anything the document itself
       * carries. Inside the guarded interval, so a constructor failure cannot leave the socket patch
       * behind.
       */
      dom = new JSDOM(document, {
        url: `${PAGE_ORIGIN}/`,
        runScripts: 'outside-only',
        pretendToBeVisual: true,
        resources: {
          interceptors: [requestInterceptor((request) => respond(request.url, request.method))],
        },
      });

      const { window } = dom;

      // 4. Every guard, before a single line of application code exists in this window.
      blockXmlHttpRequest(window as unknown as { XMLHttpRequest: unknown }, blocked);

      // jsdom implements neither, and the shell asks for both while mounting.
      window.matchMedia = ((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      })) as unknown as typeof window.matchMedia;
      window.scrollTo = (() => {}) as unknown as typeof window.scrollTo;
      window.fetch = ((input: unknown, init: { method?: string } | undefined) => {
        const url =
          typeof input === 'string'
            ? input
            : String((input as { url?: unknown })?.url ?? String(input));

        return Promise.resolve(respond(url, init?.method ?? 'GET'));
      }) as unknown as typeof window.fetch;

      /*
       * 5. The only thing that executes: the validated entry asset, evaluated from outside.
       *
       * Appending a `<script>` would do nothing now — that is the point. `window.eval` runs this one
       * checked asset in the window's own scope, and the emitted document's own scripts stay inert.
       */
      window.eval(entry);

      const ids = shellElementIds();
      const mounted = (): string =>
        ids
          .map((id) => window.document.getElementById(id)?.textContent ?? '')
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim();

      const deadline = Date.now() + STARTUP_DEADLINE_MS;

      while (Date.now() < deadline) {
        await new Promise((settle) => setTimeout(settle, 25));

        if (mounted() !== '' && requests.some((request) => !request.asset)) {
          break;
        }
      }

      return {
        refusedBeforeExecution,
        requests,
        blocked,
        mountedText: mounted(),
        presentShellIds: ids.filter((id) => window.document.getElementById(id) !== null),
      };
    } finally {
      try {
        // `dom` is undefined when construction itself failed; closing is best-effort either way.
        dom?.window.close();
      } catch {
        // A cleanup failure must not replace the verification result the caller is about to read.
      }
    }
  });
};

describe('emitted production artifacts', () => {
  expect(
    existsSync(DIST) && statSync(DIST).isDirectory(),
    `the artifact directory ${DIST} must exist`,
  ).toBe(true);

  const files = listFiles(DIST);
  const html = files.filter((file) => extname(file) === '.html');
  const javascript = files.filter((file) => ['.js', '.mjs', '.cjs'].includes(extname(file)));
  const css = files.filter((file) => extname(file) === '.css');
  const svg = files.filter((file) => extname(file) === '.svg');

  it('emits the HTML entry, at least one script, and at least one stylesheet', () => {
    expect(html.map((file) => relative(DIST, file))).toContain('index.html');
    expect(javascript.length).toBeGreaterThan(0);
    expect(css.length).toBeGreaterThan(0);
  });

  /**
   * The favicon is a shipped output like any other: emitted from `src/` through the module graph,
   * hashed, referenced by the emitted HTML, and scanned by the same audit. A copy served verbatim from
   * a public directory would appear here unhashed and unreferenced, which is what these assertions
   * would report.
   */
  describe('the emitted favicon', () => {
    const iconHrefs = (): string[] =>
      [...readNonEmpty(join(DIST, 'index.html')).matchAll(/<link\b[^>]*>/g)]
        .map(([tag]) => tag)
        .filter((tag) => /rel="(?:[^"]*\s)?icon(?:\s[^"]*)?"/.test(tag))
        .map((tag) => /href="([^"]+)"/.exec(tag)?.[1] ?? '');

    it('is referenced exactly once by the emitted HTML, as a hashed asset', () => {
      const hrefs = iconHrefs();

      expect(hrefs).toHaveLength(1);
      // Vite rewrote the source path, so this is the emitted artifact rather than a copied file.
      expect(hrefs[0]).toMatch(/^\/assets\/favicon-[A-Za-z0-9_-]+\.svg$/);
      expect(hrefs[0]).not.toBe('/src/assets/favicon.svg');
    });

    it('resolves to an emitted file that exists and is not empty', () => {
      const [href = ''] = iconHrefs();
      const emitted = join(DIST, href.replace(/^\//, ''));

      expect(svg.map((file) => relative(DIST, file))).toContain(relative(DIST, emitted));
      expect(readNonEmpty(emitted).length).toBeGreaterThan(0);
    });

    /*
     * Audited here rather than through `scanHtml`: AR-005 defines the four-category scan over the
     * emitted HTML, JavaScript and CSS, and a standalone SVG has to declare its namespace to render at
     * all. So the asset is held to an exact allow-list instead — the namespace name and nothing else —
     * which is stricter than the general scan rather than an exemption from it.
     */
    it('ships the brand mark, with the namespace name as its only absolute URL', () => {
      const [href = ''] = iconHrefs();
      const emitted = readNonEmpty(join(DIST, href.replace(/^\//, '')));

      expect(emitted).toContain('#b7ef79');
      expect(emitted).toContain('#0c1110');
      expect(emitted).not.toMatch(/<script|<style|@import|<image\b|xlink:href|url\(/i);
      expect([...emitted.matchAll(/https?:\/\/[^"'\s>]+/g)].map(([url]) => url)).toEqual([
        'http://www.w3.org/2000/svg',
      ]);
    });

    it('emits no unreferenced or unhashed image beside it', () => {
      const [href = ''] = iconHrefs();

      // Exactly one SVG in the build, and it is the one the HTML names: nothing was copied verbatim.
      expect(svg.map((file) => `/${relative(DIST, file)}`)).toEqual([href]);
    });
  });

  it('contains no absolute HTTP(S) occurrence outside the sanctioned categories', () => {
    /*
     * A configured deployment build carries exactly one network destination on purpose: the API origin
     * this build was told to talk to. It is sanctioned by **exact equality** with the normalized value,
     * read from the same variable the build read, so the audit and the artifact cannot disagree. An
     * unconfigured build sanctions nothing, and no prefix, domain or substring is ever exempted.
     */
    /*
     * Derived through the **shared parser**, not through the build's own copy of the rules. The audit is
     * a check *on* the build; asking the thing being checked what it considers correct would make a
     * semantic omission invisible, because the same mistake would be made on both sides.
     */
    const scanned = scanArtifact();

    expect(scanned.unresolved).toEqual([]);
    expect(scanned.violations).toEqual([]);
  });

  /**
   * The other half of the same question: does the deployed application actually **work**?
   *
   * The scan above establishes that the artifact contains no origin it was not told to contain. That is a
   * statement about bytes. These are statements about the running application, because every weaker proxy
   * was satisfiable without one: a substring match accepted a React diagnostic URL, and a fetch observed
   * in a synthetic document accepted both a renamed mount node and an entry replaced by a bare `fetch`.
   */
  describe('the emitted application, run', () => {
    it('emits a document that still provides the shell’s own elements', () => {
      const ids = shellElementIds();

      expect(ids.length, 'the source shell must declare at least one element').toBeGreaterThan(0);

      const emitted = readNonEmpty(join(DIST, 'index.html'));

      expect(
        ids.filter((id) => !new RegExp(`\\bid="${id}"`).test(emitted)),
        'the emitted document is missing an element the application mounts into',
      ).toEqual([]);
    });

    it('emits an entry chunk with no module syntax, so running it as a script is faithful', () => {
      /*
       * The harness evaluates the entry as a classic script, because jsdom cannot execute
       * `<script type="module">`. That is only equivalent while the chunk is self-contained. Asserted
       * rather than assumed: a future chunking change fails here instead of silently weakening the audit.
       */
      expect(readNonEmpty(entryAsset())).not.toMatch(/(^|[;}\s])(import\s|export\s|import\()/);
    });

    it('starts up, requests exactly its configured API endpoint, and renders what it was told', async () => {
      const expected = sanctionedOrigin() ?? PAGE_ORIGIN;
      const observed = await runEmittedApplication(expected);

      /*
       * Validation first. If this is non-empty the artifact was refused *before* anything ran, which is
       * the only ordering in which a refusal means something.
       */
      expect(
        observed.refusedBeforeExecution,
        'the artifact failed validation, so no application code was executed',
      ).toEqual([]);

      // Nothing escaped the harness. Asserted next: everything below is meaningless otherwise.
      expect(
        observed.blocked,
        'the artifact attempted a network connection the audit does not control',
      ).toEqual([]);

      expect(
        observed.presentShellIds,
        'the shell’s elements were not in the running document',
      ).toEqual(shellElementIds());

      // The application mounted and put something on screen.
      expect(
        observed.mountedText,
        'the application rendered nothing into the emitted shell',
      ).not.toBe('');

      /*
       * Exactly one non-asset request, and it is the startup operation on the configured origin.
       *
       * "Non-asset" is what the audit itself served from the artifact, not a guess from the origin: an
       * unconfigured build legitimately calls its own page origin, so origin alone cannot separate the
       * application's API traffic from the document's own scripts and stylesheets. Anything else the
       * artifact asks for — another endpoint, another host, an `XMLHttpRequest` to the right origin's
       * root — lands in this list and fails here.
       */
      const api = observed.requests.filter((request) => !request.asset);

      expect(api, 'the application did not perform exactly its startup API request').toEqual([
        { origin: expected, path: EXPECTED_ENDPOINT, method: 'GET', asset: false },
      ]);

      // The controlled response reached the user interface.
      expect(
        observed.mountedText,
        'the city from the controlled API response is not visible in the rendered application',
      ).toContain(KOBLENZ_CITY.name);
    });
  });

  it('keeps the German document language and exactly one unrestricted mobile viewport', () => {
    const foundation = readDocumentFoundation(readNonEmpty(join(DIST, 'index.html')));

    expect(foundation.lang).toBe('de');
    expect(foundation.viewportContents).toEqual([REQUIRED_VIEWPORT]);
  });

  describe('Tailwind content discovery', () => {
    const selectors = (): Set<string> => {
      const all = new Set<string>();

      for (const file of css) {
        for (const selector of generatedSelectors(readNonEmpty(file))) {
          all.add(selector);
        }
      }

      return all;
    };

    it('generates no utility that exists only in protected test sources', () => {
      const generated = selectors();

      expect(hasClass(generated, 'tracking-[0.1337em]')).toBe(false);
      expect(hasClass(generated, 'tracking-[0.4242em]')).toBe(false);
    });

    it('still generates utilities from production web and shared-UI sources', () => {
      const generated = selectors();

      // `min-h-dvh` is used only by the web application shell; `shadow-ar-brand` only by
      // `packages/ui`'s `BrandMark`. `boundaries.test.ts` asserts both source locations.
      expect(hasClass(generated, 'min-h-dvh')).toBe(true);
      expect(hasClass(generated, 'shadow-ar-brand')).toBe(true);
    });
  });

  describe('keyboard focus and sticky layers', () => {
    it('reserves the pinned header and the confirmation bar when focus scrolls a control into view', () => {
      const text = css.map((file) => readNonEmpty(file)).join('\n');
      const root = postcss.parse(text);
      const declarations = new Map<string, string>();

      root.walkRules((rule) => {
        if (rule.selector.trim() === 'html') {
          rule.walkDecls((declaration) => {
            declarations.set(declaration.prop, declaration.value.replace(/\s+/g, ''));
          });
        }
      });

      // Measured in Chrome: without these, Tab and Shift+Tab scrolled whole district cards underneath
      // the sticky bar and header. Each layer publishes its height only while it covers the viewport.
      expect(declarations.get('scroll-padding-top')).toBe('var(--ar-sticky-header,0px)');
      expect(declarations.get('scroll-padding-bottom')).toBe('var(--ar-action-bar,0px)');
    });
  });

  describe('the emitted appearance palettes', () => {
    const stylesheet = (): string => css.map((file) => readNonEmpty(file)).join('\n');

    it('ships both dark paths and keeps the light palette unconditional', () => {
      const text = stylesheet();

      // Three declarations of the dark palette, as the stylesheet intends: the system path guarded so
      // an explicit light choice still wins, and the explicit dark choice. A build shipping only the
      // media query would leave the toggle inert in a light system.
      expect(text).toMatch(/@media\s*\(prefers-color-scheme:\s*dark\)/);
      expect(text).toContain('data-theme=light');
      expect(text).toContain('data-theme=dark');

      // The light palette is defined outside every conditional, so it is always the complete fallback.
      const root = text.indexOf(':root');
      const firstConditional = text.indexOf('@media');

      expect(root).toBeGreaterThanOrEqual(0);
      expect(root).toBeLessThan(firstConditional);
      expect(text).toContain('--ar-color-canvas');
    });
  });
});
