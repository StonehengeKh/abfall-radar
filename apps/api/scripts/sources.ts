import { systemClock, systemFetch } from '@abfall-radar/data-providers/node';
import { ZodError } from 'zod';
import { inspectSource, keyFor, runSource, selectTargets } from '../src/sources/operations';
import { openPool } from '../src/sources/postgres';
import {
  checkSchema,
  DeclarationConflict,
  SchemaError,
  StalePublication,
} from '../src/sources/store';
import { migrate } from './migrate';

const [command, ...args] = process.argv.slice(2);
const sourceFailure = (error: unknown) => {
  if (error instanceof StalePublication) return 'stale-plan';
  if (error instanceof DeclarationConflict) return error.problem;
  if (error instanceof SchemaError) throw error;
  if (error instanceof ZodError) return 'invalid-source-state';
  if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
    if (error.code === '55P03') return 'lock-timeout';
    if (error.code === '40001' || error.code === '40P01') return 'transaction-conflict';
    if (!/^(22|23|P0)/.test(error.code)) throw error;
    return 'publication-rejected';
  }
  if (error instanceof Error && /connection|socket|timeout/i.test(error.message)) throw error;
  return 'invalid-source-state';
};

const main = async () => {
  if (command !== 'migrate' && command !== 'check' && command !== 'refresh' && command !== 'status')
    throw Error();
  const pool = openPool(
    command === 'migrate'
      ? process.env.SOURCE_MIGRATION_DATABASE_URL
      : command === 'refresh'
        ? process.env.SOURCE_REFRESH_DATABASE_URL
        : process.env.SOURCE_READ_DATABASE_URL,
  );
  try {
    if (command === 'migrate') {
      if (args.length) throw Error();
      await migrate(pool);
      console.log('Source schema is current.');
      return;
    }
    const targets = selectTargets(command === 'status' && !args.length ? ['--all'] : args);
    await checkSchema(pool, command === 'refresh');
    const summary = { succeeded: 0, failed: 0, attention: 0 };
    for (const target of targets) {
      try {
        const report =
          command === 'status'
            ? await inspectSource(pool, target, systemClock)
            : await runSource(pool, target, { fetch: systemFetch, clock: systemClock }, command);
        console.log(JSON.stringify(report));
        summary.succeeded++;
        if ('attention' in report && report.attention) summary.attention++;
      } catch (error) {
        const code = sourceFailure(error);
        console.log(JSON.stringify({ ...keyFor(target), error: { code } }));
        summary.failed++;
      }
    }
    console.log(JSON.stringify({ summary }));
    process.exitCode = summary.failed ? 1 : summary.attention ? 2 : 0;
  } finally {
    await pool.end();
  }
};
try {
  await main();
} catch (error) {
  console.error(
    error instanceof SchemaError
      ? 'Source schema or database privileges incompatible. Verify migrations and role.'
      : 'Source operation stopped. Check scope (--household, --area ID [--edition ID], --all), role, connection and migration history.',
  );
  process.exitCode = 1;
}
