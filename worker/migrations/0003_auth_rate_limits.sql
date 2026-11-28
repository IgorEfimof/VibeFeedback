-- Rate-limit buckets for authentication endpoints.
-- The bucket key is a SHA-256 hash of action + source IP; raw IP addresses are not stored.
CREATE TABLE IF NOT EXISTS auth_rate_limits (
  bucket_hash TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  hits INTEGER NOT NULL CHECK (hits >= 0)
);

CREATE INDEX IF NOT EXISTS idx_auth_rate_limits_window
  ON auth_rate_limits(window_start);
