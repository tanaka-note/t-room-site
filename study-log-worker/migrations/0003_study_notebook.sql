ALTER TABLE study_log_records ADD COLUMN notebook_session INTEGER NOT NULL DEFAULT 0 CHECK (notebook_session IN (0, 1));

CREATE TABLE study_notebook_entries (
  id TEXT PRIMARY KEY,
  subject TEXT NOT NULL,
  folder TEXT NOT NULL,
  study_date TEXT NOT NULL,
  created_at TEXT NOT NULL,
  blocks_json TEXT NOT NULL CHECK (json_valid(blocks_json)),
  search_text TEXT NOT NULL,
  title TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  last_operation_id TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX idx_study_notebook_chronology ON study_notebook_entries(subject, study_date, created_at, id) WHERE deleted_at IS NULL;

CREATE TABLE study_notebook_images (
  record_id TEXT NOT NULL REFERENCES study_notebook_entries(id),
  id TEXT NOT NULL,
  file_name TEXT NOT NULL,
  content_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL CHECK (byte_size > 0),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  created_at TEXT NOT NULL,
  removed_at TEXT,
  PRIMARY KEY(record_id, id)
);
