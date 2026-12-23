import type { SqlClient } from '../../ports/repositories.ts';

interface PgQueryResultLike {
  readonly rows?: Record<string, unknown>[];
  readonly rowCount: number | null;
}

interface PgPoolLike {
  query(text: string, values?: unknown[]): Promise<PgQueryResultLike>;
  end(): Promise<void>;
}

interface PgPoolConstructor {
  new (config: {
    connectionString: string;
    max?: number;
    ssl?: { rejectUnauthorized: boolean };
    idleTimeoutMillis?: number;
    connectionTimeoutMillis?: number;
  }): PgPoolLike;
}

interface PgModuleLike {
  readonly Pool?: PgPoolConstructor;
  readonly default?: { readonly Pool?: PgPoolConstructor };
}

export interface PgSqlClient extends SqlClient {
  close(): Promise<void>;
}

/**
 * pg-connection-string treats sslmode=require as verify-full in pg 8.x.
 * When the deployment explicitly enables SSL we set our own ssl options, so
 * the URL parameter must be removed to avoid the stricter mode winning.
 */
function stripSslMode(connectionString: string): string {
  try {
    const url = new URL(connectionString);
    url.searchParams.delete('sslmode');
    return url.toString();
  } catch {
    return connectionString;
  }
}

/** Shared pg connection options for the SQL client and the zapo store. */
export function pgConnectionOptions(
  connectionString: string,
  ssl: boolean
): { connectionString: string; ssl?: { rejectUnauthorized: boolean } } {
  return {
    connectionString: ssl ? stripSslMode(connectionString) : connectionString,
    ...(ssl ? { ssl: { rejectUnauthorized: false } } : {}),
  };
}

function isPgModule(value: unknown): value is PgModuleLike {
  if (value === null || typeof value !== 'object') return false;
  const candidate = value as { Pool?: unknown; default?: unknown };
  if (typeof candidate.Pool === 'function') return true;
  if (candidate.default !== null && typeof candidate.default === 'object') {
    return typeof (candidate.default as { Pool?: unknown }).Pool === 'function';
  }
  return false;
}

/**
 * Loads `pg` through a runtime specifier so the scaffold typechecks and runs
 * without the driver installed. Install it when Postgres repositories are used:
 *   pnpm add pg
 */
export async function createPgSqlClient(options: {
  connectionString: string;
  ssl: boolean;
  maxConnections?: number;
}): Promise<PgSqlClient> {
  const specifier = 'pg';
  const loaded: unknown = await import(specifier);
  if (!isPgModule(loaded)) {
    throw new Error('pg module has an unexpected shape');
  }
  const Pool = loaded.Pool ?? loaded.default?.Pool;
  if (!Pool) throw new Error('pg module does not export Pool');

  const pool = new Pool({
    connectionString: options.ssl ? stripSslMode(options.connectionString) : options.connectionString,
    max: options.maxConnections ?? 3,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    ...(options.ssl ? { ssl: { rejectUnauthorized: false } } : {}),
  });

  return {
    async query<Row extends Record<string, unknown>>(
      text: string,
      params?: readonly unknown[]
    ): Promise<{ rows: readonly Row[]; rowCount: number }> {
      const result = await pool.query(text, params ? [...params] : undefined);
      const rows = Array.isArray(result.rows) ? result.rows : [];
      return {
        rows: rows as Row[],
        rowCount: result.rowCount ?? rows.length,
      };
    },
    close: () => pool.end(),
  };
}
