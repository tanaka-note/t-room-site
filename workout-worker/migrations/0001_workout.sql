CREATE TABLE workout_accounts (
  id TEXT PRIMARY KEY CHECK (id = 'owner'),
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role = 'owner'),
  is_active INTEGER NOT NULL CHECK (is_active IN (0, 1)),
  session_version INTEGER NOT NULL CHECK (session_version > 0)
);
INSERT INTO workout_accounts VALUES ('owner', '田中宏知', 'owner', 1, 1);

CREATE TABLE workout_state (
  account_id TEXT PRIMARY KEY REFERENCES workout_accounts(id),
  key_id TEXT NOT NULL,
  recovery_wrapped_key TEXT NOT NULL,
  recovery_fingerprint TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE workout_records (
  account_id TEXT NOT NULL REFERENCES workout_state(account_id),
  kind TEXT NOT NULL CHECK (kind IN ('exercise', 'index', 'day')),
  id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  iv TEXT,
  ciphertext TEXT,
  PRIMARY KEY (account_id, kind, id),
  CHECK ((iv IS NULL) = (ciphertext IS NULL))
);
CREATE INDEX workout_records_revision ON workout_records (account_id, kind, revision, id);

CREATE TABLE workout_operations (
  account_id TEXT NOT NULL REFERENCES workout_state(account_id),
  id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  revision INTEGER NOT NULL,
  PRIMARY KEY (account_id, id),
  UNIQUE (account_id, revision)
);
