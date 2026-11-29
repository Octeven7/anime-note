CREATE TABLE account_preferences (
 user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 default_visibility TEXT NOT NULL DEFAULT 'private' CHECK(default_visibility IN ('private','followers','public')),
 allow_followers INTEGER NOT NULL DEFAULT 1 CHECK(allow_followers IN (0,1)),
 public_profile INTEGER NOT NULL DEFAULT 0 CHECK(public_profile IN (0,1)),
 share_ratings INTEGER NOT NULL DEFAULT 0 CHECK(share_ratings IN (0,1))
);
CREATE TABLE user_follows (
 follower_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 followed_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 PRIMARY KEY(follower_id,followed_id),
 CHECK(follower_id<>followed_id)
);
CREATE INDEX follows_by_followed ON user_follows(followed_id,follower_id);
CREATE TABLE follower_drafts (
 note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE
);
CREATE TABLE follower_revisions (
 revision_id TEXT PRIMARY KEY REFERENCES note_revisions(id) ON DELETE CASCADE
);
CREATE TABLE impression_likes (
 revision_id TEXT NOT NULL REFERENCES note_revisions(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 created_at TEXT NOT NULL,
 PRIMARY KEY(revision_id,user_id)
);
CREATE TABLE impression_replies (
 id TEXT PRIMARY KEY,
 revision_id TEXT NOT NULL REFERENCES note_revisions(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 body TEXT NOT NULL,
 created_at TEXT NOT NULL
);
CREATE INDEX replies_by_revision ON impression_replies(revision_id,created_at,id);
CREATE TABLE community_notifications (
 id TEXT PRIMARY KEY,
 recipient_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 actor_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 revision_id TEXT NOT NULL REFERENCES note_revisions(id) ON DELETE CASCADE,
 reply_id TEXT REFERENCES impression_replies(id) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK(kind IN ('like','reply')),
 created_at TEXT NOT NULL,
 read_at TEXT
);
CREATE INDEX notifications_by_recipient ON community_notifications(recipient_id,created_at DESC,id);
CREATE UNIQUE INDEX notification_like ON community_notifications(actor_id,revision_id) WHERE kind='like';
CREATE INDEX ratings_subject_current ON overall_ratings(subject_id,user_id,rated_at DESC);
INSERT INTO schema_migrations VALUES(14,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
