-- Server-side idempotency for public feedback submissions.
-- Raw client keys are never stored; keys are SHA-256 hashed and scoped to a project.
CREATE TABLE IF NOT EXISTS feedback_idempotency (
  project_id TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  feedback_id TEXT NOT NULL,
  response_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (project_id, key_hash)
);

CREATE INDEX IF NOT EXISTS idx_feedback_idempotency_expires
  ON feedback_idempotency(expires_at);
