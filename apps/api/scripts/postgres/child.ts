import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import type { Cluster } from './cluster';

export const child = async (
  cluster: Cluster,
  release: string,
  script: string,
  ...args: string[]
) => {
  const proc = spawn(
    process.execPath,
    [
      '--import',
      'tsx',
      '--import',
      './scripts/postgres/release.ts',
      `scripts/${script}.ts`,
      ...args,
    ],
    {
      cwd: new URL('../../', import.meta.url),
      env: {
        PATH: process.env.PATH,
        TEST_RELEASE: release,
        SOURCE_REFRESH_ENABLED: release === 'batch' ? 'true' : 'false',
        SOURCE_READ_DATABASE_URL: cluster.readUrl,
        SOURCE_REFRESH_DATABASE_URL: cluster.writeUrl,
      },
    },
  );
  let out = '',
    err = '';
  proc.stdout.on('data', (s) => {
    out += s;
  });
  proc.stderr.on('data', (s) => {
    err += s;
  });
  const [code] = await once(proc, 'close');
  assert(typeof code === 'number');
  assert(!/postgres(ql)?:\/\//i.test(out + err));
  return { code, err: err.trim(), lines: out.trim().split('\n').filter(Boolean) };
};
