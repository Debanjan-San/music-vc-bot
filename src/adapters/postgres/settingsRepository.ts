import type { SettingsRepository, SqlClient } from '../../ports/repositories.ts';
import { columnText } from './rows.ts';
import type { DbRow } from './rows.ts';

export class PgSettingsRepository implements SettingsRepository {
  readonly #sql: SqlClient;

  constructor(sql: SqlClient) {
    this.#sql = sql;
  }

  async get(key: string): Promise<string | null> {
    const { rows } = await this.#sql.query<DbRow>(
      `SELECT value FROM settings WHERE key = $1`,
      [key]
    );
    const row = rows[0];
    return row ? columnText(row, 'value') : null;
  }

  async set(key: string, value: string): Promise<void> {
    await this.#sql.query(
      `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2, $3)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`,
      [key, value, Date.now()]
    );
  }

  async delete(key: string): Promise<boolean> {
    const { rowCount } = await this.#sql.query(`DELETE FROM settings WHERE key = $1`, [key]);
    return rowCount > 0;
  }

  async list(prefix = ''): Promise<Readonly<Record<string, string>>> {
    const { rows } = await this.#sql.query<DbRow>(
      `SELECT key, value FROM settings WHERE key LIKE $1 ORDER BY key`,
      [`${prefix.replace(/[%_]/g, (char) => `\\${char}`)}%`]
    );
    const out: Record<string, string> = {};
    for (const row of rows) {
      out[columnText(row, 'key')] = columnText(row, 'value');
    }
    return out;
  }
}
