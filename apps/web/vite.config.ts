import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import {
  type ApiBaseUrlConfiguration,
  describeInvalidApiBaseUrl,
  readApiBaseUrl,
} from './src/config/api-base-url';
import { resolveApiBaseUrl, resolveEnvDir } from './src/config/api-base-url.env';

/** The workspace root. `@/` resolves here, matching `apps/extension`'s established convention. */
const WORKSPACE_ROOT = fileURLToPath(new URL('.', import.meta.url));

/**
 * The only development API target. It is build tooling, never production source: Vite consumes it in
 * the dev-server process and it does not enter the module graph a production build emits.
 */
export const DEVELOPMENT_API_TARGET = 'http://127.0.0.1:3000';

/**
 * Segment-aware, so `/api`, `/api/`, and `/api/v1/…` are proxied while `/apiary` and `/api-old` are not.
 * A plain `/api` key would match both by prefix.
 */
export const API_PROXY_CONTEXT = '^/api(?:/|$)';

/**
 * Refuses an unusable API origin **before** the build emits anything.
 *
 * Vite inlines `VITE_API_BASE_URL` into the bundle without looking at it, so a malformed value used to
 * build cleanly, deploy successfully, and only fail when a browser ran the bundle — at which point the
 * deployment already reported success. `buildStart` runs before any chunk is written, so a bad value
 * stops the build instead of producing an artifact that cannot construct an API client.
 *
 * Unset stays unset: no configuration is not a configuration error, and the application falls back to
 * the site's own origin exactly as it always has.
 */
const validateApiBaseUrl = (configuration: ApiBaseUrlConfiguration): Plugin => ({
  name: 'abfall-radar:validate-api-base-url',
  // `pre` so it runs ahead of the framework plugins; `buildStart` so nothing has been emitted yet.
  enforce: 'pre',
  buildStart() {
    if (configuration.kind === 'invalid') {
      // The reason only: `describeInvalidApiBaseUrl` never echoes the value into a build log.
      this.error(describeInvalidApiBaseUrl(configuration.rejection));
    }
  },
});

/**
 * What the bundle actually carries: the **normalized** origin, never the spelling that was typed.
 *
 * Vite inlines `import.meta.env.VITE_API_BASE_URL` verbatim, so `HTTPS://API.Example` — a value the
 * shared parser happily accepts and normalizes — shipped as that exact string. The runtime then
 * normalized it on every load, and the emitted-artifact audit, which expects the one origin this build
 * is allowed to contact, saw a URL it did not recognise and failed a correctly configured build.
 *
 * Defining the normalized value fixes both: the artifact contains exactly the origin the audit expects,
 * and two spellings of one origin produce byte-identical bundles. An unset or invalid value defines
 * `undefined`; invalid never reaches here, because `buildStart` has already failed the build.
 */
const apiBaseUrlDefinition = (configuration: ApiBaseUrlConfiguration): Record<string, string> => ({
  'import.meta.env.VITE_API_BASE_URL': JSON.stringify(
    configuration.kind === 'configured' ? configuration.origin : undefined,
  ),
});

export default defineConfig(({ mode }) => {
  /*
   * Resolved **once**, here, and handed to both consumers.
   *
   * The validator and the definition used to read the environment independently. Even reading the same
   * source twice is a seam where the thing that refuses a value and the thing that ships it can disagree;
   * one call removes the seam, and `mode` is what selects `.env.production` over `.env.development`.
   *
   * The env directory comes from the same contract, so one deployment-verifier invocation can build from
   * its own private directory without reading this workspace's env files. Unset — which is every ordinary
   * build, including Render's — it is this workspace.
   *
   * There is deliberately **no** output-directory setting here. Resolving one from the environment and
   * forcing `emptyOutDir` let any value of that variable delete the contents of an arbitrary directory,
   * symlinks included, on an ordinary build. The verifier passes `--outDir` on the command line for a
   * directory it created, so `dist` under this workspace is the only output this configuration names.
   */
  const envDir = resolveEnvDir(WORKSPACE_ROOT);
  const configuration = readApiBaseUrl(resolveApiBaseUrl(mode, envDir));

  return {
    root: WORKSPACE_ROOT,
    envDir,
    // Nothing is copied verbatim into the build: every shipped file is an audited module output.
    publicDir: false,
    plugins: [validateApiBaseUrl(configuration), react(), tailwindcss()],
    define: apiBaseUrlDefinition(configuration),
    resolve: {
      alias: {
        '@': WORKSPACE_ROOT,
      },
    },
    server: {
      proxy: {
        [API_PROXY_CONTEXT]: {
          target: DEVELOPMENT_API_TARGET,
          changeOrigin: false,
        },
      },
    },
  };
});
