CREATE TABLE handbook_versions(
 guide TEXT NOT NULL, version INTEGER NOT NULL, action TEXT NOT NULL CHECK(action IN ('draft','active','paused')),
 document TEXT NOT NULL CHECK(json_valid(document)), created TEXT NOT NULL,
 PRIMARY KEY(guide,version)
) WITHOUT ROWID;
ALTER TABLE series_feedback ADD COLUMN guide_version INTEGER;
ALTER TABLE series_feedback ADD COLUMN plan_id TEXT;
ALTER TABLE series_feedback ADD COLUMN step_id TEXT;
INSERT INTO schema_migrations VALUES(33,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
