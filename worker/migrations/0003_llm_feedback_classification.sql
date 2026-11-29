-- Additive AI classification metadata. Existing feedback remains intact.
ALTER TABLE feedback ADD COLUMN ai_category TEXT;
ALTER TABLE feedback ADD COLUMN ai_sentiment TEXT;
ALTER TABLE feedback ADD COLUMN ai_summary TEXT;
ALTER TABLE feedback ADD COLUMN classification_source TEXT NOT NULL DEFAULT 'rules'
  CHECK (classification_source IN ('rules', 'llm'));
ALTER TABLE feedback ADD COLUMN ai_classified_at TEXT;
