import { appendFileSync } from 'node:fs';
import { systemClock, systemFetch } from '@abfall-radar/data-providers/node';
import { sourceFailure } from '../src/sources/failure';
import { inspectSource, keyFor, runSource, selectTargets } from '../src/sources/operations';
import { openPool } from '../src/sources/postgres';
import { Busy, dueExit, exclusive, runDue, type Trigger } from '../src/sources/runner';
import { checkSchema, SchemaError } from '../src/sources/store';
import { maintain } from './maintain';
import { migrate } from './migrate';

const [command, ...args] = process.argv.slice(2);
const trigger: Trigger = {
  kind:
    process.env.GITHUB_EVENT_NAME === 'schedule'
      ? 'schedule'
      : process.env.GITHUB_EVENT_NAME === 'workflow_dispatch'
        ? 'manual'
        : 'local',
  externalId: /^\d{1,32}$/.test(process.env.GITHUB_RUN_ID ?? '')
    ? String(process.env.GITHUB_RUN_ID)
    : 'local',
};
const summaryLine = (line: string) => {
  const path = process.env.GITHUB_STEP_SUMMARY;
  if (path) appendFileSync(path, `${line}\n`);
};
const emit = (item: Record<string, unknown>) => {
  const json = JSON.stringify(item);
  console.log(json);
  if (item.summary) {
    summaryLine('### Totals');
    summaryLine(
      Object.entries(item.summary)
        .map(([k, v]) => `**${k}** ${v}`)
        .join(' · '),
    );
    return;
  }
  if (item.scope) {
    // Scope identifiers are from the registry. Municipal text is confined
    // to indented code blocks. Full diffs and hashes remain in the CLI log.
    const resources = Array.isArray(item.resources) ? item.resources : [];
    const flags = [
      item.advisory ? 'owner review requested' : '',
      item.blocked ? 'blocked' : '',
      item.error ? 'error' : '',
      item.checked ? 'checked' : item.due ? 'due' : 'not due',
      item.overdue ? 'overdue at start' : '',
    ].filter(Boolean);
    summaryLine(`#### ${item.provider} / ${item.scope} · ${flags.join(' · ')}`);
    const compact = {
      ...item,
      changes: undefined,
      deadlines: undefined,
      resources: undefined,
      issues: item.advisory ? undefined : item.issues,
    };
    summaryLine(`    ${JSON.stringify(compact).replaceAll('<', '\\u003c').slice(0, 4800)}`);
    if (item.advisory && Array.isArray(item.issues)) {
      for (const issue of item.issues)
        summaryLine(`    ${JSON.stringify(issue).replaceAll('<', '\\u003c')}`);
    }
    for (const r of resources) {
      const row = [
        r.id,
        r.status,
        r.reason,
        r.pending,
        `attempt ${r.attemptedAt}`,
        `verified ${r.checkedAt ?? 'never'}`,
        `due ${r.nextDue}`,
        r.retryAt ? `retry ${r.retryAt}` : null,
      ];
      summaryLine(
        '    ' +
          row
            .filter(Boolean)
            .join(' · ')
            .replace(/[\r\n]/g, ' ')
            .slice(0, 512),
      );
    }
    summaryLine('');
    return;
  }
  summaryLine(`    ${json}`);
};
const main = async () => {
  if (command === 'maintain') {
    const apply = args.at(-1) === '--apply';
    if (apply) args.pop();
    if (args.length && (args.length !== 2 || args[0] !== '--days' || !/^\d+$/.test(args[1] ?? '')))
      throw Error();
    const pool = openPool(
      apply ? process.env.SOURCE_MIGRATION_DATABASE_URL : process.env.SOURCE_READ_DATABASE_URL,
    );
    try {
      emit(await maintain(pool, Number(args[1] ?? 90), apply));
    } finally {
      await pool.end();
    }
    return;
  }
  if (command !== 'migrate' && command !== 'check' && command !== 'refresh' && command !== 'status')
    throw Error();
  const due =
    command !== 'migrate' &&
    ((!args.length && command !== 'status') || (args.length === 1 && args[0] === '--due'));
  if (due) {
    summaryLine(`## Source ${command} · ${trigger.kind} · ${trigger.externalId}`);
    if (command !== 'status' && process.env.SOURCE_REFRESH_ENABLED !== 'true') {
      emit({ enabled: false, trigger, skipped: 'disabled, no checks performed' });
      return;
    }
  }
  if (
    due &&
    !(command === 'refresh'
      ? process.env.SOURCE_REFRESH_DATABASE_URL
      : process.env.SOURCE_READ_DATABASE_URL)
  ) {
    const message =
      command === 'refresh'
        ? 'Missing SOURCE_REFRESH_DATABASE_URL.'
        : 'Missing SOURCE_READ_DATABASE_URL.';
    summaryLine(message);
    console.error(message);
    process.exitCode = 1;
    return;
  }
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
    if (due) {
      const summary = await runDue(
        pool,
        { fetch: systemFetch, clock: systemClock },
        command,
        trigger,
        emit,
      );
      process.exitCode = dueExit(summary);
      return;
    }
    const targets = selectTargets(command === 'status' && !args.length ? ['--all'] : args);
    const execute = async () => {
      if (command !== 'refresh') await checkSchema(pool, false);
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
    };
    if (command === 'refresh') await exclusive(pool, execute);
    else await execute();
  } finally {
    await pool.end();
  }
};
try {
  await main();
} catch (error) {
  const diagnostic =
    error instanceof Busy
      ? 'Source publisher already running.'
      : error instanceof SchemaError
        ? 'Source schema or database privileges incompatible. Verify migrations and role.'
        : command === 'maintain'
          ? 'Maintenance stopped. Expected [--days 30..3650] [--apply]. Check reader (preview), migration role (apply), active publishers and schema.'
          : 'Source operation stopped. Check scope (--household, --area ID [--edition ID], --all), role, connection and migration history.';
  console.error(diagnostic);
  summaryLine(diagnostic);
  process.exitCode = 1;
}
