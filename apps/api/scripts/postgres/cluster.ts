import { execFileSync } from 'node:child_process';
import { appendFile, mkdtemp, rm } from 'node:fs/promises';
import type { Pool } from 'pg';
import { openPool } from '../../src/sources/postgres';

export interface Cluster {
  admin: Pool;
  migration: Pool;
  writer: Pool;
  reader: Pool;
  readUrl: string;
  writeUrl: string;
  migrationUrl: string;
}

// Never use caller-supplied connection strings. No TCP listener and trust
// only inside this process owner's private directory, including during init.
export const withCluster = async (run: (cluster: Cluster) => Promise<void>) => {
  const dir = await mkdtemp('/tmp/abfall-radar-pg-');
  const data = `${dir}/data`;
  const pools: Pool[] = [];
  const bin = (file: string, args: string[]) =>
    execFileSync(file, args, { stdio: 'pipe', env: { PATH: process.env.PATH, LC_ALL: 'C' } });
  const url = (role: string) =>
    `postgresql://${role}@localhost/postgres?host=${encodeURIComponent(dir)}`;
  const connect = (connection: string) => {
    const pool = openPool(connection);
    pools.push(pool);
    return pool;
  };
  let started = false;
  try {
    bin('initdb', [
      '-D',
      data,
      '-U',
      'bootstrap',
      '--auth-local=trust',
      '--auth-host=reject',
      '--no-locale',
      '-E',
      'UTF8',
    ]);
    await appendFile(
      `${data}/postgresql.conf`,
      `
listen_addresses = ''
unix_socket_directories = '${dir}'
unix_socket_permissions = 0700
shared_buffers = '16MB'
max_connections = 20
jit = off
`,
    );
    bin('pg_ctl', ['-D', data, '-l', `${dir}/server.log`, '-w', 'start']);
    started = true;
    const admin = connect(url('bootstrap'));
    await admin.query(`
    CREATE ROLE ar_source_reader LOGIN;
    CREATE ROLE ar_source_writer LOGIN;
    CREATE ROLE ar_source_migrator LOGIN;
    REVOKE ALL ON DATABASE postgres FROM PUBLIC;
    REVOKE CREATE ON SCHEMA public FROM PUBLIC;
    GRANT CONNECT ON DATABASE postgres TO ar_source_migrator,ar_source_writer,ar_source_reader;
    GRANT CREATE ON DATABASE postgres TO ar_source_migrator;
   `);
    const migrationUrl = url('ar_source_migrator');
    const writeUrl = url('ar_source_writer');
    const readUrl = url('ar_source_reader');
    await run({
      admin,
      migration: connect(migrationUrl),
      writer: connect(writeUrl),
      reader: connect(readUrl),
      readUrl,
      writeUrl,
      migrationUrl,
    });
  } finally {
    for (const pool of pools) await pool.end();
    if (
      started ||
      (() => {
        try {
          bin('pg_ctl', ['-D', data, 'status']);
          return true;
        } catch {
          return false;
        }
      })()
    )
      bin('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop']);
    await rm(dir, { recursive: true, force: true });
  }
};
