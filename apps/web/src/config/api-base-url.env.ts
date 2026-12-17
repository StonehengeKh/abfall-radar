/**
 * The one configuration-resolution contract shared by the build and its artifact audit.
 *
 * A deployment build and the audit of what it emitted have to agree about two things: which **mode**
 * supplied the configuration, and which **directory** the env files came from. When either was implicit,
 * the two resolved different answers — an audit that read only `process.env` could not see a value in an
 * env file, and one that resolved its mode inside the test module read `.env.test`, which Vitest loads
 * into the environment before a test runs, as though it were a genuine external override.
 *
 * Both are stated here, once, and read the same way by `vite.config.ts` and by
 * `vitest.build-output.config.ts`, in their **configuration** functions — before the test runner can place
 * anything in the environment.
 *
 * **Nothing here names a build output directory.** An earlier version resolved one from the environment
 * and forced `emptyOutDir`, which gave any `ABFALL_RADAR_DIST_DIR` value the power to delete the contents
 * of an arbitrary directory — including through a symlink — on an ordinary `pnpm --filter … build`. The
 * deployment verifier now passes `--outDir` explicitly on the command line for the private directory it
 * created itself, so the destructive capability is gone rather than guarded, and an ordinary build writes
 * to `dist` under the workspace exactly as Vite does by default.
 *
 * Node-only, and deliberately separate from `api-base-url.ts`: it imports `vite`, while that module must
 * stay loadable by Node's own resolver and carries the validation rules the browser bundle's contract
 * mirrors.
 */

import { isAbsolute, join, resolve } from 'node:path';
import { loadEnv } from 'vite';
import { API_BASE_URL_ENV_KEY } from './api-base-url';

/**
 * The mode a deployment build runs under.
 *
 * Render's command is `pnpm --filter @abfall-radar/web build`, and `vite build` defaults to `production`.
 */
export const DEPLOYMENT_MODE = 'production' as const;

/** Where env files are read from, when a caller wants its own directory. Read only; never written to. */
export const ENV_DIR_KEY = 'ABFALL_RADAR_ENV_DIR' as const;

/** Which emitted artifact the audit inspects. Read only: no build ever writes to it. */
export const ARTIFACT_DIR_KEY = 'ABFALL_RADAR_ARTIFACT_DIR' as const;

/**
 * The mode an artifact was built with, taken from an **explicit** `--mode` and nothing else.
 *
 * `vite build` states its mode on the command line, and so does the audit. What the audit must not do is
 * infer the artifact's mode from the *runner's* mode: Vitest's is `test` by default, which describes the
 * runner. Mapping that one value to production was the previous fix, and it made `--mode test` — a mode a
 * build can legitimately be made in — impossible to audit, because the explicit request was indistinguish-
 * able from the default and was rewritten.
 *
 * Reading the command line removes the ambiguity without reserving any literal mode name: an explicit
 * `--mode X` is honoured for every X, and absent one, the deployed default applies.
 */
export const resolveArtifactMode = (argv: readonly string[] = process.argv): string => {
  for (const [index, argument] of argv.entries()) {
    if (argument === '--mode') {
      const value = argv[index + 1];

      if (value !== undefined && !value.startsWith('-')) {
        return value;
      }
    }

    if (argument.startsWith('--mode=')) {
      return argument.slice('--mode='.length);
    }
  }

  return DEPLOYMENT_MODE;
};

/** An override path, resolved against the repository, or `undefined` when none is set. */
const overrideDirectory = (key: string, environment: NodeJS.ProcessEnv): string | undefined => {
  const value = environment[key];

  if (value === undefined || value === '') {
    return undefined;
  }

  return isAbsolute(value) ? value : resolve(value);
};

/**
 * Where env files are read from: the workspace itself, unless an invocation named its own directory.
 *
 * The deployment verifier names a private temporary directory, which is what lets it run its fixtures
 * without reading or writing anything in `apps/web` — including a developer's own env files, which it
 * neither depends on nor disturbs.
 */
export const resolveEnvDir = (workspaceRoot: string, environment = process.env): string =>
  overrideDirectory(ENV_DIR_KEY, environment) ?? workspaceRoot;

/**
 * Which emitted artifact the audit reads: `dist` under the workspace, or one a caller names.
 *
 * Only ever **read**. The verifier points this at the directory it built into; an ordinary audit inspects
 * the ordinary build. Nothing resolved here is emptied, removed or written to.
 */
export const resolveArtifactDir = (workspaceRoot: string, environment = process.env): string =>
  overrideDirectory(ARTIFACT_DIR_KEY, environment) ?? join(workspaceRoot, 'dist');

/**
 * The raw value, before any normalization — `undefined` when nothing configured one.
 *
 * `loadEnv` is Vite's own loader, so precedence is Vite's and is not restated: mode-specific files beat
 * generic ones, `.local` beats committed, and a variable already in the process environment beats every
 * file. Vite's dotenv expansion is part of that value's semantics.
 *
 * The prefix is the full variable name, and the result is then **indexed by the exact key**. `loadEnv`
 * matches by prefix, so a neighbouring `VITE_API_BASE_URL_LONG` can appear in what it returns; selecting
 * the exact key is what keeps that value — and every other variable — out of the build and the bundle.
 *
 * Raw on purpose: the contract is that the value is judged on the bytes supplied, so this hands back what
 * it found and leaves every verdict to `readApiBaseUrl` and, independently, to `parseApiBaseUrl`.
 */
export const resolveApiBaseUrl = (mode: string, envDir: string): string | undefined =>
  loadEnv(mode, envDir, API_BASE_URL_ENV_KEY)[API_BASE_URL_ENV_KEY];
