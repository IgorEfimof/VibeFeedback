-- Project membership and feedback assignment.
-- Existing projects gain their owner as the first active member.
-- Existing feedback remains unassigned; no historical records are reassigned.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS project_members (
  project_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'member')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'removed')),
  joined_at TEXT NOT NULL,
  PRIMARY KEY (project_id, user_id),
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_project_members_user_status
  ON project_members(user_id, status);

INSERT OR IGNORE INTO project_members (project_id, user_id, role, status, joined_at)
SELECT id, owner_user_id, 'owner', 'active', created_at
FROM projects
WHERE archived_at IS NULL;

ALTER TABLE feedback
  ADD COLUMN assignee_user_id TEXT REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_feedback_project_assignee
  ON feedback(project_id, assignee_user_id);
