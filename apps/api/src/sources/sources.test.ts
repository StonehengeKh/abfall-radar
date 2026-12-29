import { describe, expect, it } from 'vitest';
import { sourceConfig } from './config';
import { selectTargets } from './operations';
import { connectionOptions } from './postgres';
import { admission, batch } from './read-budget';
import { checked, observeDownload } from './retrieval';
import { digest } from './store';

describe('source mode', () => {
  it('requires an intentional production authority and refuses misspelt or contradictory modes', () => {
    expect(sourceConfig({})).toEqual({});
    expect(sourceConfig({ NODE_ENV: 'production', SOURCE_STORAGE: 'local' })).toEqual({});
    for (const env of [
      { NODE_ENV: 'production' },
      { SOURCE_STORAGE: 'wrong' },
      { SOURCE_STORAGE: 'postgres' },
      { SOURCE_READ_DATABASE_URL: '' },
      { SOURCE_STORAGE: 'local', SOURCE_READ_DATABASE_URL: 'unexpected' },
    ]) {
      expect(() => sourceConfig(env)).toThrow();
    }
  });
  it('requires authenticated TLS remotely and never reports connection details on error', () => {
    const placeholder = 'postgresql://reader:placeholder@database.invalid/sources';
    expect(
      sourceConfig({ SOURCE_READ_DATABASE_URL: placeholder, SOURCE_READS_PER_SECOND: '5' })
        .sourceReadsPerSecond,
    ).toBe(5);
    for (const limit of ['0', '101', '0.5', '-1', ' 5', 'unlimited'])
      expect(() =>
        sourceConfig({ SOURCE_READ_DATABASE_URL: placeholder, SOURCE_READS_PER_SECOND: limit }),
      ).toThrow('SOURCE_READS_PER_SECOND');
    expect(sourceConfig({ SOURCE_READ_DATABASE_URL: placeholder })).toEqual({
      sourceReadUrl: placeholder,
    });
    expect(connectionOptions(placeholder).ssl).toEqual({ rejectUnauthorized: true });
    for (const query of [
      'sslmode=disable',
      'sslmode=require',
      'sslmode=no-verify',
      'host=/tmp',
      'password=override',
      'sslmode=verify-full&sslmode=verify-full',
    ]) {
      expect(() => connectionOptions(`${placeholder}?${query}`)).toThrow(
        /^Missing or invalid source database configuration\.$/,
      );
    }
  });
  it('only accepts registered inputs, with an explicit scope', () => {
    expect(selectTargets(['--all'])).toHaveLength(35);
    expect(
      selectTargets(['--area', 'koblenz-neuendorf', '--edition', 'calendar-2027']),
    ).toHaveLength(1);
    for (const args of [
      [],
      ['--area', 'https://example.org'],
      ['--household', '--all'],
      ['--area', 'koblenz-neuendorf', '--edition', 'not-registered'],
    ]) {
      expect(() => selectTargets(args)).toThrow();
    }
  });
});

describe('conditional retrieval', () => {
  const url = 'https://example.org/calendar';
  const at = '2027-01-02T00:00:00.000Z';
  const modified = 'Fri, 01 Jan 2027 00:00:00 GMT';
  const representation = {
    content: digest('calendar'),
    etag: '"a"',
    modified,
    target: digest(url),
  };
  const prior = { ...representation, checkedAt: at, orderingAt: at, coverageAt: at, whole: true };
  it('records both validator kinds and the hash of the response bytes', async () => {
    const capture = observeDownload(
      async () => new Response('calendar', { headers: { etag: '"a"', 'last-modified': modified } }),
    );
    const response = await capture.fetch(url);
    expect(capture.representation()).toBeNull();
    await response.text();
    expect(capture.representation()).toEqual(representation);
  });
  it('can revalidate by Last-Modified alone', async () => {
    const capture = observeDownload(
      async (_url, init) => {
        expect(new Headers(init?.headers).get('if-modified-since')).toBe(modified);
        return new Response(null, { status: 304 });
      },
      { ...prior, etag: null },
    );
    expect((await capture.fetch(url)).status).toBe(304);
    expect(capture.representation()?.content).toBe(prior.content);
  });
  it.each([url, `${url}?cid=other`])(
    'retries an inapplicable 304 unconditionally at %s',
    async (target) => {
      const requests: Headers[] = [];
      const capture = observeDownload(async (_url, init) => {
        requests.push(new Headers(init?.headers));
        return requests.length === 1
          ? new Response(null, { status: 304, headers: { etag: '"b"' } })
          : new Response('new');
      }, prior);
      expect(await (await capture.fetch(target)).text()).toBe('new');
      expect(requests.map((h) => h.get('if-none-match'))).toEqual([
        target === url ? '"a"' : null,
        null,
      ]);
      expect(capture.representation()?.content).toBe(digest('new'));
    },
  );
  it('bounds recovery when no prior representation matches', async () => {
    let attempts = 0;
    const capture = observeDownload(async () => {
      attempts++;
      return new Response(null, { status: 304 });
    });
    await expect(capture.fetch(url)).rejects.toThrow('Unusable 304');
    expect(attempts).toBe(2);
    expect(capture.representation()).toBeNull();
  });
  it('keeps failure separate and never advances full verification when accepting a patch', () => {
    const first = checked('a', url, undefined, at, 1000, { representation, completed: at });
    const failed = checked('a', url, first, at, 1000, {
      failure: 'invalid',
      review: true,
      observed: digest('bad'),
    });
    expect(failed.accepted).toEqual(first.accepted);
    expect(failed.pending).toBe('invalid');
    const later = '2027-01-04T00:00:00.000Z';
    const patch = checked('a', url, first, later, 1000, {
      representation,
      completed: later,
      patch: true,
    });
    expect(patch.accepted).toMatchObject({ checkedAt: later, coverageAt: at, whole: false });
  });
});

describe('database work admission', () => {
  it('bounds bursts and refills by monotonic time', () => {
    let t = 0;
    const admit = admission(2, 3, () => t);
    expect([admit(), admit(), admit(), admit()]).toEqual([true, true, true, false]);
    t = 499;
    expect(admit()).toBe(false);
    t = 500;
    expect(admit()).toBe(true);
    t = 9000;
    expect([admit(), admit(), admit(), admit()]).toEqual([true, true, true, false]);
  });
  it('coalesces queued calls but never joins a read already in flight or reuses its failure', async () => {
    let attempts = 0;
    let release!: (v: number) => void;
    let started!: () => void;
    const pending = new Promise<number>((resolve) => {
      release = resolve;
    });
    const dispatched = new Promise<void>((resolve) => {
      started = resolve;
    });
    const read = batch(async () => {
      if (++attempts === 1) {
        started();
        return pending;
      }
      if (attempts === 2) throw Error('offline');
      return attempts;
    });
    const first = read();
    expect(read()).toBe(first);
    await dispatched;
    await expect(read()).rejects.toThrow('offline');
    expect(await read()).toBe(3);
    release(1);
    expect(await first).toBe(1);
  });
});
