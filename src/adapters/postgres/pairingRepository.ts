import { uuid } from '../../shared/ids.ts';
import type {
  PairingPatch,
  PairingRecord,
  PairingRepository,
  PersistedPairingStatus,
  SqlClient,
} from '../../ports/repositories.ts';
import { columnNullableNumber, columnNullableText, columnNumber, columnText } from './rows.ts';
import type { DbRow } from './rows.ts';

const COLUMNS =
  'id, phone, status, code, code_expires_at, attempts, next_request_at, last_error, created_at, updated_at';

function parseStatus(value: string): PersistedPairingStatus {
  switch (value) {
    case 'queued':
    case 'code':
    case 'linked':
    case 'expired':
    case 'error':
      return value;
    default:
      throw new Error(`unknown pairing status in database: ${value}`);
  }
}

function mapRow(row: DbRow): PairingRecord {
  return {
    id: columnText(row, 'id'),
    phone: columnText(row, 'phone'),
    status: parseStatus(columnText(row, 'status')),
    code: columnNullableText(row, 'code'),
    codeExpiresAt: columnNullableNumber(row, 'code_expires_at'),
    attempts: columnNumber(row, 'attempts'),
    nextRequestAt: columnNumber(row, 'next_request_at'),
    lastError: columnNullableText(row, 'last_error'),
    createdAt: columnNumber(row, 'created_at'),
    updatedAt: columnNumber(row, 'updated_at'),
  };
}

export class PgPairingRepository implements PairingRepository {
  readonly #sql: SqlClient;

  constructor(sql: SqlClient) {
    this.#sql = sql;
  }

  async latest(): Promise<PairingRecord | null> {
    const { rows } = await this.#sql.query<DbRow>(
      `SELECT ${COLUMNS} FROM pairing_sessions ORDER BY created_at DESC LIMIT 1`
    );
    const row = rows[0];
    return row ? mapRow(row) : null;
  }

  async active(): Promise<PairingRecord | null> {
    const { rows } = await this.#sql.query<DbRow>(
      `SELECT ${COLUMNS} FROM pairing_sessions
       WHERE status IN ('queued', 'code', 'error')
       ORDER BY created_at DESC LIMIT 1`
    );
    const row = rows[0];
    return row ? mapRow(row) : null;
  }

  async create(phone: string, now: number): Promise<PairingRecord> {
    const { rows } = await this.#sql.query<DbRow>(
      `INSERT INTO pairing_sessions
         (id, phone, status, code, code_expires_at, attempts, next_request_at, last_error, created_at, updated_at)
       VALUES ($1, $2, 'queued', NULL, NULL, 0, $3, NULL, $3, $3)
       RETURNING ${COLUMNS}`,
      [uuid(), phone, now]
    );
    const row = rows[0];
    if (!row) throw new Error('insert into pairing_sessions returned no row');
    return mapRow(row);
  }

  async update(id: string, patch: PairingPatch, now: number): Promise<PairingRecord | null> {
    const sets: string[] = ['updated_at = $2'];
    const params: unknown[] = [id, now];

    const push = (column: string, value: unknown): void => {
      params.push(value);
      sets.push(`${column} = $${params.length}`);
    };

    if (patch.status !== undefined) push('status', patch.status);
    if (patch.code !== undefined) push('code', patch.code);
    if (patch.codeExpiresAt !== undefined) push('code_expires_at', patch.codeExpiresAt);
    if (patch.attempts !== undefined) push('attempts', patch.attempts);
    if (patch.nextRequestAt !== undefined) push('next_request_at', patch.nextRequestAt);
    if (patch.lastError !== undefined) push('last_error', patch.lastError);

    const { rows } = await this.#sql.query<DbRow>(
      `UPDATE pairing_sessions SET ${sets.join(', ')} WHERE id = $1 RETURNING ${COLUMNS}`,
      params
    );
    const row = rows[0];
    return row ? mapRow(row) : null;
  }

  async remove(id: string): Promise<boolean> {
    const { rowCount } = await this.#sql.query(
      `DELETE FROM pairing_sessions WHERE id = $1`,
      [id]
    );
    return rowCount > 0;
  }
}
