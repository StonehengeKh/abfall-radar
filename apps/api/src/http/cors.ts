import type { FastifyInstance } from 'fastify';

/**
 * Cross-origin access for the deployed website, and nothing wider.
 *
 * Written here rather than pulled in as a plugin because the policy this API needs is small enough to
 * state in full: a closed list of exact origins, the read methods the product actually uses, no
 * credentials, and a preflight answer. A dependency would bring configuration surface — wildcards,
 * credential echoing, regular-expression origins — that nothing here wants and that would have to be
 * turned off deliberately.
 *
 * **CORS is a browser rule, not a server gate.** These headers only tell a browser whether a page from
 * another origin may *read* the response; the API still answers every request exactly as before. That is
 * what keeps the extension working: its service worker fetches under a granted `host_permissions` entry
 * and is not subject to a page's cross-origin restrictions, so it needs no entry in this list and
 * nothing here can lock it out. The same is true of curl, the health probe, and anything else that is
 * not a browser page.
 *
 * `Vary: Origin` is always sent, including for a request this policy does not answer for, so a shared
 * cache can never serve one origin's allowed response to another.
 */

/** Exactly what the clients use. The API is read-only, so nothing else is offered. */
const ALLOWED_METHODS = 'GET, HEAD, OPTIONS';

/** The request headers a client may set on these reads. */
const ALLOWED_HEADERS = 'Accept, Content-Type';

/** Long enough to stop a preflight before every read, short enough that a policy change lands soon. */
const PREFLIGHT_MAX_AGE_SECONDS = 600;

/** Why a configured entry is not an origin. Named reasons, because the value itself is never printed. */
export type OriginRejection =
  | 'malformed'
  | 'unsupported_scheme'
  | 'credentials_present'
  | 'path_present'
  | 'query_present'
  | 'fragment_present';

export type OriginClassification =
  | { readonly ok: true; readonly origin: string }
  | { readonly ok: false; readonly rejection: OriginRejection };

/**
 * Syntax the `URL` parser normalizes away, inspected on the **raw** entry.
 *
 * Reading only the parsed object was the defect: `https://example.test/stray/..?` parses to a pathname
 * of exactly `/` and an empty search, so every component check passed and the entry was broadened to the
 * whole origin — a configuration that named something narrower than an origin was silently accepted,
 * contrary to the documented fail-fast behaviour. `https://example.test/stray` was refused correctly,
 * which is what made the gap easy to miss.
 *
 * Mirrors `rawSyntaxRejection` in `apps/web/src/config/api-base-url.ts` and in the shared parser,
 * including which remainder maps to which reason.
 *
 * Restated rather than imported, for two reasons. `@abfall-radar/api-client` is a **development**
 * dependency of this workspace — the production bundle does inline workspace packages, so importing it
 * would compile, but production code would then be depending on a dev dependency, which is a manifest
 * change rather than a refactor. And only this raw-syntax rule is actually common: the parsers around it
 * differ on purpose, because a CORS list entry is not an API base URL. This list trims around its
 * separators; the shared parser refuses surrounding whitespace outright; only the web resolver has a
 * notion of "unset". `cors.test.ts` carries the same accepted/rejected table as the web contract test, so
 * the shared part cannot drift while the intended differences stay.
 */
const rawSyntaxRejection = (value: string): OriginRejection | undefined => {
  const schemeEnd = value.indexOf('://');

  if (schemeEnd === -1) {
    return 'malformed';
  }

  const authority = value.slice(schemeEnd + '://'.length);
  const delimiter = authority.search(/[/\\?#]/);

  if (delimiter === -1) {
    return undefined;
  }

  const remainder = authority.slice(delimiter);

  if (remainder === '/') {
    return undefined;
  }

  /*
   * A backslash is a path separator too, for these schemes.
   *
   * `https://example.test\path\..` parses to a pathname of exactly `/`, so every parsed-component check
   * passed and the raw check — which looked only for `/`, `?` and `#` — never saw a delimiter at all. The
   * value was accepted and normalized to the bare origin, contradicting the documented refusal of a raw
   * path. Any backslash remainder is reported as the path it is; `https://host` and `https://host/` remain
   * the only accepted spellings.
   */
  if (remainder.includes('\\')) {
    return 'path_present';
  }

  if (remainder.startsWith('?') || remainder.startsWith('/?')) {
    return 'query_present';
  }

  if (remainder.startsWith('#') || remainder.startsWith('/#')) {
    return 'fragment_present';
  }

  return 'path_present';
};

/**
 * An origin, normalized, with a named reason when the value is not one.
 *
 * `new URL(...).origin` does the normalization — it lowercases the host and drops a default port, so
 * `HTTPS://Example.Test` and `https://example.test:443/` both become `https://example.test`. What is
 * *not* normalized away is a path, query or fragment: an entry carrying one is describing something
 * narrower than an origin, which is a configuration mistake, and it is reported rather than trimmed.
 *
 * The raw check runs on the entry **after** the list separator's surrounding whitespace is removed and
 * **before** the normalized origin is returned, so what is judged is exactly what was configured.
 */
export const classifyOrigin = (value: string): OriginClassification => {
  const trimmed = value.trim();

  if (trimmed === '') {
    return { ok: false, rejection: 'malformed' };
  }

  let url: URL;

  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, rejection: 'malformed' };
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { ok: false, rejection: 'unsupported_scheme' };
  }

  if (url.username !== '' || url.password !== '') {
    return { ok: false, rejection: 'credentials_present' };
  }

  const syntaxRejection = rawSyntaxRejection(trimmed);

  if (syntaxRejection !== undefined) {
    return { ok: false, rejection: syntaxRejection };
  }

  // Kept as well as the raw check: these are what the parsed object says.
  if (url.pathname !== '' && url.pathname !== '/') {
    return { ok: false, rejection: 'path_present' };
  }

  if (url.search !== '') {
    return { ok: false, rejection: 'query_present' };
  }

  if (url.hash !== '') {
    return { ok: false, rejection: 'fragment_present' };
  }

  return { ok: true, origin: url.origin };
};

/** The original shape, kept for callers that only need the verdict. */
export const normalizeOrigin = (value: string): string | undefined => {
  const classification = classifyOrigin(value);

  return classification.ok ? classification.origin : undefined;
};

/**
 * Names the variable, the entry's position and why it was refused — **never the entry itself**.
 *
 * The entrypoint prints this exception, so interpolating the raw value put a pasted private URL, and any
 * username and password in it, into the startup log of a process that had correctly refused to serve it.
 * The position locates the entry in the configured list without reproducing it.
 */
export class CorsConfigurationError extends Error {
  constructor(position: number, rejection: OriginRejection) {
    super(
      `Invalid API environment configuration:\nCORS_ALLOWED_ORIGINS entry ${position} is not an origin: ${rejection}`,
    );
    this.name = 'CorsConfigurationError';
  }
}

/**
 * Parses `CORS_ALLOWED_ORIGINS`: a comma-separated list of exact origins.
 *
 * Unset or empty means **no** cross-origin access, which is the correct default for a same-origin
 * deployment and for local development behind the Vite proxy. A malformed entry throws rather than being
 * skipped: silently dropping one would leave a deployment that looks configured and is not.
 */
export const parseAllowedOrigins = (value: string | undefined): readonly string[] => {
  if (value === undefined || value.trim() === '') {
    return [];
  }

  const origins: string[] = [];
  const entries = value.split(',');

  for (const [index, entry] of entries.entries()) {
    if (entry.trim() === '') {
      continue;
    }

    const classification = classifyOrigin(entry);

    if (!classification.ok) {
      // 1-based: the position a reader counts to in the configured list.
      throw new CorsConfigurationError(index + 1, classification.rejection);
    }

    origins.push(classification.origin);
  }

  return origins;
};

/**
 * Adds `Origin` to whatever `Vary` already says, instead of replacing it.
 *
 * An unconditional `reply.header('Vary', 'Origin')` overwrote the header, so a route or an earlier hook
 * that had recorded another cache dimension — `Accept-Encoding`, say — silently lost it, and an
 * intermediary could then serve one representation where another was required.
 *
 * `Vary: *` means "never reusable", which is already stronger than anything this hook needs to say, so
 * it is left exactly as it is. Comparison is case-insensitive because header field names are, and the
 * existing spelling is preserved rather than normalized: it is not this hook's to rewrite.
 */
export const withOriginVary = (existing: string | number | string[] | undefined): string => {
  const values = (Array.isArray(existing) ? existing : [existing])
    .flatMap((entry) => (entry === undefined ? [] : String(entry).split(',')))
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');

  if (values.some((entry) => entry === '*')) {
    return '*';
  }

  /*
   * Deduplicated case-insensitively, keeping the **first** spelling of each dimension.
   *
   * A case-insensitive `some` was enough to avoid appending a second `Origin`, but it left duplicates
   * that were already there: `Accept-Encoding, origin, ORIGIN` came back unchanged. Header field names
   * are case-insensitive, so those are one dimension listed three times — noise a cache has to parse,
   * and a sign to a reader that nothing is tidying this header.
   */
  const seen = new Set<string>();
  const dimensions: string[] = [];

  for (const entry of values) {
    const key = entry.toLowerCase();

    if (!seen.has(key)) {
      seen.add(key);
      dimensions.push(entry);
    }
  }

  if (!seen.has('origin')) {
    dimensions.push('Origin');
  }

  return dimensions.join(', ');
};

export const registerCors = (app: FastifyInstance, allowedOrigins: readonly string[]): void => {
  const allowed = new Set(allowedOrigins);

  /*
   * The `Origin` dimension is merged `onSend`, when the response headers are final.
   *
   * Setting it in `onRequest` meant a route handler that later set its own `Vary` — `Accept-Encoding`,
   * say — *replaced* the header, and the response went out carrying the allow-origin header with no
   * `Vary: Origin` at all. A shared cache could then serve one origin's allowed response to another,
   * which is precisely the thing this header exists to prevent. `onSend` runs after the handler and
   * after the preflight short-circuit below, so both paths are covered and an earlier hook's dimension
   * still survives, because the merge reads whatever is on the reply at that moment.
   */
  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('Vary', withOriginVary(reply.getHeader('Vary')));

    return payload;
  });

  app.addHook('onRequest', async (request, reply) => {
    const origin = request.headers.origin;

    if (typeof origin !== 'string' || !allowed.has(origin)) {
      return;
    }

    reply.header('Access-Control-Allow-Origin', origin);
    reply.header('Access-Control-Expose-Headers', 'Retry-After');
    reply.header('Access-Control-Allow-Methods', ALLOWED_METHODS);

    if (request.method !== 'OPTIONS') {
      return;
    }

    /*
     * The preflight is answered here and the request goes no further: there is no route for `OPTIONS`,
     * so letting it continue would reach the not-found handler and return a problem document a browser
     * would read as a failed preflight.
     */
    reply
      .header('Access-Control-Allow-Headers', ALLOWED_HEADERS)
      .header('Access-Control-Max-Age', String(PREFLIGHT_MAX_AGE_SECONDS))
      .code(204);

    return reply.send();
  });
};
