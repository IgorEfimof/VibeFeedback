-- One-time project invitations. Only token hashes are stored.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS project_invitations (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  invited_by_user_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  accepted_at TEXT,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  FOREIGN KEY (invited_by_user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_project_invitations_project_created
  ON project_invitations(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_project_invitations_expiry
  ON project_invitations(expires_at, accepted_at);
