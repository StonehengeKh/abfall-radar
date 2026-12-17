import { parseApiBaseUrl } from '@abfall-radar/api-client';
import { describe, expect, it } from 'vitest';
import { readApiBaseUrl } from '@/src/config/api-base-url';

/**
 * The build-time validator and the shared client contract must reach the same verdict.
 *
 * `api-base-url.ts` restates `parseApiBaseUrl`'s rules instead of importing it, because Vite loads its
 * configuration through Node's own resolver and cannot follow the workspace package's extensionless
 * internal imports. That restatement is only safe if it cannot drift, which is what this file enforces:
 * a value the build accepts and the client would refuse — or the reverse — fails here rather than
 * shipping a bundle that disagrees with its own client about where it may connect.
 */

const CASES = [
  // Canonical.
  'https://abfall-radar-api.onrender.com',
  'https://api.example',
  'http://127.0.0.1:3000',
  'https://api.example:8443',

  // Spellings the URL parser normalizes. These must be *accepted* and normalized, not refused.
  'HTTPS://API.Example',
  'https://api.example/',
  'https://api.example:443',
  'http://api.example:80',

  // Syntax the URL parser collapses, which the raw check has to catch.
  // Backslash included: for http(s) the parser treats it as a path separator and removes the path.
  'https://api.example\\path\\..',
  'https://api.example\\',
  'https://api.example\\.',
  'https://api.example\\?x=1',
  'https://api.example/path/..',
  'https://api.example/.',
  'https://api.example?',
  'https://api.example#',
  'https://api.example/?',
  'https://api.example/#',

  // Surrounding whitespace and C0 controls, which the URL parser strips before it looks at anything.
  ' https://api.example ',
  ' https://api.example',
  'https://api.example ',
  '\thttps://api.example',
  'https://api.example\n',
  '\u0000https://api.example',
  'https://api.example\u001f',

  // Ordinary rejections.
  'https://api.example/api',
  'https://api.example/api/v1',
  'https://api.example?x=1',
  'https://api.example#frag',
  'https://user:pw@api.example',
  'https://user@api.example',
  'ftp://api.example',
  'file:///etc/passwd',
  'api.example',
  'not a url',
  '//api.example',
  'https://',
  '   ',
] as const;

describe('the build-time validator and the shared contract', () => {
  it.each(CASES)('agree about %j', (value) => {
    /*
     * The **raw** value on both sides. Comparing `parseApiBaseUrl(value.trim())` was the defect that hid
     * the whitespace divergence: it sanitized the shared side into agreeing.
     */
    const local = readApiBaseUrl(value);
    const shared = parseApiBaseUrl(value);

    if (shared.ok) {
      expect(local).toEqual({ kind: 'configured', origin: shared.baseUrl.origin });
    } else {
      expect(local.kind).toBe('invalid');
      expect(local.kind === 'invalid' ? local.rejection : '').toBe(shared.rejection);
    }
  });

  it.each([undefined, ''])('treats %o as unconfigured, which is not an error', (value) => {
    expect(readApiBaseUrl(value)).toEqual({ kind: 'unset' });
  });

  it('treats a whitespace-only value as a mistake, not as unset', () => {
    // The shared parser rejects it, so accepting it here would be the build disagreeing with the client.
    expect(readApiBaseUrl('   ').kind).toBe('invalid');
    expect(parseApiBaseUrl('   ').ok).toBe(false);
  });

  it.each([
    ['HTTPS://API.Example', 'https://api.example'],
    ['https://api.example/', 'https://api.example'],
    ['https://api.example:443', 'https://api.example'],
    ['http://api.example:80', 'http://api.example'],
  ])('normalizes %s to %s', (value, expected) => {
    expect(readApiBaseUrl(value)).toEqual({ kind: 'configured', origin: expected });
  });

  it.each([
    [' https://api.example ', 'malformed'],
    ['https://api.example/path/..', 'path_present'],
    ['https://api.example?', 'query_present'],
    ['https://api.example#', 'fragment_present'],
  ])('refuses %j as %s, which the URL parser would have hidden', (value, rejection) => {
    expect(readApiBaseUrl(value)).toEqual({ kind: 'invalid', value, rejection });
  });
});
