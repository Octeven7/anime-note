-- Materialize only anime-to-anime edges. Keep source codes, not inferred viewing order.
CREATE VIEW archive_series AS
 SELECT s.id subject_id,t.id related_id,CAST(json_extract(r.payload,'$.relation_type') AS INTEGER) relation_type,
 min(coalesce(CAST(json_extract(r.payload,'$.order') AS INTEGER),0)) position
 FROM archive_records r
 JOIN subjects s ON s.bangumi_id=json_extract(r.payload,'$.subject_id')
 JOIN subjects t ON t.bangumi_id=json_extract(r.payload,'$.related_subject_id')
 WHERE r.dataset='subject-relations' AND s.id<>t.id AND json_type(r.payload,'$.relation_type')='integer'
 GROUP BY s.id,t.id,3;
CREATE TABLE series_links(
 subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
 related_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
 relation_type INTEGER NOT NULL, position INTEGER NOT NULL,
 PRIMARY KEY(subject_id,related_id,relation_type), CHECK(subject_id<>related_id)
) WITHOUT ROWID;
CREATE INDEX series_reverse ON series_links(related_id,subject_id);
INSERT INTO series_links SELECT * FROM archive_series;
CREATE TABLE series_overrides(
 subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
 related_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK(kind IN ('prequel','sequel','side','parent','summary','original','world','alternateWorld','adaptation','alternateVersion','character','collaboration','spinoff','main','related','hidden')),
 position INTEGER NOT NULL DEFAULT 0,
 updated_at TEXT NOT NULL,
 PRIMARY KEY(subject_id,related_id), CHECK(subject_id<>related_id)
) WITHOUT ROWID;
INSERT INTO schema_migrations VALUES(31,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
