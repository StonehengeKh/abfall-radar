import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Pool } from 'pg';
import { migrations as scripts, transaction } from '../src/sources/postgres';

export const migrate = async (pool: Pool) => {
  const migrations = await Promise.all(
    scripts.map(async ({ file, checksum }) => {
      const sql = await readFile(new URL(`../migrations/${file}`, import.meta.url), 'utf8');
      if (createHash('sha256').update(sql).digest('hex') !== checksum)
        throw Error('Migration file changed.');
      return { sql, checksum };
    }),
  );

  await transaction(pool, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(174102,1)');
    const owner = await client.query<{ owns: boolean }>(
      "SELECT pg_get_userbyid(nspowner)=current_user AS owns FROM pg_namespace WHERE nspname='ar_source'",
    );
    if (owner.rows[0] && !owner.rows[0].owns) throw Error('Migration requires the schema owner.');
    const applied = owner.rows[0]
      ? (
          await client.query<{ version: number; checksum: string }>(
            'SELECT version,checksum FROM ar_source.migration ORDER BY version',
          )
        ).rows
      : [];
    if (applied.some((row, i) => row.version !== i + 1 || migrations[i]?.checksum !== row.checksum))
      throw new Error('Unexpected migration history.');
    for (const [i, migration] of migrations.entries()) {
      if (i < applied.length) continue;
      await client.query(migration.sql);
      await client.query('INSERT INTO ar_source.migration(version,checksum) VALUES($1,$2)', [
        i + 1,
        migration.checksum,
      ]);
    }
    await client.query('SELECT result FROM ar_source.discovery LIMIT 0');
    await client.query('SELECT counts FROM ar_source.refresh_run LIMIT 0');
    await client.query(
      'SELECT o.generation, p.state, d.definition FROM ar_source.observation o JOIN ar_source.publication p USING(provider,scope,version) LEFT JOIN ar_source.declaration d USING(provider,scope,generation) LIMIT 0',
    );
  });
};
