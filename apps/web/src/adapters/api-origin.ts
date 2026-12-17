import { parseApiBaseUrl } from '@abfall-radar/api-client';
import { resolveBrowserOrigin } from '@/src/adapters/browser-origin';

/**
 * Where this build sends its API requests.
 *
 * Two deployments, one rule. Behind the development proxy the API answers on the site's **own** origin,
 * and `resolveBrowserOrigin` is what establishes the context may issue a request at all. On a static
 * host the API is a separate service, so its origin has to be supplied at build time — there is no
 * proxy, and guessing a hostname from the site's own is exactly the kind of invention this product
 * refuses elsewhere.
 *
 * `VITE_API_BASE_URL` is that supply. It is **build-time** configuration: Vite inlines it, so it is
 * visible in the bundle, which is correct for a public API origin and is why nothing secret may ever be
 * passed this way. Unset, the behaviour is exactly what it was — the site's own origin — so local
 * development, the audited build output and every existing test are unaffected.
 *
 * The value is validated by `parseApiBaseUrl`, the same contract the extension's `WXT_API_BASE_URL`
 * goes through, so a malformed origin fails loudly here instead of producing a client that quietly
 * requests nothing usable.
 */

export const API_BASE_URL_ENV_KEY = 'VITE_API_BASE_URL' as const;

/** Which of the two configuration problems applies. They need different things said about them. */
export type ApiOriginRejection = 'untrusted_page_origin' | 'invalid_api_url';

export type ApiOriginResolution =
  | { readonly ok: true; readonly origin: string; readonly source: 'configured' | 'same_origin' }
  | { readonly ok: false; readonly reason: ApiOriginRejection; readonly detail: string };

export interface ResolveApiOriginInput {
  /** `import.meta.env.VITE_API_BASE_URL`, or `undefined` when the build supplied none. */
  readonly configured: string | undefined;
  readonly globalOrigin: string;
  readonly locationOrigin: string;
}

export const resolveApiOrigin = ({
  configured,
  globalOrigin,
  locationOrigin,
}: ResolveApiOriginInput): ApiOriginResolution => {
  if (configured !== undefined && configured !== '') {
    // The raw value, as the shared contract judges it. The build defines a normalized origin here, so
    // this agrees with what the audit checked; trimming would have hidden a value nobody wrote correctly.
    const parsed = parseApiBaseUrl(configured);

    if (!parsed.ok) {
      return {
        ok: false,
        reason: 'invalid_api_url',
        detail: `${API_BASE_URL_ENV_KEY} is not a usable API origin: ${parsed.rejection}`,
      };
    }

    return { ok: true, origin: parsed.baseUrl.origin, source: 'configured' };
  }

  /*
   * No configured origin: the API is expected on this site's own origin, which only a context with a
   * real tuple origin may address. A sandboxed frame is refused here exactly as before.
   */
  const resolved = resolveBrowserOrigin(globalOrigin, locationOrigin);

  return resolved.ok
    ? { ok: true, origin: resolved.origin, source: 'same_origin' }
    : {
        ok: false,
        reason: 'untrusted_page_origin',
        detail: `the browsing context has no usable origin: ${resolved.rejection}`,
      };
};
