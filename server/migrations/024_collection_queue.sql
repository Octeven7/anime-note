CREATE TABLE bangumi_collection_jobs (
  user_id TEXT NOT NULL REFERENCES bangumi_connections(user_id) ON DELETE CASCADE,
  subject_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  retry_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(user_id,subject_id),
  FOREIGN KEY(user_id,subject_id) REFERENCES collections(user_id,subject_id) ON DELETE CASCADE
);
CREATE INDEX bangumi_collection_due ON bangumi_collection_jobs(retry_at);
CREATE TRIGGER clear_disabled_collection AFTER UPDATE OF sync_collection,bangumi_id ON bangumi_connections
WHEN NEW.sync_collection=0 OR OLD.bangumi_id<>NEW.bangumi_id BEGIN
  DELETE FROM bangumi_collection_jobs WHERE user_id=NEW.user_id;
END;
INSERT INTO schema_migrations VALUES(24,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
