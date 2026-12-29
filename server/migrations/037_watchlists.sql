-- Explicit upgrade only. The caller checks v36 and holds BEGIN IMMEDIATE.
CREATE TABLE watchlists (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL CHECK(length(id) BETWEEN 1 AND 200 AND instr(id,char(0))=0 AND id NOT GLOB '*[^A-Za-z0-9_-]*'),
  name TEXT NOT NULL CHECK(length(trim(name))>0 AND length(name) BETWEEN 1 AND 24 AND instr(name,char(0))=0),
  name_key TEXT NOT NULL CHECK(length(trim(name_key))>0 AND instr(name_key,char(0))=0),
  description TEXT NOT NULL CHECK(length(description)<=90 AND instr(description,char(0))=0),
  mascot TEXT NOT NULL CHECK(mascot IN ('momo','lemon','matcha','taro','soda','orange','milk','cocoa')),
  pinned INTEGER NOT NULL CHECK(pinned IN (0,1)),
  version INTEGER NOT NULL CHECK(version BETWEEN 1 AND 2147483647),
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER,
  CHECK(created_at>=0 AND updated_at BETWEEN created_at AND 253402300799999),
  CHECK(deleted_at IS NULL OR deleted_at BETWEEN updated_at AND 253402300799999),
  PRIMARY KEY(user_id,id)
) STRICT;
CREATE UNIQUE INDEX wl_name ON watchlists(user_id,name_key) WHERE deleted_at IS NULL;
CREATE INDEX wl_home ON watchlists(user_id,pinned DESC,updated_at DESC,id) WHERE deleted_at IS NULL;
CREATE INDEX wl_delete ON watchlists(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE TABLE watchlist_items (
  user_id TEXT NOT NULL, list_id TEXT NOT NULL,
  subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE RESTRICT,
  position INTEGER NOT NULL, added_at INTEGER NOT NULL, removed_at INTEGER,
  CHECK(added_at BETWEEN 0 AND 253402300799999),
  CHECK(removed_at IS NULL OR removed_at BETWEEN added_at AND 253402300799999),
  PRIMARY KEY(user_id,list_id,subject_id),
  FOREIGN KEY(user_id,list_id) REFERENCES watchlists(user_id,id) ON DELETE CASCADE
) STRICT;
CREATE INDEX wl_by_subject ON watchlist_items(subject_id,user_id,list_id);
CREATE INDEX wl_order ON watchlist_items(user_id,list_id,position,subject_id) WHERE removed_at IS NULL;
CREATE INDEX wl_remove ON watchlist_items(removed_at) WHERE removed_at IS NOT NULL;
-- Retain minimal receipts even after a list is gone. No list foreign key on replay.
CREATE TABLE watchlist_requests (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL CHECK(length(request_id)=36 AND instr(request_id,char(0))=0), op TEXT NOT NULL
    CHECK(op IN ('create','edit','delete','changes','undo','watchlists','personal','all')),
  fingerprint TEXT NOT NULL CHECK(length(CAST(fingerprint AS BLOB))=64 AND instr(fingerprint,char(0))=0 AND fingerprint NOT GLOB '*[^0-9a-f]*'),
  result_json TEXT NOT NULL CHECK(json_valid(result_json) AND length(CAST(result_json AS BLOB))<=32768),
  undo_json TEXT CHECK(undo_json IS NULL OR
    (json_valid(undo_json) AND length(CAST(undo_json AS BLOB))<=1048576)),
  undo_until INTEGER, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  CHECK(created_at>=0 AND expires_at>created_at AND expires_at<=253402300799999),
  CHECK((undo_json IS NULL AND undo_until IS NULL) OR
    (undo_json IS NOT NULL AND undo_until IS NOT NULL AND op IN ('changes','delete')
     AND undo_until>created_at AND undo_until<=expires_at)),
  PRIMARY KEY(user_id,request_id)
) STRICT;
CREATE INDEX wl_user_expiry ON watchlist_requests(user_id,expires_at);
CREATE INDEX wl_user_undo ON watchlist_requests(user_id,undo_until) WHERE undo_until IS NOT NULL;
CREATE INDEX wl_expiry ON watchlist_requests(expires_at);
CREATE INDEX wl_undo ON watchlist_requests(undo_until) WHERE undo_until IS NOT NULL;
INSERT INTO schema_migrations VALUES(37,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
