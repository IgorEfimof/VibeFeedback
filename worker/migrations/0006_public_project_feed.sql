-- Public project feedback feed. Existing records remain private until deliberately published.
ALTER TABLE feedback ADD COLUMN public_visible INTEGER NOT NULL DEFAULT 0 CHECK (public_visible IN (0, 1));
ALTER TABLE feedback_replies ADD COLUMN public_visible INTEGER NOT NULL DEFAULT 0 CHECK (public_visible IN (0, 1));

CREATE INDEX IF NOT EXISTS idx_feedback_public_feed
  ON feedback(project_id, public_visible, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_feedback_replies_public_feed
  ON feedback_replies(project_id, public_visible, feedback_id, created_at ASC);
