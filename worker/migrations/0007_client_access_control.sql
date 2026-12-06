-- Customer access and subscription entitlements.
-- Existing accounts remain active; new production registrations are pending until manually enabled.
ALTER TABLE users ADD COLUMN access_status TEXT NOT NULL DEFAULT 'active'
  CHECK (access_status IN ('pending', 'active', 'suspended'));
ALTER TABLE users ADD COLUMN access_expires_at TEXT;
ALTER TABLE users ADD COLUMN max_projects INTEGER NOT NULL DEFAULT 50
  CHECK (max_projects BETWEEN 1 AND 50);
ALTER TABLE users ADD COLUMN access_granted_at TEXT;
ALTER TABLE users ADD COLUMN access_updated_at TEXT;

CREATE INDEX IF NOT EXISTS idx_users_access_status
  ON users(access_status, access_expires_at);
