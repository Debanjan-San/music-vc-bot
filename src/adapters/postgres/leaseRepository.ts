import type { Lease } from '../../core/session/lease.ts';
import type { LeaseRepository, SqlClient } from '../../ports/repositories.ts';
import { columnNumber, columnText } from './rows.ts';
import type { DbRow } from './rows.ts';

const COLUMNS = 'holder, fencing_token, expires_at, updated_at';

function mapLease(row: DbRow): Lease {
  return {
    holder: columnText(row, 'holder'),
    fencingToken: columnNumber(row, 'fencing_token'),
    expiresAt: columnNumber(row, 'expires_at'),
    updatedAt: columnNumber(row, 'updated_at'),
  };
}

/**
 * Row-level lease for observability. The hard guarantee is a Postgres
 * advisory lock held on a dedicated connection by the worker.
 */
export class PgLeaseRepository implements LeaseRepository {
  readonly #sql: SqlClient;

  constructor(sql: SqlClient) {
    this.#sql = sql;
  }

  async get(): Promise<Lease | null> {
    const { rows } = await this.#sql.query<DbRow>(
      `SELECT ${COLUMNS} FROM worker_lease WHERE id = 1`
    );
    const row = rows[0];
    return row ? mapLease(row) : null;
  }

  async tryAcquire(holder: string, now: number, ttlMs: number): Promise<Lease | null> {
    const { rows } = await this.#sql.query<DbRow>(
      `INSERT INTO worker_lease (id, holder, fencing_token, expires_at, updated_at)
       VALUES (1, $1, 1, $2, $3)
       ON CONFLICT (id) DO UPDATE
         SET holder = EXCLUDED.holder,
             fencing_token = CASE
               WHEN worker_lease.expires_at <= $3 THEN worker_lease.fencing_token + 1
               ELSE worker_lease.fencing_token
             END,
             expires_at = EXCLUDED.expires_at,
             updated_at = EXCLUDED.updated_at
         WHERE worker_lease.expires_at <= $3 OR worker_lease.holder = $1
       RETURNING ${COLUMNS}`,
      [holder, now + ttlMs, now]
    );
    const row = rows[0];
    if (!row) return null;
    const lease = mapLease(row);
    return lease.holder === holder ? lease : null;
  }

  async renew(holder: string, now: number, ttlMs: number): Promise<Lease | null> {
    const { rows } = await this.#sql.query<DbRow>(
      `UPDATE worker_lease
       SET expires_at = $2, updated_at = $3
       WHERE id = 1 AND holder = $1 AND expires_at > $3
       RETURNING ${COLUMNS}`,
      [holder, now + ttlMs, now]
    );
    const row = rows[0];
    return row ? mapLease(row) : null;
  }

  async release(holder: string): Promise<void> {
    await this.#sql.query(
      `UPDATE worker_lease SET holder = '', expires_at = 0, updated_at = $2
       WHERE id = 1 AND holder = $1`,
      [holder, Date.now()]
    );
  }
}
