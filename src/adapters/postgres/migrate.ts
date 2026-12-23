import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SqlClient } from '../../ports/repositories.ts';

/**
 * Minimal forward-only migration runner.
 * Each file runs once and is recorded in schema_migrations.
 */
export async function runMigrations(
  sql: SqlClient,
  migrationsDir: string
): Promise<string[]> {
  await sql.query(
    `CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at bigint NOT NULL)`
  );
  const { rows } = await sql.query<{ name: string }>(`SELECT name FROM schema_migrations`);
  const applied = new Set(rows.map((row) => row.name));
  const files = (await readdir(migrationsDir))
    .filter((file) => file.endsWith('.sql'))
    .sort();

  const ran: string[] = [];
  for (const file of files) {
    if (applied.has(file)) continue;
    const text = await readFile(join(migrationsDir, file), 'utf8');
    await sql.query(text);
    await sql.query(`INSERT INTO schema_migrations (name, applied_at) VALUES ($1, $2)`, [
      file,
      Date.now(),
    ]);
    ran.push(file);
  }
  return ran;
}
