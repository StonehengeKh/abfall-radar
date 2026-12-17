// @vitest-environment node
/**
 * The offline guarantee's two mechanisms, tested on their own.
 *
 * `withBlockedSockets` replaces a **process-wide** prototype method, so the property that matters most is
 * not what it blocks but that it always gives it back. It did not: the audit installed the patch, then
 * constructed the jsdom document, and only entered its `finally` once construction had succeeded. A
 * constructor exception therefore left the patch installed for the rest of the worker, changing network
 * behaviour for every later test and burying the original error under follow-on failures.
 *
 * Each case below asserts restoration **in this worker**, by identity against the function captured before
 * the call — the exact original, not an equivalent one.
 */

import net from 'node:net';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import {
  type BlockedAttempt,
  blockXmlHttpRequest,
  withBlockedSockets,
} from '@/src/test/offline-window';

/** The real implementation, captured once, before anything here runs. */
const ORIGINAL_CONNECT = net.Socket.prototype.connect;

describe('withBlockedSockets', () => {
  it('restores the exact original implementation after a successful run', async () => {
    const result = await withBlockedSockets(async () => 'done');

    expect(result).toBe('done');
    expect(net.Socket.prototype.connect).toBe(ORIGINAL_CONNECT);
  });

  it('blocks and records a connection attempt while it is installed', async () => {
    const recorded = await withBlockedSockets(async (attempts) => {
      // Where the document's own machinery would reach the network.
      expect(() => new net.Socket().connect({ port: 9, host: '127.0.0.1' })).toThrow(
        /does not permit network access/,
      );

      return [...attempts];
    });

    expect(recorded.map((attempt) => attempt.api)).toEqual(['socket']);
    expect(net.Socket.prototype.connect).toBe(ORIGINAL_CONNECT);
  });

  /*
   * The regression. In the harness this is `new JSDOM(…)` throwing: the first thing the body does, before
   * it has awaited anything or created a document it could close.
   */
  it('restores after a failure at document construction, and reports that failure', async () => {
    const construction = new Error('injected JSDOM constructor failure');

    await expect(
      withBlockedSockets(async () => {
        throw construction;
      }),
    ).rejects.toBe(construction);

    expect(net.Socket.prototype.connect).toBe(ORIGINAL_CONNECT);
  });

  it('restores after the application fails partway through the run', async () => {
    const execution = new Error('injected application failure');

    await expect(
      withBlockedSockets(async () => {
        await new Promise((settle) => setTimeout(settle, 5));

        throw execution;
      }),
    ).rejects.toBe(execution);

    expect(net.Socket.prototype.connect).toBe(ORIGINAL_CONNECT);
  });

  it('restores even when the body’s own cleanup throws', async () => {
    /*
     * In the harness this is `dom.window.close()` failing. The harness swallows that, precisely so a
     * cleanup failure cannot replace the verification result; here it is allowed to escape, to show that
     * restoration still happens when it does.
     */
    const cleanup = new Error('injected window.close failure');
    const closeThatFails = (): void => {
      throw cleanup;
    };

    await expect(
      withBlockedSockets(async () => {
        try {
          return 'never read';
        } finally {
          closeThatFails();
        }
      }),
    ).rejects.toBe(cleanup);

    // Restoration is in an outer `finally`, so a cleanup failure cannot reach past it.
    expect(net.Socket.prototype.connect).toBe(ORIGINAL_CONNECT);
  });

  it('nests without losing the original, so one guarded run inside another is still safe', async () => {
    await withBlockedSockets(async () => {
      await withBlockedSockets(async () => undefined);
    });

    expect(net.Socket.prototype.connect).toBe(ORIGINAL_CONNECT);
  });
});

describe('blockXmlHttpRequest', () => {
  const windowLike = (): { XMLHttpRequest: unknown } => ({ XMLHttpRequest: class Original {} });

  it('refuses construction, which is what stops a synchronous request reaching its worker', () => {
    const attempts: BlockedAttempt[] = [];
    const window = windowLike();

    blockXmlHttpRequest(window, attempts);

    const Constructor = window.XMLHttpRequest as new () => unknown;

    expect(() => new Constructor()).toThrow(/does not permit XMLHttpRequest/);
    expect(attempts).toEqual([{ api: 'xhr', detail: 'an XMLHttpRequest was constructed' }]);
  });

  it('records the attempt even when the artifact swallows the exception', () => {
    /*
     * The audit fails on the record, not on the exception. An artifact that wraps its request in
     * `try/catch` has still tried to open a channel this audit does not control.
     */
    const attempts: BlockedAttempt[] = [];
    const window = windowLike();

    blockXmlHttpRequest(window, attempts);

    const Constructor = window.XMLHttpRequest as new () => unknown;

    try {
      new Constructor();
    } catch {
      // Exactly what a hostile or careless bundle would do.
    }

    expect(attempts).toHaveLength(1);
  });

  it('is scoped to the window it is given, never to this process', () => {
    const attempts: BlockedAttempt[] = [];
    const first = windowLike();
    const second = windowLike();
    const untouched = second.XMLHttpRequest;

    blockXmlHttpRequest(first, attempts);

    expect(second.XMLHttpRequest).toBe(untouched);
    expect(globalThis.XMLHttpRequest).toBeUndefined();
  });
});

/**
 * The inertness the emitted-artifact audit depends on.
 *
 * `runScripts: 'dangerously'` executes inline scripts **synchronously during construction**, before any
 * guard can be installed — which is how an inline synchronous `XMLHttpRequest` in emitted HTML reached a
 * real listener while the audit was still setting up. The audit therefore parses with `outside-only` and
 * evaluates only the one entry asset it has already checked. These pin that behaviour, so a jsdom upgrade
 * that changed it fails here rather than quietly reopening the hole.
 */
describe('an inert verification document', () => {
  const PAGE = 'https://audited-page.example/';
  const withInlineScript = (marker: string) =>
    `<!doctype html><html><head><script>globalThis.${marker} = true;</script></head><body><div id="root"></div></body></html>`;

  it('does not run the document’s own inline scripts', () => {
    const dom = new JSDOM(withInlineScript('inlineRan'), {
      url: PAGE,
      runScripts: 'outside-only',
    });

    try {
      expect((dom.window as unknown as Record<string, unknown>).inlineRan).toBeUndefined();
    } finally {
      dom.window.close();
    }
  });

  it('does not run a script element added to the document either', () => {
    const dom = new JSDOM('<!doctype html><html><body></body></html>', {
      url: PAGE,
      runScripts: 'outside-only',
    });

    try {
      const script = dom.window.document.createElement('script');

      script.textContent = 'globalThis.appendedRan = true;';
      dom.window.document.body.appendChild(script);

      expect((dom.window as unknown as Record<string, unknown>).appendedRan).toBeUndefined();
    } finally {
      dom.window.close();
    }
  });

  it('still lets the audit execute the one asset it has checked, in the window’s scope', () => {
    const dom = new JSDOM(withInlineScript('inlineRan'), {
      url: PAGE,
      runScripts: 'outside-only',
    });

    try {
      dom.window.eval('globalThis.entryRan = document.getElementById("root") !== null;');

      const scope = dom.window as unknown as Record<string, unknown>;

      // The entry ran and saw the emitted document; the document's own script still did not.
      expect(scope.entryRan).toBe(true);
      expect(scope.inlineRan).toBeUndefined();
    } finally {
      dom.window.close();
    }
  });
});
