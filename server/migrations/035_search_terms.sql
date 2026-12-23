-- 管理员维护的关联搜索词。作品按 Bangumi 编号记录，目录重建后仍能对上。
CREATE TABLE search_terms (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 term TEXT NOT NULL,
 key TEXT NOT NULL UNIQUE,
 note TEXT NOT NULL DEFAULT '',
 enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
 revision INTEGER NOT NULL DEFAULT 1,
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL
);
CREATE TABLE search_term_works (
 term_id INTEGER NOT NULL REFERENCES search_terms(id) ON DELETE CASCADE,
 bgm INTEGER NOT NULL,
 position INTEGER CHECK (position BETWEEN 1 AND 500),
 PRIMARY KEY (term_id, bgm),
 UNIQUE (term_id, position)
);
CREATE INDEX search_term_works_bgm ON search_term_works(bgm);
-- 原 server/custom_aliases.json 的两条。
INSERT INTO search_terms(id,term,key,note,created_at,updated_at) VALUES
 (1,'骨王','骨王','OVERLORD 第一季。社区用角色称呼代指作品。',strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 (2,'京紫','京紫','紫罗兰永恒花园。社区用制作方简称和作品简称组合称呼。',strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'));
INSERT INTO search_term_works(term_id,bgm) VALUES (1,112146),(2,183878);
INSERT INTO schema_migrations VALUES(35,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
