/**
 * The offline guarantee the emitted-artifact audit runs behind.
 *
 * Two mechanisms, both scoped to one disposable verification window, and both testable on their own —
 * which is why they live here rather than inline in `build-output.verify.ts`.
 *
 * **Sockets.** `net.Socket.prototype.connect` is replaced for the duration of a run so that any outbound
 * connection is recorded and raised. The audit must not depend on having enumerated every network-capable
 * browser API correctly, so this sits underneath all of them and catches whatever such a list would miss.
 * The patch is process-wide while it is installed, so installing it and guaranteeing its removal are the
 * same operation: `withBlockedSockets` owns both, and a failure anywhere inside — including while the DOM
 * is being constructed — still restores the exact original function.
 *
 * **`XMLHttpRequest`.** Refused outright, before any application code runs. jsdom 29 routes subresources,
 * asynchronous XHR and WebSocket through the document's `resources` interceptor, but a **synchronous**
 * XHR is different: jsdom reconstructs that request inside a worker thread, where neither the document's
 * interceptor nor the main thread's socket patch applies. A synchronous `request.open(origin, false)`
 * therefore reached a real listener while the audit reported a clean, passing, offline run.
 *
 * Supporting it was never necessary. The application transports every request through `fetch` — the shared
 * client's only transport — and no production source in this repository constructs an `XMLHttpRequest`.
 * So the window does not provide one. Construction records the attempt *and* throws, so an artifact that
 * swallows the exception still fails the audit on the record.
 */

import net from 'node:net';

/** A network attempt the verification window refused. */
export interface BlockedAttempt {
  readonly api: 'socket' | 'xhr';
  readonly detail: string;
}

const SOCKET_REFUSAL = 'the emitted-artifact audit does not permit network access';
const XHR_REFUSAL = 'the emitted-artifact audit does not permit XMLHttpRequest';

/**
 * Runs `body` with every outbound socket connection blocked, and restores the original on **every** exit.
 *
 * The patch is installed immediately before the `try`, so nothing can run between the two. Previously the
 * document was constructed in between: a `new JSDOM` exception then left the patch installed for the rest
 * of the worker, changing network behaviour for later tests and burying the original error under
 * follow-on failures.
 */
export const withBlockedSockets = async <T>(
  body: (attempts: BlockedAttempt[]) => Promise<T>,
): Promise<T> => {
  const original = net.Socket.prototype.connect;
  const attempts: BlockedAttempt[] = [];

  net.Socket.prototype.connect = function blocked(...args: unknown[]): never {
    attempts.push({ api: 'socket', detail: JSON.stringify(args[0] ?? null) });

    throw new Error(SOCKET_REFUSAL);
  } as unknown as typeof net.Socket.prototype.connect;

  try {
    return await body(attempts);
  } finally {
    net.Socket.prototype.connect = original;
  }
};

/**
 * Removes `XMLHttpRequest` from a verification window, recording any attempt to construct one.
 *
 * Recording happens before the throw deliberately: an artifact that catches the exception has still tried
 * to open a channel this audit does not control, and the recorded attempt is what fails the audit.
 */
export const blockXmlHttpRequest = (
  window: { XMLHttpRequest: unknown },
  attempts: BlockedAttempt[],
): void => {
  window.XMLHttpRequest = function BlockedXmlHttpRequest(): never {
    attempts.push({ api: 'xhr', detail: 'an XMLHttpRequest was constructed' });

    throw new Error(XHR_REFUSAL);
  };
};
