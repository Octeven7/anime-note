-- Accept the two optional tables in existing v31 local previews.
CREATE TABLE IF NOT EXISTS viewing_guides(
 key TEXT PRIMARY KEY, source TEXT NOT NULL, name TEXT NOT NULL, note TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS viewing_steps(
 guide TEXT NOT NULL REFERENCES viewing_guides(key) ON DELETE CASCADE,
 branch TEXT NOT NULL, position INTEGER NOT NULL, bgm INTEGER NOT NULL,
 optional INTEGER NOT NULL, PRIMARY KEY(guide,branch,position), UNIQUE(guide,branch,bgm));
CREATE INDEX IF NOT EXISTS viewing_lookup ON viewing_steps(bgm);
CREATE TABLE series_feedback(
 id INTEGER PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
 guide TEXT NOT NULL, name TEXT NOT NULL, branch TEXT NOT NULL, body TEXT NOT NULL,
 created_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','done'))
);
CREATE INDEX series_feedback_queue ON series_feedback(status,id);
CREATE INDEX series_feedback_user ON series_feedback(user_id,created_at);
INSERT INTO schema_migrations VALUES(32,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
