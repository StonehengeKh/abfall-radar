import { Pool, type PoolClient } from 'pg';

// Ship the expected history with the API bundle, without shipping the DDL.
export const migrations = [
  {
    file: '001-source-history.sql',
    checksum: 'bfac117d6a28434e0063ad271c8c0be92bd44e1be5f0642fab44aaf0f1fe1177',
  },
  {
    file: '002-declarations.sql',
    checksum: '3eae1e6c8f4594d49dd41771f243d9bd1231b3d41407a9f30798c137f161f02c',
  },
  {
    file: '003-source-refresh.sql',
    checksum: '64497e67a64d819e45c306e32cc03cacef003de000196fd1a289cb2ac53c36f8',
  },
] as const;
export const expectedHistory = migrations.map(({ checksum }, i) => `${i + 1}:${checksum}`);

export const connectionOptions = (raw: string | undefined) => {
  try {
    if (!raw || raw.trim() !== raw) throw Error();
    const url = new URL(raw);
    const socket = url.searchParams.get('host');
    const local =
      url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]';
    if (
      !['postgres:', 'postgresql:'].includes(url.protocol) ||
      !url.username ||
      !url.hostname ||
      !/^\/[A-Za-z0-9_-]+$/.test(url.pathname) ||
      url.hash ||
      [...url.searchParams.keys()].some(
        (k) => (k !== 'host' && k !== 'sslmode') || url.searchParams.getAll(k).length !== 1,
      ) ||
      (socket !== null && (!local || !socket.startsWith('/'))) ||
      (url.searchParams.has('sslmode') &&
        url.searchParams.get('sslmode') !== 'verify-full' &&
        !(local && url.searchParams.get('sslmode') === 'disable'))
    )
      throw Error();
    if (!local && !url.password) throw Error();
    if (
      url.port === '0' ||
      [url.username, url.password, socket ?? ''].some((value) =>
        decodeURIComponent(value).includes('\0'),
      )
    )
      throw Error();
    return {
      host: socket ?? url.hostname.replace(/^\[|\]$/g, ''),
      port: url.port ? Number(url.port) : 5432,
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      database: url.pathname.slice(1),
      ssl:
        local && url.searchParams.get('sslmode') !== 'verify-full'
          ? false
          : { rejectUnauthorized: true },
    };
  } catch {
    throw new Error('Missing or invalid source database configuration.');
  }
};

export const QUERY_TIMEOUT_MS = 4500;

export const openPool = (url: string | undefined) => {
  const pool = new Pool({
    ...connectionOptions(url),
    max: 4,
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 2000,
    statement_timeout: 3500,
    lock_timeout: 2000,
    idle_in_transaction_session_timeout: 5000,
    query_timeout: QUERY_TIMEOUT_MS,
    application_name: 'abfall-radar-sources',
  });
  // An idle client can be removed by the server. Never log the driver error or its connection details.
  // A checked-out client can also emit a socket error *after* its query
  // has rejected. Keep a handler until the client is destroyed.
  pool.on('connect', (client) =>
    client.on('error', () => console.warn('Source database connection lost.')),
  );
  pool.on('error', () => console.warn('Source database pool discarded a connection.'));
  return pool;
};

export const transaction = async <T>(
  pool: Pool,
  run: (client: PoolClient) => Promise<T>,
): Promise<T> => {
  const client = await pool.connect();
  let failed = false;
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    const result = await run(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    failed = true;
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release(failed);
  }
};
