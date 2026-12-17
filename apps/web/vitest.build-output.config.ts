import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import {
  resolveApiBaseUrl,
  resolveArtifactDir,
  resolveArtifactMode,
  resolveEnvDir,
} from './src/config/api-base-url.env';

const WORKSPACE_ROOT = fileURLToPath(new URL('.', import.meta.url));

/**
 * The emitted-artifact verifier's own runner.
 *
 * It includes only the dist-reading entry and must be reached through Turbo, whose declared `dependsOn`
 * guarantees a fresh web build first. The static scan runs under `runScripts: 'outside-only'`, so nothing
 * it parses can execute; the behavioural check builds its own document, with its own request interceptor,
 * and is the only thing that runs the artifact.
 *
 * **The artifact's mode and directory are resolved here, not in the test.** Vitest loads `.env.test` into
 * the process environment before a test module runs, and a resolver in the test cannot tell such a value
 * from a genuine external override. A configuration function runs first, so what it reads is what the
 * build saw.
 *
 * The mode comes from an explicit `--mode` on this command line, never from Vitest's own default, so
 * `vite build --mode X` is audited with `test:build-output --mode X` for every X — including `test`,
 * which the previous mapping rewrote to production and therefore made un-auditable.
 */
const ARTIFACT_MODE = resolveArtifactMode();
const CONFIGURED = resolveApiBaseUrl(ARTIFACT_MODE, resolveEnvDir(WORKSPACE_ROOT));

export default defineConfig({
  resolve: {
    alias: {
      '@': WORKSPACE_ROOT,
    },
  },
  test: {
    include: ['src/test/build-output.verify.ts'],
    environment: 'jsdom',
    environmentOptions: {
      jsdom: {
        runScripts: 'outside-only',
      },
    },
    /*
     * Longer than the harness's own deadline for the application's first request. With the 5-second
     * default, a slow run failed on the timeout before reaching the assertion that would have said what
     * was actually wrong.
     */
    testTimeout: 30_000,
    /*
     * Handed to the test as data. `null` is "nothing configured", which is a different artifact from one
     * configured with a value this audit must then refuse, so the two are never collapsed.
     */
    provide: {
      artifact: {
        mode: ARTIFACT_MODE,
        distDir: resolveArtifactDir(WORKSPACE_ROOT),
        configured: CONFIGURED ?? null,
      },
    },
  },
});
