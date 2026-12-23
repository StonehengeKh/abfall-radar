import { createHash } from 'node:crypto';
import type { FetchLike } from '@abfall-radar/data-providers/node';
import { digest, type Resource } from './store';

type Accepted = NonNullable<Resource['accepted']>;
export type Representation = Omit<Accepted, 'checkedAt' | 'orderingAt' | 'coverageAt' | 'whole'>;

/** Scoped to one retrieval. The adapter still owns redirect, deadline, body
 * and media checks. Only the exact final representation gets validators. */
export const observeDownload = (fetchImpl: FetchLike, prior?: Accepted) => {
  let result: Representation | null = null;
  const fetch: FetchLike = async (input, init) => {
    const target = digest(String(input));
    const previous = prior?.target === target ? prior : null;
    const headers = new Headers(init?.headers);
    if (previous?.etag) headers.set('if-none-match', previous.etag);
    else if (previous?.modified) headers.set('if-modified-since', previous.modified);
    let response = await fetchImpl(input, { ...init, headers });
    if (response.status === 304) {
      const tag = response.headers.get('etag');
      const lm = response.headers.get('last-modified');
      if (
        previous &&
        (!lm || !previous.modified || lm === previous.modified) &&
        (previous.etag
          ? !tag || tag === previous.etag
          : previous.modified && !tag && (!lm || lm === previous.modified))
      ) {
        result = previous;
        return response;
      }
      // An unsolicited or contradictory 304 is never a successful check.
      response = await fetchImpl(input, init);
      if (response.status === 304) throw Error('Unusable 304.');
    }
    if (response.status !== 200 || !response.body) return response;
    const tag = response.headers.get('etag');
    const lm = response.headers.get('last-modified');
    const hash = createHash('sha256');
    const stream = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          hash.update(chunk);
          controller.enqueue(chunk);
        },
        flush() {
          result = {
            target,
            content: hash.digest('hex'),
            etag: tag && /^(?:W\/)?"[!#-~]{0,508}"$/.test(tag) ? tag : null,
            modified:
              lm &&
              lm.length < 128 &&
              Number.isFinite(Date.parse(lm)) &&
              new Date(lm).toUTCString() === lm
                ? lm
                : null,
          };
        },
      }),
    );
    return new Response(stream, { headers: response.headers });
  };
  return { fetch, representation: () => result };
};

export const checked = (
  id: string,
  url: string,
  prior: Resource | undefined,
  at: string,
  interval: number,
  result:
    | { representation: Representation; completed: string; patch?: boolean }
    | { failure: string; review: boolean; observed: string | null },
  previousOrder = prior?.accepted?.orderingAt,
): Resource => {
  const priorCheck = prior?.accepted ?? null;
  const base = {
    id,
    url,
    attemptedAt: at,
    nextDue: new Date(Date.parse(at) + interval).toISOString(),
  };
  if ('failure' in result)
    return {
      ...base,
      status: result.review ? 'review' : 'failed',
      reason: result.failure,
      observed: result.observed,
      pending: result.review ? result.failure : (prior?.pending ?? null),
      accepted: priorCheck,
    };
  const unchanged = priorCheck?.content === result.representation.content;
  // The client vector needs strict ordering even for two commits in the same
  // millisecond. Only the real check instants below may advance eligibility.
  const checkedAt = result.completed;
  const orderingAt = new Date(
    Math.max(Date.parse(checkedAt), previousOrder ? Date.parse(previousOrder) + 1 : 0),
  ).toISOString();
  return {
    ...base,
    status: unchanged ? 'unchanged' : 'accepted',
    reason: unchanged ? 'same representation' : 'validated',
    observed: result.representation.content,
    pending: result.patch ? (prior?.pending ?? null) : null,
    accepted: {
      ...result.representation,
      checkedAt,
      orderingAt,
      whole: !result.patch,
      coverageAt: result.patch && priorCheck ? priorCheck.coverageAt : checkedAt,
    },
  };
};
