/**
 * The slice of `jsdom` the emitted-artifact verifier uses.
 *
 * `jsdom` ships no type declarations, and `@types/jsdom` is a dependency this repository does not need:
 * the audit constructs one document, supplies `fetch`, `matchMedia` and `scrollTo`, evaluates the shipped
 * entry module inside it and closes it again. Declaring exactly that is smaller than the dependency and
 * states the surface the verifier is allowed to rely on.
 *
 * Vitest's own jsdom environment is configured `runScripts: 'outside-only'`, deliberately, so the static
 * scan never executes what it parses. The behavioural check needs a document that *does* run a script, so
 * it builds its own rather than loosening that setting for everything.
 */
declare module 'jsdom' {
  /**
   * A request on its way out of a jsdom document: subresources, `XMLHttpRequest` and `WebSocket` alike.
   *
   * Every one of them passes through `resources.interceptors` before any dispatcher, which is what lets
   * the audit answer from the artifact and refuse everything else at a single point, instead of trying to
   * replace each network-capable API by name.
   */
  export interface InterceptedRequest {
    readonly url: string;
    readonly method: string;
  }

  export type Interceptor = (request: InterceptedRequest) => Response | Promise<Response> | null;

  export function requestInterceptor(
    handler: (request: InterceptedRequest) => Response | Promise<Response> | null,
  ): Interceptor;

  export interface ConstructorOptions {
    readonly url?: string;
    readonly runScripts?: 'dangerously' | 'outside-only';
    readonly pretendToBeVisual?: boolean;
    readonly resources?: 'usable' | { readonly interceptors?: readonly Interceptor[] };
  }

  export class JSDOM {
    constructor(html: string, options?: ConstructorOptions);

    readonly window: Window & typeof globalThis;
  }
}
