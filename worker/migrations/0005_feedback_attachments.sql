-- Metadata for private feedback image objects stored outside D1 (Cloudflare R2).
-- The binary image bytes are never stored in this table.
CREATE TABLE IF NOT EXISTS feedback_attachments (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  feedback_id TEXT NOT NULL,
  storage_key TEXT NOT NULL UNIQUE,
  content_type TEXT NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
  byte_size INTEGER NOT NULL CHECK (byte_size BETWEEN 1 AND 5242880),
  created_at TEXT NOT NULL,
  FOREIGN KEY (feedback_id) REFERENCES feedback(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_feedback_attachments_project_feedback
  ON feedback_attachments(project_id, feedback_id, created_at);

-- Enforce the per-feedback limit inside D1 as well as in request validation,
-- so concurrent uploads cannot exceed the limit.
CREATE TRIGGER IF NOT EXISTS trg_feedback_attachments_max_three
BEFORE INSERT ON feedback_attachments
WHEN (SELECT COUNT(*) FROM feedback_attachments WHERE feedback_id = NEW.feedback_id) >= 3
BEGIN
  SELECT RAISE(ABORT, 'feedback attachment limit exceeded');
END;
