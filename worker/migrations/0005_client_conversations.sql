-- Private, token-based conversations attached to individual feedback items.
-- Customers can return to a thread without creating an account or providing email.
ALTER TABLE feedback ADD COLUMN customer_token_hash TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_feedback_customer_token_hash
  ON feedback(customer_token_hash)
  WHERE customer_token_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS feedback_replies (
  id TEXT PRIMARY KEY,
  feedback_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  author_type TEXT NOT NULL CHECK (author_type IN ('team', 'customer')),
  author_user_id TEXT,
  author_label TEXT NOT NULL,
  message TEXT NOT NULL CHECK (length(message) BETWEEN 1 AND 4000),
  created_at TEXT NOT NULL,
  FOREIGN KEY (feedback_id) REFERENCES feedback(id) ON DELETE CASCADE,
  FOREIGN KEY (author_user_id) REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_feedback_replies_thread
  ON feedback_replies(feedback_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_feedback_replies_project
  ON feedback_replies(project_id, created_at DESC);
