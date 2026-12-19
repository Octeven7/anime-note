-- Keep only the seed ID so deleting a version notice survives future starts.
CREATE TABLE removed_releases (id TEXT PRIMARY KEY NOT NULL);
CREATE TRIGGER remember_removed_release AFTER DELETE ON announcements
WHEN OLD.id GLOB 'release-v*'
BEGIN
  INSERT OR IGNORE INTO removed_releases(id) VALUES(OLD.id);
END;
INSERT INTO schema_migrations VALUES(30,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
