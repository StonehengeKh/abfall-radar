// @vitest-environment node
/**
 * How the build finds `VITE_API_BASE_URL` — over isolated env directories, never the repository's own.
 *
 * The defect these cover: both the validator and the bundle definition read `process.env` alone, so a
 * value supplied the ordinary Vite way — an env file — was invisible. The build emitted a same-origin
 * bundle, exited 0, and an invalid value in the same file was never refused.
 *
 * Every case writes into a fresh `mkdtemp` directory and passes it as `envDir`. Nothing here creates,
 * reads or removes `apps/web/.env*`.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { API_BASE_URL_ENV_KEY, readApiBaseUrl } from '@/src/config/api-base-url';
import {
  ARTIFACT_DIR_KEY,
  DEPLOYMENT_MODE,
  ENV_DIR_KEY,
  resolveApiBaseUrl,
  resolveArtifactDir,
  resolveArtifactMode,
  resolveEnvDir,
} from '@/src/config/api-base-url.env';

const ORIGIN = 'https://api.example.test';

const directories: string[] = [];

/** A throwaway env directory containing exactly the given files. */
const envDir = (files: Readonly<Record<string, string>>): string => {
  const directory = mkdtempSync(join(tmpdir(), 'abfall-radar-env-'));

  directories.push(directory);

  for (const [name, contents] of Object.entries(files)) {
    writeFileSync(join(directory, name), contents, 'utf8');
  }

  return directory;
};

let original: string | undefined;

beforeEach(() => {
  original = process.env[API_BASE_URL_ENV_KEY];
  delete process.env[API_BASE_URL_ENV_KEY];
});

afterEach(() => {
  if (original === undefined) {
    delete process.env[API_BASE_URL_ENV_KEY];
  } else {
    process.env[API_BASE_URL_ENV_KEY] = original;
  }

  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('resolving the configured API origin', () => {
  it('finds nothing when nothing configured it', () => {
    expect(resolveApiBaseUrl(DEPLOYMENT_MODE, envDir({}))).toBeUndefined();
    expect(readApiBaseUrl(resolveApiBaseUrl(DEPLOYMENT_MODE, envDir({}))).kind).toBe('unset');
  });

  it.each([
    ['.env'],
    ['.env.local'],
    [`.env.${DEPLOYMENT_MODE}`],
    [`.env.${DEPLOYMENT_MODE}.local`],
  ])('reads a value supplied only through %s', (name) => {
    const directory = envDir({ [name]: `${API_BASE_URL_ENV_KEY}=${ORIGIN}\n` });

    expect(resolveApiBaseUrl(DEPLOYMENT_MODE, directory)).toBe(ORIGIN);
    expect(readApiBaseUrl(resolveApiBaseUrl(DEPLOYMENT_MODE, directory))).toEqual({
      kind: 'configured',
      origin: ORIGIN,
    });
  });

  it('hands back an invalid env-file value raw, so the build refuses it', () => {
    const directory = envDir({
      [`.env.${DEPLOYMENT_MODE}`]: `${API_BASE_URL_ENV_KEY}=${ORIGIN}/bad\n`,
    });

    // The whole point: it is *found*, and then judged. Previously it was never found, so never judged.
    expect(resolveApiBaseUrl(DEPLOYMENT_MODE, directory)).toBe(`${ORIGIN}/bad`);
    expect(readApiBaseUrl(resolveApiBaseUrl(DEPLOYMENT_MODE, directory))).toEqual({
      kind: 'invalid',
      value: `${ORIGIN}/bad`,
      rejection: 'path_present',
    });
  });

  describe('precedence, when more than one source names it', () => {
    it('prefers the mode-specific file over the generic one', () => {
      const directory = envDir({
        '.env': `${API_BASE_URL_ENV_KEY}=https://generic.example.test\n`,
        [`.env.${DEPLOYMENT_MODE}`]: `${API_BASE_URL_ENV_KEY}=${ORIGIN}\n`,
      });

      expect(resolveApiBaseUrl(DEPLOYMENT_MODE, directory)).toBe(ORIGIN);
    });

    it('prefers the local override over the committed file', () => {
      const directory = envDir({
        [`.env.${DEPLOYMENT_MODE}`]: `${API_BASE_URL_ENV_KEY}=https://committed.example.test\n`,
        [`.env.${DEPLOYMENT_MODE}.local`]: `${API_BASE_URL_ENV_KEY}=${ORIGIN}\n`,
      });

      expect(resolveApiBaseUrl(DEPLOYMENT_MODE, directory)).toBe(ORIGIN);
    });

    it('lets the process environment win over every file, which is what the host supplies', () => {
      const directory = envDir({
        '.env': `${API_BASE_URL_ENV_KEY}=https://generic.example.test\n`,
        [`.env.${DEPLOYMENT_MODE}`]: `${API_BASE_URL_ENV_KEY}=https://mode.example.test\n`,
        [`.env.${DEPLOYMENT_MODE}.local`]: `${API_BASE_URL_ENV_KEY}=https://local.example.test\n`,
      });

      process.env[API_BASE_URL_ENV_KEY] = ORIGIN;

      expect(resolveApiBaseUrl(DEPLOYMENT_MODE, directory)).toBe(ORIGIN);
    });
  });

  describe('mode selection', () => {
    it('ignores another mode’s file', () => {
      const directory = envDir({ '.env.development': `${API_BASE_URL_ENV_KEY}=${ORIGIN}\n` });

      expect(resolveApiBaseUrl(DEPLOYMENT_MODE, directory)).toBeUndefined();
      expect(resolveApiBaseUrl('development', directory)).toBe(ORIGIN);
    });

    it('builds for production by default, which is the command Render runs', () => {
      expect(DEPLOYMENT_MODE).toBe('production');
    });
  });

  describe('which mode an artifact was built with', () => {
    it('is the deployed default when no mode was asked for', () => {
      /*
       * Vitest's own mode is `test`, which describes the runner. Reading the runner's mode and mapping
       * that one literal to production was the previous fix; it made `--mode test` — a mode a build can
       * legitimately be made in — impossible to audit, because the explicit request was rewritten. Only
       * an explicit `--mode` counts here, so no mode name is reserved.
       */
      expect(resolveArtifactMode(['node', 'vitest', 'run'])).toBe(DEPLOYMENT_MODE);
    });

    it.each(['production', 'pilot', 'staging', 'development', 'test'])(
      'honours an explicit --mode %s, so a build and its audit pair on the same mode',
      (mode) => {
        expect(resolveArtifactMode(['node', 'vitest', 'run', '--mode', mode])).toBe(mode);
        expect(resolveArtifactMode(['node', 'vitest', 'run', `--mode=${mode}`])).toBe(mode);
      },
    );

    it('ignores a --mode with no value', () => {
      expect(resolveArtifactMode(['node', 'vitest', 'run', '--mode'])).toBe(DEPLOYMENT_MODE);
      expect(resolveArtifactMode(['node', 'vitest', 'run', '--mode', '--reporter'])).toBe(
        DEPLOYMENT_MODE,
      );
    });
  });

  describe('which directories a build and its audit use', () => {
    const ROOT = '/repo/apps/web';

    it('defaults to the workspace and its dist', () => {
      expect(resolveEnvDir(ROOT, {})).toBe(ROOT);
      expect(resolveArtifactDir(ROOT, {})).toBe(join(ROOT, 'dist'));
    });

    it('takes an absolute override, which is what the deployment verifier names', () => {
      expect(resolveEnvDir(ROOT, { [ENV_DIR_KEY]: '/tmp/case/env' })).toBe('/tmp/case/env');
      expect(resolveArtifactDir(ROOT, { [ARTIFACT_DIR_KEY]: '/tmp/case/out/dist' })).toBe(
        '/tmp/case/out/dist',
      );
    });

    it.each(['', undefined])('ignores %j and falls back to the workspace', (value) => {
      expect(resolveEnvDir(ROOT, { [ENV_DIR_KEY]: value })).toBe(ROOT);
      expect(resolveArtifactDir(ROOT, { [ARTIFACT_DIR_KEY]: value })).toBe(join(ROOT, 'dist'));
    });

    it('does not let one override stand in for the other', () => {
      expect(resolveArtifactDir(ROOT, { [ENV_DIR_KEY]: '/tmp/case/env' })).toBe(join(ROOT, 'dist'));
      expect(resolveEnvDir(ROOT, { [ARTIFACT_DIR_KEY]: '/tmp/case/out/dist' })).toBe(ROOT);
    });
  });

  it('selects the exact key, not a neighbour the prefix also matches', () => {
    /*
     * `loadEnv` matches by prefix, so the full variable name still matches longer names. The helper
     * indexes the exact key, which is what keeps a neighbouring value out of the build and the bundle.
     */
    const directory = envDir({
      '.env': ['VITE_API_BASE_URL_LONG=https://neighbour.example.test', ''].join('\n'),
    });

    expect(resolveApiBaseUrl(DEPLOYMENT_MODE, directory)).toBeUndefined();
  });

  it('reads this one variable and nothing else from the environment', () => {
    /*
     * The prefix is the full variable name, so no other `VITE_` variable — and nothing unprefixed — is
     * returned here. Anything this function handed back could reach the bundle through `define`.
     */
    const directory = envDir({
      '.env': [
        `${API_BASE_URL_ENV_KEY}=${ORIGIN}`,
        'VITE_SOMETHING_ELSE=https://other.example.test',
        'DATABASE_PASSWORD=hunter2',
        '',
      ].join('\n'),
    });

    expect(resolveApiBaseUrl(DEPLOYMENT_MODE, directory)).toBe(ORIGIN);
  });
});
