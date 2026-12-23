import { uuid } from '../../shared/ids.ts';
import type { SessionBackupRecord, SessionBackupRepository, SqlClient } from '../../ports/repositories.ts';
import { columnNumber, columnText } from './rows.ts';
import type { DbRow } from './rows.ts';

/** Keeps a short history of sealed credential snapshots; oldest are pruned. */
export class PgSessionBackupRepository implements SessionBackupRepository {
  readonly #sql: SqlClient;

  constructor(sql: SqlClient) {
    this.#sql = sql;
  }

  async save(sealed: Uint8Array, keyId: string, now: number): Promise<void> {
    await this.#sql.query(
      `INSERT INTO session_backups (id, key_id, sealed, created_at) VALUES ($1, $2, $3, $4)`,
      [uuid(), keyId, Buffer.from(sealed), now]
    );
    await this.#sql.query(
      `DELETE FROM session_backups WHERE id NOT IN (
         SELECT id FROM session_backups ORDER BY created_at DESC LIMIT 3
       )`
    );
  }

  async latest(): Promise<SessionBackupRecord | null> {
    const { rows } = await this.#sql.query<DbRow>(
      `SELECT id, key_id, sealed, created_at FROM session_backups
       ORDER BY created_at DESC LIMIT 1`
    );
    const row = rows[0];
    if (!row) return null;
    const sealed = row['sealed'];
    if (!(sealed instanceof Uint8Array)) throw new Error('session_backups.sealed is not bytea');
    return {
      id: columnText(row, 'id'),
      keyId: columnText(row, 'key_id'),
      sealed: Uint8Array.from(sealed),
      createdAt: columnNumber(row, 'created_at'),
    };
  }
}
