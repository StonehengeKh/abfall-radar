import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { CollectionEventListResponseSchema } from '@abfall-radar/api-client';
import { route } from './fixtures';

export const startApi = async (
  at: string,
  config: { readUrl: string; release?: string } | { local: string },
) => {
  const child = fork(new URL('./api-process.ts', import.meta.url), [], {
    execArgv: [
      '--import',
      'tsx',
      ...('release' in config ? ['--import', './scripts/postgres/release.ts'] : []),
    ],
    cwd: new URL('../../', import.meta.url),
    env: {
      PATH: process.env.PATH,
      TEST_INSTANT: at,
      TEST_RELEASE: 'release' in config ? config.release : undefined,
      ...('readUrl' in config
        ? { SOURCE_STORAGE: 'postgres', SOURCE_READ_DATABASE_URL: config.readUrl }
        : { SOURCE_STORAGE: 'local', TEST_ICS: config.local }),
    },
  });
  const exited = once(child, 'exit');
  const result = await Promise.race([once(child, 'message'), exited]);
  const address: unknown = result[0];
  assert(typeof address === 'string', 'API exited before listening');
  return {
    address,
    get: async (from: string, to = from, status = 200) => {
      const response = await fetch(address + route(from, to));
      assert.equal(response.status, status);
      return response;
    },
    events: async (from: string, to = from) => {
      const response = await fetch(address + route(from, to));
      assert.equal(response.status, 200);
      return CollectionEventListResponseSchema.parse(await response.json());
    },
    close: async () => {
      if (child.connected) child.disconnect();
      const [code] = await exited;
      assert.equal(code, 0);
    },
  };
};
