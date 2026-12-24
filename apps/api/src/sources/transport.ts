import { type FetchLike, RETRIEVAL_DEADLINE_MS } from '@abfall-radar/data-providers/node';
import type { Runtime } from './calendars';
import { retryDeadline } from './policy';

// Per sweep, including manual retries. The adapter still owns origin, media,
// streaming size checks and redirect policy. Cache only shared, bounded GETs.
export const transport = (runtime: Runtime, shared: ReadonlySet<string>) => {
  const cache = new Map<string, Promise<Response>>();
  let remaining = 384;
  const limited: FetchLike = async (input, init) => {
    if (--remaining < 0) throw Error('Request budget exhausted.');
    const deadline = AbortSignal.timeout(RETRIEVAL_DEADLINE_MS);
    const signal = init?.signal ? AbortSignal.any([deadline, init.signal]) : deadline;
    return runtime.fetch(input, { ...init, signal, redirect: 'manual' });
  };
  const request: FetchLike = async (input, init) => {
    const url = new URL(String(input));
    if (!shared.has(url.origin + url.pathname)) return limited(input, init);
    const key = JSON.stringify([url.href, [...new Headers(init?.headers)]]);
    let result = cache.get(key);
    if (!result) {
      result = limited(input, init).then(async (response) => {
        if (response.status !== 200) {
          await response.body?.cancel();
          return new Response(null, response);
        }
        // A clone of a stream can accumulate unbounded data in the idle branch.
        const chunks: Uint8Array[] = [];
        let bytes = 0;
        if (response.body)
          for await (const chunk of response.body) {
            bytes += chunk.byteLength;
            if (bytes > 4 * 1024 * 1024) throw Error('Shared body limit.');
            chunks.push(chunk);
          }
        return new Response(Buffer.concat(chunks), response);
      });
      cache.set(key, result);
    }
    return (await result).clone();
  };
  // Attribute a redirect or child deadline to the resource being checked.
  return () => {
    const deadlines = new Map<string, string>();
    const fetch: FetchLike = async (input, init) => {
      const r = await request(input, init);
      if (r.status === 429 || r.status === 503) {
        const deadline = retryDeadline(r.headers.get('retry-after'), runtime.clock.now().getTime());
        if (deadline) deadlines.set(new URL(String(input)).pathname, deadline);
      }
      return r;
    };
    return {
      fetch,
      clock: runtime.clock,
      deadline: (url?: string) =>
        url ? deadlines.get(new URL(url).pathname) : [...deadlines.values()].sort().at(-1),
    };
  };
};
export type Attempt = ReturnType<ReturnType<typeof transport>>;
