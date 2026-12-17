import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../app';
import {
  classifyOrigin,
  CorsConfigurationError,
  normalizeOrigin,
  parseAllowedOrigins,
  registerCors,
  withOriginVary,
} from './cors';

/**
 * The cross-origin policy, and the two things it must not become.
 *
 * It must not widen: a browser page from an origin nobody listed may not read these responses. And it
 * must not narrow: CORS is a rule browsers apply to pages, so adding it cannot stop the extension's
 * service worker, a health probe, or anything else that is not a page from reaching the API at all.
 */

const WEB = 'https://abfall-radar-web.onrender.com';

const appWith = (allowedOrigins: readonly string[]) =>
  buildApp({ nodeEnv: 'test', logLevel: 'silent', docsEnabled: false, allowedOrigins });

describe('parseAllowedOrigins', () => {
  it('reads a comma-separated list of exact origins', () => {
    expect(parseAllowedOrigins(`${WEB}, https://example.test`)).toEqual([
      WEB,
      'https://example.test',
    ]);
  });

  it.each([undefined, '', '   '])('treats %s as no cross-origin access at all', (value) => {
    expect(parseAllowedOrigins(value)).toEqual([]);
  });

  it.each([
    ['a path', 'https://example.test/api'],
    ['a trailing segment', 'https://example.test/a/b'],
    ['a query', 'https://example.test/?x=1'],
    ['credentials', 'https://user:pass@example.test'],
    ['no scheme', 'example.test'],
    ['an unusable scheme', 'ftp://example.test'],
    ['nonsense', 'not a url'],
  ])('refuses %s rather than skipping it', (_label, value) => {
    // A dropped entry would leave a deployment that looks configured and is not.
    expect(() => parseAllowedOrigins(value)).toThrow(CorsConfigurationError);
  });

  it('normalizes a default port and a trailing slash away', () => {
    expect(normalizeOrigin('https://example.test:443/')).toBe('https://example.test');
    expect(normalizeOrigin('HTTPS://Example.Test')).toBe('https://example.test');
  });

  /*
   * Syntax the `URL` parser normalizes away, which the component checks could not see.
   *
   * `https://example.test/stray/..?` parses to a pathname of exactly `/` and an empty search, so every
   * parsed-component check passed and the entry was quietly broadened to the whole origin. The adjacent
   * `https://example.test/stray` was refused correctly, which is what made the gap easy to miss: a
   * configuration naming something narrower than an origin was accepted, contrary to the documented
   * fail-fast behaviour.
   */
  describe('raw syntax the URL parser would have normalized away', () => {
    it.each([
      ['a path that resolves back to the root', 'https://example.test/stray/..?', 'path_present'],
      ['a dot segment', 'https://example.test/.', 'path_present'],
      ['a parent segment', 'https://example.test/path/..', 'path_present'],
      ['a bare query', 'https://example.test?', 'query_present'],
      ['a bare query after a slash', 'https://example.test/?', 'query_present'],
      ['a bare fragment', 'https://example.test#', 'fragment_present'],
      ['a bare fragment after a slash', 'https://example.test/#', 'fragment_present'],
      // Backslash: for http(s) the parser treats it as a path separator and removes the path entirely.
      ['a backslash path', 'https://example.test\\path\\..', 'path_present'],
      ['a trailing backslash', 'https://example.test\\', 'path_present'],
      ['a backslash dot segment', 'https://example.test\\.', 'path_present'],
      ['a backslash before a query', 'https://example.test\\?x=1', 'path_present'],
    ])('refuses %s as %s', (_label, value, rejection) => {
      expect(classifyOrigin(value)).toEqual({ ok: false, rejection });
      expect(normalizeOrigin(value)).toBeUndefined();
      expect(() => parseAllowedOrigins(value)).toThrow(CorsConfigurationError);
    });

    it('still accepts the spellings normalization is for', () => {
      // The counterweight: the raw check must not refuse what the contract deliberately normalizes.
      expect(classifyOrigin('HTTPS://Example.Test')).toEqual({
        ok: true,
        origin: 'https://example.test',
      });
      expect(classifyOrigin('https://example.test:443/')).toEqual({
        ok: true,
        origin: 'https://example.test',
      });
      expect(classifyOrigin('http://example.test:80')).toEqual({
        ok: true,
        origin: 'http://example.test',
      });
    });

    it('judges the entry after the list separator’s whitespace, not before', () => {
      expect(parseAllowedOrigins(`  ${WEB}  ,  https://example.test  `)).toEqual([
        WEB,
        'https://example.test',
      ]);
      expect(() => parseAllowedOrigins(`${WEB},  https://example.test/stray/..?  `)).toThrow(
        CorsConfigurationError,
      );
    });
  });

  /*
   * The exception names the variable, the entry's position and the reason — never the entry.
   *
   * The entrypoint prints this exception. Interpolating the raw value put a pasted private URL, and any
   * username and password in it, into the startup log of a process that had correctly refused to serve it.
   */
  describe('what a refusal says', () => {
    const SECRET = 'https://operator:hunter2@internal.example.test/private';

    it('names the variable, the position and the reason', () => {
      const error = new CorsConfigurationError(2, 'credentials_present');

      expect(error.message).toContain('CORS_ALLOWED_ORIGINS');
      expect(error.message).toContain('entry 2');
      expect(error.message).toContain('credentials_present');
    });

    it('never echoes the rejected value, its credentials or its host', () => {
      let thrown: unknown;

      try {
        parseAllowedOrigins(`${WEB}, ${SECRET}`);
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(CorsConfigurationError);

      const message = String((thrown as Error).message);

      expect(message).not.toContain(SECRET);
      expect(message).not.toContain('hunter2');
      expect(message).not.toContain('operator');
      expect(message).not.toContain('internal.example.test');
      // It still locates the entry precisely enough to fix: second in the list, and why.
      expect(message).toContain('entry 2');
      expect(message).toContain('credentials_present');
    });
  });
});

describe('the cross-origin headers', () => {
  it('lets the configured website read a response', async () => {
    const app = await appWith([WEB]);

    const response = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { origin: WEB },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['access-control-allow-origin']).toBe(WEB);
    expect(response.headers.vary).toContain('Origin');

    await app.close();
  });

  it('answers a preflight without reaching the not-found handler', async () => {
    const app = await appWith([WEB]);

    const response = await app.inject({
      method: 'OPTIONS',
      url: '/api/v1/cities',
      headers: { origin: WEB, 'access-control-request-method': 'GET' },
    });

    // There is no OPTIONS route; letting it through would return a problem document a browser reads
    // as a failed preflight.
    expect(response.statusCode).toBe(204);
    expect(response.headers['access-control-allow-methods']).toContain('GET');
    expect(response.headers['access-control-allow-headers']).toBeDefined();

    await app.close();
  });

  it('offers only the read methods this API implements', async () => {
    const app = await appWith([WEB]);

    const response = await app.inject({
      method: 'OPTIONS',
      url: '/health',
      headers: { origin: WEB, 'access-control-request-method': 'GET' },
    });

    const methods = String(response.headers['access-control-allow-methods']);

    expect(methods).not.toContain('POST');
    expect(methods).not.toContain('DELETE');

    await app.close();
  });

  it('does not let an unlisted origin read a response', async () => {
    const app = await appWith([WEB]);

    const response = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { origin: 'https://somewhere-else.test' },
    });

    expect(response.headers['access-control-allow-origin']).toBeUndefined();
    // Still answered: CORS decides what a browser may read, not what the server serves.
    expect(response.statusCode).toBe(200);

    await app.close();
  });

  it('never echoes credentials or a wildcard', async () => {
    const app = await appWith([WEB]);

    const response = await app.inject({ method: 'GET', url: '/health', headers: { origin: WEB } });

    expect(response.headers['access-control-allow-credentials']).toBeUndefined();
    expect(response.headers['access-control-allow-origin']).not.toBe('*');

    await app.close();
  });

  it('varies on Origin even for a request it does not answer for', async () => {
    const app = await appWith([WEB]);

    const response = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { origin: 'https://somewhere-else.test' },
    });

    // Otherwise a shared cache could hand one origin the response computed for another.
    expect(response.headers.vary).toContain('Origin');

    await app.close();
  });

  it('serves a request that carries no Origin at all, which is how the extension worker reads', async () => {
    const app = await appWith([WEB]);

    const response = await app.inject({ method: 'GET', url: '/health' });

    expect(response.statusCode).toBe(200);
    expect(response.headers['access-control-allow-origin']).toBeUndefined();

    await app.close();
  });

  it('serves every read normally when no origin is configured', async () => {
    const app = await appWith([]);

    const response = await app.inject({ method: 'GET', url: '/health', headers: { origin: WEB } });

    // The default is no cross-origin access; it is not a refusal to serve.
    expect(response.statusCode).toBe(200);
    expect(response.headers['access-control-allow-origin']).toBeUndefined();

    await app.close();
  });
});

/**
 * `Vary` is additive.
 *
 * The hook used to write `Vary: Origin` unconditionally, so a route or earlier hook that had already
 * recorded another cache dimension lost it — and an intermediary could then reuse a representation it
 * should not have.
 */
describe('composing the Vary header', () => {
  it.each([
    ['nothing', undefined, 'Origin'],
    ['an existing dimension', 'Accept-Encoding', 'Accept-Encoding, Origin'],
    [
      'several dimensions',
      'Accept-Encoding, Accept-Language',
      'Accept-Encoding, Accept-Language, Origin',
    ],
    ['Origin already present', 'Origin', 'Origin'],
    ['Origin in another case', 'origin', 'origin'],
    ['Origin already among others', 'Accept-Encoding, ORIGIN', 'Accept-Encoding, ORIGIN'],
    [
      'a list split across values',
      ['Accept-Encoding', 'Accept-Language'],
      'Accept-Encoding, Accept-Language, Origin',
    ],
    ['untidy spacing', '  Accept-Encoding ,, ', 'Accept-Encoding, Origin'],
    // Case-variant duplicates that were already present are collapsed, keeping the first spelling.
    ['case-variant duplicates', 'Accept-Encoding, origin, ORIGIN', 'Accept-Encoding, origin'],
    ['a duplicate list', ['Origin', 'origin'], 'Origin'],
    ['repeated other dimensions', 'Accept-Encoding, accept-encoding', 'Accept-Encoding, Origin'],
    [
      'duplicates across values',
      ['Accept-Encoding', 'ACCEPT-ENCODING, Origin'],
      'Accept-Encoding, Origin',
    ],
  ])('adds Origin to %s', (_label, existing, expected) => {
    expect(withOriginVary(existing)).toBe(expected);
  });

  it('leaves a wildcard alone, because it already says more than Origin does', () => {
    expect(withOriginVary('*')).toBe('*');
    expect(withOriginVary('Accept-Encoding, *')).toBe('*');
  });

  it('preserves an existing Vary set by an earlier hook, through a real request', async () => {
    /*
     * The reviewer's reproduction: a hook that records another cache dimension is registered **before**
     * the CORS hook, so the CORS hook is the one that writes `Vary` last. A bare instance is used
     * because `buildApp` registers CORS itself and that ordering is the whole point.
     */
    const app = Fastify({ logger: false });

    app.addHook('onRequest', async (_request, reply) => {
      reply.header('Vary', 'Accept-Encoding');
    });

    registerCors(app, [WEB]);
    app.get('/probe', async () => ({ ok: true }));

    const response = await app.inject({ method: 'GET', url: '/probe', headers: { origin: WEB } });
    const vary = String(response.headers.vary);

    expect(vary).toContain('Accept-Encoding');
    expect(vary).toContain('Origin');
    expect(response.headers['access-control-allow-origin']).toBe(WEB);

    await app.close();
  });

  it('still varies on Origin when nothing else set the header', async () => {
    const app = Fastify({ logger: false });

    registerCors(app, [WEB]);
    app.get('/probe', async () => ({ ok: true }));

    const response = await app.inject({ method: 'GET', url: '/probe' });

    expect(String(response.headers.vary)).toBe('Origin');

    await app.close();
  });

  /*
   * A dimension set by the **route handler**, which runs after every `onRequest` hook.
   *
   * The merge used to happen in `onRequest`, so a handler setting its own `Vary` replaced it outright and
   * the response went out with the allow-origin header and no `Vary: Origin` at all — a shared cache
   * could then hand one origin the response computed for another. Merging when the headers are finalized
   * covers the handler, the earlier-hook case above, and the preflight short-circuit alike.
   */
  describe('a dimension set by the route handler itself', () => {
    const appWithVaryingRoute = () => {
      const app = Fastify({ logger: false });

      registerCors(app, [WEB]);
      app.get('/probe', async (_request, reply) => {
        reply.header('Vary', 'Accept-Encoding');

        return { ok: true };
      });

      return app;
    };

    it.each([
      ['an allowed origin', WEB, WEB],
      ['an origin nobody listed', 'https://other.example', undefined],
    ])('keeps both dimensions for %s', async (_label, origin, allowOrigin) => {
      const app = appWithVaryingRoute();
      const response = await app.inject({ method: 'GET', url: '/probe', headers: { origin } });
      const vary = String(response.headers.vary);

      expect(vary).toContain('Accept-Encoding');
      expect(vary.toLowerCase()).toContain('origin');
      expect(response.headers['access-control-allow-origin']).toBe(allowOrigin);

      await app.close();
    });

    it('varies on Origin on the answered preflight too', async () => {
      const app = appWithVaryingRoute();
      const response = await app.inject({
        method: 'OPTIONS',
        url: '/probe',
        headers: { origin: WEB, 'access-control-request-method': 'GET' },
      });

      expect(response.statusCode).toBe(204);
      expect(String(response.headers.vary).toLowerCase()).toContain('origin');
      expect(response.headers['access-control-allow-origin']).toBe(WEB);

      await app.close();
    });

    it('does not duplicate the dimension when the handler already named it', async () => {
      const app = Fastify({ logger: false });

      registerCors(app, [WEB]);
      app.get('/probe', async (_request, reply) => {
        reply.header('Vary', 'origin, Accept-Encoding');

        return { ok: true };
      });

      const response = await app.inject({
        method: 'GET',
        url: '/probe',
        headers: { origin: WEB },
      });

      // The handler's own spelling is kept, and no second Origin is appended.
      expect(String(response.headers.vary)).toBe('origin, Accept-Encoding');

      await app.close();
    });
  });
});
