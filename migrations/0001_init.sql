-- music-vc-bot initial schema
-- Applied by scripts/migrate.ts (or psql -f).

CREATE TABLE IF NOT EXISTS pairing_sessions (
  id uuid PRIMARY KEY,
  phone text NOT NULL,
  status text NOT NULL CHECK (status IN ('queued', 'code', 'linked', 'expired', 'error')),
  code text,
  code_expires_at bigint,
  attempts integer NOT NULL DEFAULT 0,
  next_request_at bigint NOT NULL DEFAULT 0,
  last_error text,
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL
);

-- At most one pairing may be in flight for the single bot account.
CREATE UNIQUE INDEX IF NOT EXISTS pairing_sessions_one_active
  ON pairing_sessions ((1))
  WHERE status IN ('queued', 'code', 'error');

CREATE INDEX IF NOT EXISTS pairing_sessions_created_at
  ON pairing_sessions (created_at DESC);

CREATE TABLE IF NOT EXISTS settings (
  key text PRIMARY KEY,
  value text NOT NULL,
  updated_at bigint NOT NULL
);

-- Encrypted credential snapshots (AES-256-GCM envelopes, see src/core/crypto).
CREATE TABLE IF NOT EXISTS session_backups (
  id uuid PRIMARY KEY,
  key_id text NOT NULL,
  sealed bytea NOT NULL,
  created_at bigint NOT NULL
);

CREATE INDEX IF NOT EXISTS session_backups_created_at
  ON session_backups (created_at DESC);

-- Visible lease row; the real mutual exclusion is a pg advisory lock.
CREATE TABLE IF NOT EXISTS worker_lease (
  id smallint PRIMARY KEY CHECK (id = 1),
  holder text NOT NULL,
  fencing_token bigint NOT NULL,
  expires_at bigint NOT NULL,
  updated_at bigint NOT NULL
);
