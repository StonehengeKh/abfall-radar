import { buildApp } from '../../src/app';
import { sourceConfig } from '../../src/sources/config';
import { fixture } from './fixtures';

// A real HTTP server with a controlled clock. This test entry point is
// deliberately separate from server.ts and never included in the build.
const at = process.env.TEST_INSTANT;
if (!at) throw Error('Missing test clock.');
const app = await buildApp(
  {
    nodeEnv: 'test',
    docsEnabled: false,
    allowedOrigins: [],
    logLevel: 'silent',
    ...sourceConfig(process.env),
  },
  {
    providerRuntime: process.env.TEST_ICS
      ? fixture(at, process.env.TEST_ICS)
      : {
          clock: { now: () => new Date(at) },
          fetch: async () => {
            process.exit(2);
          },
        },
  },
);
process.once('disconnect', async () => {
  await app.close();
});
process.send?.(await app.listen({ host: '127.0.0.1', port: 0 }));
