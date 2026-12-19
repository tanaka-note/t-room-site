CREATE TABLE study_log_deleted_records (
  id TEXT PRIMARY KEY
);

CREATE TABLE study_log_images (
  record_id TEXT NOT NULL REFERENCES study_log_records(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  file_name TEXT NOT NULL,
  content_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL CHECK (byte_size > 0),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  created_at TEXT NOT NULL,
  removed_at TEXT,
  PRIMARY KEY (record_id, id)
);
CREATE INDEX idx_study_log_images_active
ON study_log_images(record_id, created_at, id) WHERE removed_at IS NULL;
