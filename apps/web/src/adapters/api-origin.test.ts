import { describe, expect, it } from 'vitest';
import { API_BASE_URL_ENV_KEY, resolveApiOrigin } from '@/src/adapters/api-origin';

/**
 * Which origin a build sends its API requests to.
 *
 * The default is unchanged and deliberately so: the site's own origin, which is what the development
 * proxy serves and what every existing test assumes. A configured origin is the deployed case, where
 * the API is a separate service and there is no proxy to stand in for it.
 */

const SITE = 'https://abfall-radar-web.onrender.com';
const API = 'https://abfall-radar-api.onrender.com';

const resolve = (configured: string | undefined, origin = SITE) =>
  resolveApiOrigin({ configured, globalOrigin: origin, locationOrigin: origin });

describe('the API origin a build uses', () => {
  it('uses the site’s own origin when nothing is configured', () => {
    expect(resolve(undefined)).toEqual({ ok: true, origin: SITE, source: 'same_origin' });
  });

  it('treats an empty value as unconfigured rather than as an origin', () => {
    expect(resolve('')).toEqual({ ok: true, origin: SITE, source: 'same_origin' });
  });

  it('treats a whitespace-only value as the configuration mistake it is', () => {
    /*
     * Not unset: somebody set it to something. The shared parser rejects it, the build refuses to emit
     * it, and trimming it away here would have been the runtime disagreeing with both.
     */
    const resolved = resolve('   ');

    expect(resolved.ok).toBe(false);
    expect(resolved.ok ? '' : resolved.reason).toBe('invalid_api_url');
  });

  it('uses a configured origin instead, which is the deployed case', () => {
    expect(resolve(API)).toEqual({ ok: true, origin: API, source: 'configured' });
  });

  it('normalizes a configured origin through the shared contract', () => {
    // The same validation the extension's WXT_API_BASE_URL goes through.
    expect(resolve(`${API}:443`)).toEqual({ ok: true, origin: API, source: 'configured' });
  });

  it.each([
    ['a path', `${API}/api/v1`],
    ['credentials', 'https://user:pass@api.test'],
    ['an unusable scheme', 'ftp://api.test'],
    ['nonsense', 'not a url'],
  ])('refuses %s rather than requesting something unusable', (_label, value) => {
    const resolved = resolve(value);

    expect(resolved.ok).toBe(false);
    // The reason names the deployment's configuration, not the page's origin.
    expect(resolved.ok ? '' : resolved.reason).toBe('invalid_api_url');
    expect(resolved.ok ? '' : resolved.detail).toContain(API_BASE_URL_ENV_KEY);
  });

  it('still refuses a context with no usable origin when nothing is configured', () => {
    // A sandboxed frame: the pre-existing refusal, unchanged.
    const resolved = resolveApiOrigin({
      configured: undefined,
      globalOrigin: 'null',
      locationOrigin: SITE,
    });

    expect(resolved.ok).toBe(false);
    expect(resolved.ok ? '' : resolved.reason).toBe('untrusted_page_origin');
    expect(resolved.ok ? '' : resolved.detail).toContain('opaque_global_origin');
  });

  it('uses a configured origin even from a context that has none of its own', () => {
    /*
     * The configured case does not depend on the page's own origin being addressable — it is an
     * absolute origin supplied at build time, and the request is cross-origin by construction.
     */
    expect(
      resolveApiOrigin({ configured: API, globalOrigin: 'null', locationOrigin: SITE }),
    ).toEqual({ ok: true, origin: API, source: 'configured' });
  });
});
