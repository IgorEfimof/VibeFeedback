CREATE TABLE IF NOT EXISTS feedback (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL DEFAULT 'default',
  type TEXT NOT NULL CHECK (type IN ('idea', 'bug', 'praise', 'question')),
  rating INTEGER CHECK (rating IS NULL OR rating BETWEEN 1 AND 5),
  text TEXT NOT NULL,
  email TEXT,
  page TEXT,
  tags_json TEXT NOT NULL DEFAULT '[]',
  priority TEXT NOT NULL CHECK (priority IN ('p0', 'p1', 'p2', 'p3')),
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'progress', 'done', 'rejected')),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_feedback_project_created
  ON feedback(project_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_feedback_project_status
  ON feedback(project_id, status);
