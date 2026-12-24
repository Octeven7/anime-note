CREATE TABLE announcements (
 id TEXT PRIMARY KEY,
 kind TEXT NOT NULL DEFAULT 'release' CHECK(kind IN ('release','notice')),
 version TEXT,
 title TEXT NOT NULL,
 body TEXT NOT NULL,
 popup INTEGER NOT NULL DEFAULT 1 CHECK(popup IN (0,1)),
 published_at TEXT,
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL
);
CREATE INDEX announcements_published ON announcements(published_at) WHERE published_at IS NOT NULL;
CREATE TABLE announcement_reads (
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 announcement_id TEXT NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
 shown_at TEXT,
 read_at TEXT,
 PRIMARY KEY(user_id,announcement_id)
);
CREATE INDEX announcement_reads_by_item ON announcement_reads(announcement_id);
CREATE TABLE feedback (
 id TEXT PRIMARY KEY,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK(kind IN ('bug','idea','other')),
 body TEXT NOT NULL,
 client TEXT NOT NULL DEFAULT 'web' CHECK(client IN ('web','companion','desktop')),
 page TEXT,
 app_version TEXT,
 user_agent TEXT,
 status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','done')),
 admin_note TEXT,
 created_at TEXT NOT NULL,
 handled_at TEXT
);
CREATE INDEX feedback_by_status ON feedback(status,created_at);
CREATE INDEX feedback_by_user ON feedback(user_id,created_at);
INSERT INTO schema_migrations VALUES(29,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
