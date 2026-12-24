-- Keep the reference after withdrawal, without retaining a copy of the reported text.
CREATE TABLE feedback_reports(
 feedback_id TEXT PRIMARY KEY REFERENCES feedback(id) ON DELETE CASCADE,
 revision_id TEXT NOT NULL,
 reply_id TEXT,
 review_version INTEGER NOT NULL DEFAULT 1 CHECK(review_version >= 1)
);
INSERT INTO schema_migrations VALUES(36,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
