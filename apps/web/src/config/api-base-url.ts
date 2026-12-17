/**
 * The one build-time variable this application reads, validated once, in one place.
 *
 * Three things need the same answer and must not drift: the Vite build, which refuses to emit an
 * artifact carrying an unusable origin; the emitted-artifact audit, which has to know which single
 * absolute URL the bundle is *supposed* to contain; and the application at runtime.
 *
 * **Deliberately free of workspace imports.** `vite.config.ts` has to call this before the build
 * starts, and Vite loads its configuration through Node's own resolver — which cannot follow
 * `@abfall-radar/api-client`'s extensionless internal imports, whether the config is loaded natively or
 * bundled by Rolldown. Importing the shared parser here made every build fail to load its config.
 *
 * So the rules are restated, and `api-base-url.contract.test.ts` asserts — over a shared table of
 * values — that this module and `parseApiBaseUrl` reach the same verdict. A divergence is a test
 * failure rather than a deployment that disagrees with the client about what it may talk to.
 */

/** The schemes an API may be served over. Mirrors `parseApiBaseUrl`. */
const SUPPORTED_SCHEMES = new Set(['http:', 'https:']);

/**
 * Syntax the `URL` parser normalizes away, inspected on the **raw** value.
 *
 * `https://host/path/..` and `https://host/.` both arrive with a pathname of exactly `/`; `https://host?`
 * and `https://host#` arrive with an empty search and hash. Checking only the parsed object accepted all
 * four, so a path written in the configuration was silently discarded and the build said nothing — and the
 * audit then failed afterwards, naming neither the variable nor a reason.
 *
 * Mirrors `rawSyntaxRejection` in `@abfall-radar/api-client`, including which remainder maps to which
 * reason, so the build error names the actual mistake.
 */
const rawSyntaxRejection = (value: string): string | undefined => {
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
 * Whether the value carries surrounding whitespace the `URL` parser would quietly strip.
 *
 * Matched by code point rather than by `trim()`, because the two disagree: `trim()` also removes Unicode
 * whitespace the URL parser keeps, and refusing those here would report the wrong reason. This checks
 * exactly what the parser would have removed — and refuses it, because quietly repairing a stray space in
 * an environment file is the one thing this validator promises not to do.
 */
const hasSurroundingWhitespace = (value: string): boolean => {
  const stripped = (code: number | undefined): boolean => code !== undefined && code <= 0x20;

  return stripped(value.codePointAt(0)) || stripped(value.codePointAt(value.length - 1));
};

export const API_BASE_URL_ENV_KEY = 'VITE_API_BASE_URL' as const;

export type ApiBaseUrlConfiguration =
  /** Nothing configured: the application uses the site's own origin, as it always has. */
  | { readonly kind: 'unset' }
  | { readonly kind: 'configured'; readonly origin: string }
  | { readonly kind: 'invalid'; readonly value: string; readonly rejection: string };

/**
 * Reads the variable without deciding what to do about it.
 *
 * **Unset is exactly `undefined` or the empty string.** Anything else — including a value that is only
 * spaces — is a configured value, and is judged on the raw bytes it actually has. Trimming first was the
 * defect: it made `" https://api.example "` build cleanly while the shared parser, and therefore the
 * runtime client, rejects it.
 *
 * Every check below is the shared contract's, in the shared contract's order, applied to the same raw
 * string, so `readApiBaseUrl(v)` and `parseApiBaseUrl(v)` reach the same verdict for every non-empty `v`.
 * `api-base-url.contract.test.ts` asserts exactly that, without sanitizing either side.
 */
export const readApiBaseUrl = (raw: string | undefined): ApiBaseUrlConfiguration => {
  if (raw === undefined || raw === '') {
    return { kind: 'unset' };
  }

  const value = raw;

  if (hasSurroundingWhitespace(value)) {
    return { kind: 'invalid', value, rejection: 'malformed' };
  }

  let url: URL;

  try {
    url = new URL(value);
  } catch {
    return { kind: 'invalid', value, rejection: 'malformed' };
  }

  if (!SUPPORTED_SCHEMES.has(url.protocol)) {
    return { kind: 'invalid', value, rejection: 'unsupported_scheme' };
  }

  if (url.username !== '' || url.password !== '') {
    return { kind: 'invalid', value, rejection: 'credentials_present' };
  }

  const syntaxRejection = rawSyntaxRejection(value);

  if (syntaxRejection !== undefined) {
    return { kind: 'invalid', value, rejection: syntaxRejection };
  }

  // Kept as well as the raw check: these are what the parsed object says.
  if (url.pathname !== '/') {
    return { kind: 'invalid', value, rejection: 'path_present' };
  }

  if (url.search !== '') {
    return { kind: 'invalid', value, rejection: 'query_present' };
  }

  if (url.hash !== '') {
    return { kind: 'invalid', value, rejection: 'fragment_present' };
  }

  return { kind: 'configured', origin: url.origin };
};

/**
 * The message a failed build prints. It names the variable and why it was refused — **never the value**.
 *
 * A rejected value is frequently the one that was pasted wrong, and a URL can carry a username and
 * password. Echoing it put those credentials into the deployment log of a build that had correctly
 * refused to publish them, which is the one place validation was supposed to keep them out of. The
 * reason identifies the mistake precisely enough to fix it; the person fixing it already has the value.
 */
export const describeInvalidApiBaseUrl = (rejection: string): string =>
  [
    `${API_BASE_URL_ENV_KEY} is not a usable API origin.`,
    `  reason: ${rejection}`,
    '',
    'Set it to an exact origin: scheme and host only, with no path, query, credentials or trailing',
    'slash. The deployment runbook shows the exact value to use.',
    '',
    'Leave it unset to use the site’s own origin, which is what the development proxy serves.',
  ].join('\n');

/**
 * The origin the emitted bundle is allowed to contain, or `undefined` when the build configured none.
 *
 * An invalid value yields `undefined` as well: such a build must never be produced, and if one somehow
 * is, the audit should treat its URL as the violation it is rather than exempting it.
 */
export const sanctionedApiOrigin = (raw: string | undefined): string | undefined => {
  const configuration = readApiBaseUrl(raw);

  return configuration.kind === 'configured' ? configuration.origin : undefined;
};
