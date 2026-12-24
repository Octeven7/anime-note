CREATE TABLE bangumi_writes (
  user_id TEXT NOT NULL REFERENCES bangumi_connections(user_id) ON DELETE CASCADE,
  subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('rating','review')),
  request_id TEXT NOT NULL UNIQUE,
  source_id TEXT NOT NULL,
  revision_id TEXT,
  preview_token TEXT,
  manual INTEGER NOT NULL,
  retry_at INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(user_id,subject_id,kind)
);
CREATE INDEX bangumi_writes_due ON bangumi_writes(retry_at);
CREATE TRIGGER cancel_bangumi_writes AFTER UPDATE OF bangumi_id,sync_rating ON bangumi_connections BEGIN
  DELETE FROM bangumi_writes WHERE user_id=NEW.user_id AND
    (OLD.bangumi_id<>NEW.bangumi_id OR (kind='rating' AND manual=0 AND NEW.sync_rating=0));
END;
INSERT INTO schema_migrations VALUES(25,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
