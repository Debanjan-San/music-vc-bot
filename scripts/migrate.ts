import { loadConfig } from '../src/config.ts';
import { createPgSqlClient } from '../src/adapters/postgres/client.ts';
import { runMigrations } from '../src/adapters/postgres/migrate.ts';
import { fileURLToPath } from 'node:url';

const config = loadConfig(process.env);
if (!config.databaseUrl) {
  console.error('DATABASE_URL is required to run migrations');
  process.exit(1);
}

const sql = await createPgSqlClient({
  connectionString: config.databaseUrl,
  ssl: config.databaseSsl,
});

try {
  const migrationsDir = fileURLToPath(new URL('../migrations/', import.meta.url));
  const applied = await runMigrations(sql, migrationsDir);
  console.log(applied.length ? `applied: ${applied.join(', ')}` : 'database is up to date');
} finally {
  await sql.close();
}
