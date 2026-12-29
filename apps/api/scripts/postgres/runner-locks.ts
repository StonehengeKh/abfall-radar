import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { Pool, PoolClient } from 'pg';
import { openPool, transaction } from '../../src/sources/postgres';
import { Busy, exclusive, runDue } from '../../src/sources/runner';
import { SchemaError } from '../../src/sources/store';
import type { Cluster } from './cluster';

const tick = (pool: Pool) =>
  runDue(
    pool,
    { clock: { now: () => new Date('2026-12-01T03:17Z') }, fetch: async () => assert.fail() },
    'refresh',
    { kind: 'schedule', externalId: 'lock-test' },
    () => {},
    [],
  );

// Hold only the first session's physical close. The real pool still removes the
// client on release(true), so the next checkout uses a different backend.
const withDelayedClose = async (
  db: Cluster,
  run: (pool: Pool, owner: PoolClient) => Promise<unknown>,
) => {
  const pool = openPool(db.writeUrl);
  const owner = await pool.connect();
  const end = owner.end.bind(owner);
  const closed = once(owner, 'end');
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  owner.end = async (callback?: (error: Error) => void) => {
    await gate;
    if (callback) end(callback);
    else await end();
  };
  const { rows } = await owner.query('SELECT pg_backend_pid() AS pid, pg_advisory_lock(174102,99)');
  owner.release();
  try {
    await run(pool, owner);
    const locks = await db.admin.query(
      `SELECT objid::int AS key, mode FROM pg_locks WHERE locktype='advisory'
       AND pid=$1 AND classid=174102 AND objsubid=2 AND granted ORDER BY objid`,
      [rows[0].pid],
    );
    // The unrelated lock also proves that the original session is still alive.
    assert.deepEqual(locks.rows, [{ key: 99, mode: 'ExclusiveLock' }]);
    await tick(pool);
    await tick(db.writer);
  } finally {
    resume();
    await pool.end();
    await closed;
  }
};

export const exerciseRunnerLocks = async (db: Cluster) => {
  await withDelayedClose(db, tick);
  await withDelayedClose(db, async (pool) => {
    const failure = Error('interrupted sweep');
    await assert.rejects(
      exclusive(pool, async () => {
        await assert.rejects(tick(db.writer), Busy);
        throw failure;
      }),
      (error) => error === failure,
    );
  });
  for (const key of [1, 5]) {
    await withDelayedClose(db, (pool) =>
      transaction(db.migration, async (blocker) => {
        await blocker.query('SELECT pg_advisory_xact_lock(174102,$1)', [key]);
        await assert.rejects(tick(pool), Busy);
      }),
    );
  }
  await withDelayedClose(db, async (pool, owner) => {
    // Lost ownership must fail an otherwise successful run and still release the other lock.
    await assert.rejects(
      exclusive(pool, async () => {
        const lost = await owner.query('SELECT pg_advisory_unlock_shared(174102,1) AS released');
        assert.deepEqual(lost.rows, [{ released: true }]);
      }),
      /Lost runner lock ownership/,
    );
  });
  await assert.rejects(
    exclusive(db.writer, async (verify) => {
      const { rows } = await db.admin.query(
        `SELECT pg_terminate_backend(pid,2000) AS stopped FROM pg_locks
         WHERE locktype='advisory' AND classid=174102 AND objid=5 AND objsubid=2 AND granted`,
      );
      assert.deepEqual(rows, [{ stopped: true }]);
      await verify();
    }),
    (error) => error instanceof SchemaError && error.message === 'Lost runner session.',
  );
  await tick(db.writer);
  console.log(
    'PASS runner unlock before session close, overlap, failure, partial acquisition and disconnect recovery',
  );
};
