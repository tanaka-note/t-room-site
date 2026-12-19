CREATE TABLE study_log_accounts (
  id TEXT PRIMARY KEY CHECK (id = 'owner'),
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role = 'owner'),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  session_version INTEGER NOT NULL DEFAULT 1
);

INSERT INTO study_log_accounts (id, display_name, role) VALUES ('owner', '田中宏知', 'owner');

CREATE TABLE study_log_records (
  id TEXT PRIMARY KEY,
  study_date TEXT NOT NULL,
  duration_minutes INTEGER NOT NULL CHECK (duration_minutes BETWEEN 1 AND 1440),
  subject TEXT NOT NULL,
  study_scope TEXT NOT NULL,
  points TEXT NOT NULL,
  search_text TEXT NOT NULL,
  created_at TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  last_operation_id TEXT NOT NULL
);
CREATE INDEX idx_study_log_date ON study_log_records (study_date DESC, created_at DESC, id DESC);
CREATE INDEX idx_study_log_subject_date ON study_log_records (subject, study_date DESC, created_at DESC, id DESC);
