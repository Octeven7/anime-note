CREATE TABLE bangumi_watched_retries (
  user_id TEXT NOT NULL REFERENCES bangumi_connections(user_id) ON DELETE CASCADE,
  episode_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  retry_at INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(user_id,episode_id),
  FOREIGN KEY(user_id,episode_id) REFERENCES episode_progress(user_id,episode_id) ON DELETE CASCADE
);
CREATE INDEX bangumi_watched_due ON bangumi_watched_retries(retry_at) WHERE retry_at IS NOT NULL;
CREATE TRIGGER clear_disabled_watched AFTER UPDATE OF sync_watched,bangumi_id ON bangumi_connections
WHEN NEW.sync_watched=0 OR OLD.bangumi_id<>NEW.bangumi_id BEGIN
  DELETE FROM bangumi_watched_retries WHERE user_id=NEW.user_id;
END;
CREATE TRIGGER clear_unwatched_retry AFTER UPDATE OF watched ON episode_progress WHEN NEW.watched=0 BEGIN
  DELETE FROM bangumi_watched_retries WHERE user_id=NEW.user_id AND episode_id=NEW.episode_id;
END;
CREATE TABLE bangumi_rating_retries (
  user_id TEXT NOT NULL REFERENCES bangumi_connections(user_id) ON DELETE CASCADE,
  subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  rating_id TEXT NOT NULL REFERENCES overall_ratings(id) ON DELETE CASCADE,
  retry_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(user_id,subject_id)
);
CREATE INDEX bangumi_rating_due ON bangumi_rating_retries(retry_at);
CREATE TRIGGER clear_disabled_rating AFTER UPDATE OF sync_rating,bangumi_id ON bangumi_connections
WHEN NEW.sync_rating=0 OR OLD.bangumi_id<>NEW.bangumi_id BEGIN
  DELETE FROM bangumi_rating_retries WHERE user_id=NEW.user_id;
END;
CREATE INDEX bangumi_watched_request ON bangumi_watched_retries(user_id,request_id);
CREATE INDEX public_catalog_votes ON subjects(rating_count,score,bangumi_id,id) WHERE nsfw=0;
-- Keep the exact sortable mean available without a per-candidate ratings lookup.
CREATE VIEW catalog_score_source AS
  SELECT s.id, coalesce(1.0*r.sum/nullif(r.total,0),s.score) AS score,
         s.rating_count AS votes, s.bangumi_id
  FROM subjects s LEFT JOIN subject_ratings r ON r.subject_id=s.id;
CREATE TABLE catalog_score_order (
  id TEXT PRIMARY KEY REFERENCES subjects(id) ON DELETE CASCADE,
  score REAL, votes INTEGER, bangumi_id INTEGER NOT NULL
);
INSERT INTO catalog_score_order SELECT * FROM catalog_score_source;
CREATE INDEX catalog_score_rank ON catalog_score_order(score DESC,votes DESC,bangumi_id);
CREATE TRIGGER catalog_score_new AFTER INSERT ON subjects BEGIN
  INSERT INTO catalog_score_order SELECT * FROM catalog_score_source WHERE id=NEW.id;
END;
CREATE TRIGGER catalog_score_subject AFTER UPDATE OF score,rating_count,bangumi_id ON subjects BEGIN
  UPDATE catalog_score_order SET (score,votes,bangumi_id)=(
    SELECT score,votes,bangumi_id FROM catalog_score_source WHERE id=NEW.id
  ) WHERE id=NEW.id;
END;
CREATE TRIGGER catalog_score_distribution AFTER INSERT ON subject_ratings BEGIN
  UPDATE catalog_score_order SET score=(SELECT score FROM catalog_score_source WHERE id=NEW.subject_id) WHERE id=NEW.subject_id;
END;
CREATE TRIGGER catalog_score_revised AFTER UPDATE OF subject_id,sum,total ON subject_ratings BEGIN
  UPDATE catalog_score_order SET score=(SELECT s.score FROM catalog_score_source s WHERE s.id=catalog_score_order.id)
    WHERE id IN (OLD.subject_id,NEW.subject_id);
END;
CREATE TRIGGER catalog_score_removed AFTER DELETE ON subject_ratings BEGIN
  UPDATE catalog_score_order SET score=(SELECT score FROM catalog_score_source WHERE id=OLD.subject_id) WHERE id=OLD.subject_id;
END;
INSERT INTO schema_migrations VALUES(21,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
