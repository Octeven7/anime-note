import { randomUUID } from 'node:crypto';
import { transaction } from './database.mjs';
import { InputError } from './catalog.mjs';
import { annualStats, impressionAudience, object, ServiceError } from './personal.mjs';

const timestamp = () => new Date().toISOString();
const notFound = () => new ServiceError(404, '资源不存在', 'NOT_FOUND');
const defaults = {
  defaultVisibility: 'private',
  allowFollowers: true,
  publicProfile: false,
  shareRatings: false,
};

export function preferences(db, userId) {
  const row = db.prepare('SELECT * FROM account_preferences WHERE user_id=?').get(userId);
  return row
    ? {
        defaultVisibility: row.default_visibility,
        allowFollowers: !!row.allow_followers,
        publicProfile: !!row.public_profile,
        shareRatings: !!row.share_ratings,
      }
    : { ...defaults };
}

export function updatePreferences(db, userId, input) {
  object(input, Object.keys(defaults));
  const settings = { ...preferences(db, userId), ...input };
  if (
    !['private', 'followers', 'public'].includes(settings.defaultVisibility) ||
    ['allowFollowers', 'publicProfile', 'shareRatings'].some(
      (key) => typeof settings[key] !== 'boolean',
    )
  )
    throw new InputError('无效隐私设置');
  db.prepare(
    `INSERT INTO account_preferences VALUES(?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET
       default_visibility=excluded.default_visibility, allow_followers=excluded.allow_followers,
       public_profile=excluded.public_profile, share_ratings=excluded.share_ratings`,
  ).run(
    userId,
    settings.defaultVisibility,
    +settings.allowFollowers,
    +settings.publicProfile,
    +settings.shareRatings,
  );
  return settings;
}

export function setFollow(db, viewerId, userId, following) {
  if (viewerId === userId) throw new InputError('不能关注自己');
  if (!following) {
    db.prepare('DELETE FROM user_follows WHERE follower_id=? AND followed_id=?').run(
      viewerId,
      userId,
    );
    return { following };
  }
  if (!db.prepare('SELECT 1 FROM account_credentials WHERE user_id=?').get(userId))
    throw notFound();
  if (!preferences(db, userId).allowFollowers)
    throw new ServiceError(403, '该用户未开放关注', 'FORBIDDEN');
  db.prepare('INSERT OR IGNORE INTO user_follows VALUES(?,?)').run(viewerId, userId);
  return { following };
}

export function follows(db, userId) {
  return {
    items: db
      .prepare(
        `SELECT u.id,u.display_name AS displayName FROM user_follows f
       JOIN users u ON u.id=f.followed_id WHERE f.follower_id=? ORDER BY u.display_name,u.id`,
      )
      .all(userId),
  };
}

export function publicProfile(db, userId, p, viewerId) {
  const user = db
    .prepare(
      `SELECT u.id,u.display_name AS displayName FROM users u
       JOIN account_credentials a ON a.user_id=u.id
       JOIN account_preferences p ON p.user_id=u.id AND p.public_profile=1 WHERE u.id=?`,
    )
    .get(userId);
  if (!user) throw notFound();
  const shelf = db
    .prepare(
      `SELECT s.id,coalesce(nullif(s.name_cn,''),s.name) AS title
       FROM collections c JOIN subjects s ON s.id=c.subject_id
      WHERE c.user_id=? AND c.status='doing' AND s.nsfw=0
        AND NOT EXISTS (SELECT 1 FROM bangumi_private_subjects b WHERE b.user_id=c.user_id AND b.subject_id=c.subject_id)
      ORDER BY c.updated_at DESC,s.id LIMIT 30`,
    )
    .all(userId);
  const reviews = db
    .prepare(
      `SELECT n.id AS noteId,n.subject_id AS subjectId,r.created_at AS createdAt,r.spoiler,r.title,r.body
       FROM notes n JOIN note_revisions r ON r.id=n.published_revision_id
       JOIN subjects s ON s.id=n.subject_id AND s.nsfw=0
      WHERE n.user_id=? AND n.deleted_at IS NULL AND n.scope='overall' AND r.is_public=1
      ORDER BY r.created_at DESC,r.id LIMIT 30`,
    )
    .all(userId)
    .map(({ title, body, spoiler, ...row }) => ({
      ...row,
      spoiler: !!spoiler,
      ...(spoiler ? {} : { title, body }),
    }));
  const following = !!db
    .prepare('SELECT 1 FROM user_follows WHERE follower_id=? AND followed_id=?')
    .get(viewerId, userId);
  return {
    user,
    following,
    shelf,
    reviews,
    stats: annualStats(db, userId, p, { publicOnly: true }),
  };
}

export function communityRating(db, subjectId) {
  if (!db.prepare('SELECT 1 FROM subjects WHERE id=? AND nsfw=0').get(subjectId)) throw notFound();
  const minimum = 5;
  const result = db
    .prepare(
      `WITH scores AS (
      SELECT r.score,row_number() OVER (PARTITION BY r.user_id ORDER BY r.rated_at DESC,r.rowid DESC) AS position
        FROM overall_ratings r JOIN account_credentials a ON a.user_id=r.user_id
        JOIN account_preferences p ON p.user_id=r.user_id AND p.share_ratings=1
       WHERE r.subject_id=? AND NOT EXISTS
        (SELECT 1 FROM bangumi_private_subjects b WHERE b.user_id=r.user_id AND b.subject_id=r.subject_id)
    ) SELECT count(*) AS count,round(avg(score),1) AS score FROM scores WHERE position=1`,
    )
    .get(subjectId);
  return result.count >= minimum
    ? { available: true, ...result, minimum }
    : { available: false, count: null, score: null, minimum };
}

function sharedRevision(db, viewerId, noteId) {
  const row = db
    .prepare(
      `SELECT r.id,n.user_id AS ownerId,r.spoiler
       FROM notes n JOIN note_revisions r ON r.id=n.published_revision_id
       JOIN subjects s ON s.id=n.subject_id AND s.nsfw=0
      WHERE n.id=? AND n.deleted_at IS NULL AND n.user_id<>'local-user' AND ${impressionAudience}`,
    )
    .get(noteId, viewerId, viewerId);
  if (!row) throw notFound();
  return row;
}

export function impressionReplies(db, viewerId, noteId, p) {
  const revision = sharedRevision(db, viewerId, noteId);
  const page = Number(p.get('page') ?? 1);
  if (!Number.isInteger(page) || page < 1 || page > 10000) throw new InputError('无效页码');
  if (revision.spoiler && p.get('includeSpoilers') !== 'true')
    return { page, items: [], hidden: true };
  return {
    page,
    hidden: false,
    items: db
      .prepare(
        `SELECT r.id,r.body,r.user_id AS authorId,u.display_name AS author,r.created_at AS createdAt
       FROM impression_replies r JOIN users u ON u.id=r.user_id
      WHERE r.revision_id=? AND r.id NOT IN (SELECT id FROM hidden_replies) ORDER BY r.created_at,r.id LIMIT 20 OFFSET ?`,
      )
      .all(revision.id, (page - 1) * 20),
  };
}

function notify(db, revision, actorId, kind, replyId, at) {
  if (revision.ownerId === actorId) return;
  db.prepare('INSERT OR IGNORE INTO community_notifications VALUES(?,?,?,?,?,?,?,NULL)').run(
    randomUUID(),
    revision.ownerId,
    actorId,
    revision.id,
    replyId,
    kind,
    at,
  );
}

export function setLike(db, viewerId, noteId, liked) {
  return transaction(db, () => {
    const revision = sharedRevision(db, viewerId, noteId);
    if (liked) {
      const at = timestamp();
      const { changes } = db
        .prepare('INSERT OR IGNORE INTO impression_likes VALUES(?,?,?)')
        .run(revision.id, viewerId, at);
      if (changes) notify(db, revision, viewerId, 'like', null, at);
    } else {
      db.prepare('DELETE FROM impression_likes WHERE revision_id=? AND user_id=?').run(
        revision.id,
        viewerId,
      );
    }
    return {
      liked,
      count: db
        .prepare('SELECT count(*) AS n FROM impression_likes WHERE revision_id=?')
        .get(revision.id).n,
    };
  });
}

export function addReply(db, viewerId, noteId, input) {
  object(input, ['body']);
  if (typeof input.body !== 'string' || !input.body.trim() || [...input.body].length > 2000)
    throw new InputError('回复须为 1 至 2000 字');
  return transaction(db, () => {
    const revision = sharedRevision(db, viewerId, noteId);
    const id = randomUUID(),
      at = timestamp(),
      body = input.body.trim();
    db.prepare('INSERT INTO impression_replies VALUES(?,?,?,?,?)').run(
      id,
      revision.id,
      viewerId,
      body,
      at,
    );
    notify(db, revision, viewerId, 'reply', id, at);
    return { id, body, authorId: viewerId, createdAt: at };
  });
}

export function removeReply(db, viewerId, noteId, replyId) {
  const revision = sharedRevision(db, viewerId, noteId);
  const { changes } = db
    .prepare('DELETE FROM impression_replies WHERE revision_id=? AND id=? AND (user_id=? OR ?=?)')
    .run(revision.id, replyId, viewerId, revision.ownerId, viewerId);
  if (!changes) throw notFound();
  return { deleted: true };
}

const visibleNotifications = `FROM community_notifications x
  JOIN users u ON u.id=x.actor_id
  JOIN notes n ON n.published_revision_id=x.revision_id
  WHERE x.recipient_id=? AND n.user_id=? AND n.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM hidden_replies h WHERE h.id=x.reply_id)`;

export function notifications(db, userId, params) {
  const page = Number(params.get('page') ?? 1);
  if (!Number.isInteger(page) || page < 1 || page > 10000) throw new InputError('无效页码');
  const limit = 50;
  const { total, unreadCount } = db
    .prepare(
      `SELECT count(*) AS total, count(*) FILTER (WHERE x.read_at IS NULL) AS unreadCount
       ${visibleNotifications}`,
    )
    .get(userId, userId);
  return {
    page,
    limit,
    total,
    unreadCount,
    items: db
      .prepare(
        `SELECT x.id,x.kind,u.display_name AS actor,x.actor_id AS actorId,n.id AS noteId,
            n.subject_id AS subjectId,x.reply_id AS replyId,x.created_at AS createdAt,x.read_at AS readAt
       ${visibleNotifications}
       ORDER BY x.created_at DESC,x.id LIMIT ? OFFSET ?`,
      )
      .all(userId, userId, limit, (page - 1) * limit),
  };
}

export function markNotification(db, userId, id) {
  const { changes } = db
    .prepare(
      `UPDATE community_notifications SET read_at=coalesce(read_at,?)
       WHERE id=(SELECT x.id ${visibleNotifications} AND x.id=?)`,
    )
    .run(timestamp(), userId, userId, id);
  if (!changes) throw notFound();
  return { read: true };
}

export function markAllNotifications(db, userId) {
  const { changes } = db
    .prepare(
      `UPDATE community_notifications SET read_at=?
       WHERE id IN (SELECT x.id ${visibleNotifications} AND x.read_at IS NULL)`,
    )
    .run(timestamp(), userId, userId);
  return { markedCount: Number(changes) };
}

export function deleteAccount(db, userId) {
  return transaction(db, () => {
    if (!db.prepare('SELECT 1 FROM account_credentials WHERE user_id=?').get(userId))
      throw notFound();
    db.prepare(
      `UPDATE overall_ratings SET revision_id=NULL WHERE revision_id IN (
         SELECT r.id FROM note_revisions r JOIN notes n ON n.id=r.note_id WHERE n.user_id=?)`,
    ).run(userId);
    for (const table of [
      'overall_ratings',
      'idempotency_keys',
      'collections',
      'episode_progress',
      'watch_events',
    ])
      db.prepare(`DELETE FROM ${table} WHERE user_id=?`).run(userId);
    db.prepare('UPDATE notes SET published_revision_id=NULL WHERE user_id=?').run(userId);
    for (const table of ['note_drafts', 'note_revisions'])
      db.prepare(
        `DELETE FROM ${table} WHERE note_id IN (SELECT id FROM notes WHERE user_id=?)`,
      ).run(userId);
    db.prepare('DELETE FROM notes WHERE user_id=?').run(userId);
    db.prepare('DELETE FROM invite_codes WHERE used_by=?').run(userId);
    db.prepare('DELETE FROM users WHERE id=?').run(userId);
    return { deleted: true };
  });
}
