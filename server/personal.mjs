import { randomUUID, createHash } from 'node:crypto';
import { transaction } from './database.mjs';
import { declaredEpisodeCount, InputError, serialize } from './catalog.mjs';
import { normalizeTimestamp } from './time.mjs';

// The local profile is selected only by the explicit local request entry point.
// Invite users always arrive as a userId resolved from the server-side session.
export const LOCAL_USER_ID = 'local-user';
export class ServiceError extends Error {
  constructor(status, message, code = null, { retryAfter = null } = {}) {
    super(message);
    this.status = status;
    if (code) this.code = code;
    if (retryAfter !== null) this.retryAfter = retryAfter;
  }
}
const now = () => new Date().toISOString();
const feelings = ['awful', 'weak', 'fair', 'good', 'masterpiece'];
const trimWhitespace = (value) =>
  `trim(${value},char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279))`;
const meaningfulDraft = `(${trimWhitespace('d.title')}<>'' OR ${trimWhitespace('d.body')}<>'' OR d.feeling IS NOT NULL OR EXISTS(SELECT 1 FROM json_each(d.scenes) scene WHERE ${trimWhitespace("json_extract(scene.value,'$.text')")}<>'') OR n.published_revision_id IS NOT NULL OR (json_array_length(d.scenes)>0 AND EXISTS(SELECT 1 FROM companion_batches b WHERE b.note_id=n.id)))`;
const revisionScore = (alias) =>
  `COALESCE(${alias}.score_snapshot,(SELECT o.score FROM overall_ratings o JOIN note_revisions scored ON scored.id=o.revision_id WHERE scored.note_id=${alias}.note_id AND scored.version<=${alias}.version ORDER BY scored.version DESC LIMIT 1))`;
export function object(value, keys) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !keys.includes(k))
  )
    throw new InputError('请求包含无效字段');
  return value;
}
export function string(value, label, max = 200) {
  if (typeof value !== 'string' || !value.length || value.length > max)
    throw new InputError(`${label}格式错误`);
  return value;
}
function subject(db, id) {
  string(id, '作品ID');
  if (!db.prepare('SELECT id FROM subjects WHERE id=?').get(id))
    throw new ServiceError(404, '作品不存在');
}
function episode(db, subjectId, episodeId) {
  string(episodeId, '章节ID');
  if (!db.prepare('SELECT id FROM episodes WHERE id=? AND subject_id=?').get(episodeId, subjectId))
    throw new InputError('章节不属于该作品，或尚未导入章节资料');
}
function ownNote(db, userId, id, includeDeleted = false) {
  const n = db.prepare('SELECT * FROM notes WHERE id=? AND user_id=?').get(id, userId);
  if (!n || (!includeDeleted && n.deleted_at))
    throw new ServiceError(404, '笔记不存在', 'NOT_FOUND');
  return n;
}
function version(n, value) {
  if (!Number.isInteger(value) || value < 0) throw new InputError('必须提供 expectedVersion');
  if (n.version !== value) throw new ServiceError(409, '笔记已被其他页面修改，请重新读取后保存');
}
export function validateContent(value, scope) {
  const title = value.title ?? '';
  if (typeof title !== 'string' || title.length > 200) throw new InputError('标题最多200字');
  const body = value.body === undefined ? '' : value.body,
    feeling = value.feeling ?? null,
    scenes = value.scenes === undefined ? [] : value.scenes,
    isPublic = value.isPublic === undefined ? false : value.isPublic;
  if (typeof body !== 'string' || body.length > 100000) throw new InputError('正文最多 100000 字');
  if (feeling !== null && !feelings.includes(feeling)) throw new InputError('无效观感');
  if (scope === 'overall' && feeling !== null) throw new InputError('整体评价不使用单集观感');
  if (typeof isPublic !== 'boolean') throw new InputError('isPublic 必须是布尔值');
  if (!Array.isArray(scenes) || scenes.length > 50) throw new InputError('名场面最多 50 条');
  for (const s of scenes) {
    object(s, ['time', 'text', 'sceneId']);
    if (
      s.sceneId !== undefined &&
      (typeof s.sceneId !== 'string' || !/^capture-[a-f0-9-]{36}-\d+$/.test(s.sceneId))
    )
      throw new InputError('无效的名场面标识');
    if (
      typeof s.time !== 'string' ||
      normalizeTimestamp(s.time) === null ||
      typeof s.text !== 'string' ||
      s.text.length > 1000
    )
      throw new InputError('名场面需要有效时间和最多 1000 字描述');
  }
  if (scope === 'overall' && scenes.length) throw new InputError('整体评价不使用单集名场面');
  return {
    title,
    body,
    feeling,
    scenes: scenes.map((s) => ({ ...s, time: normalizeTimestamp(s.time) })),
    isPublic,
  };
}
const serializeRevision = (r) =>
  r
    ? {
        id: r.id,
        version: r.version,
        state: r.state,
        body: r.body,
        title: r.title || '',
        feeling: r.feeling,
        scenes: JSON.parse(r.scenes),
        isPublic: !!r.is_public,
        visibility: r.is_public ? 'public' : r.followers ? 'followers' : 'private',
        spoiler: r.spoiler === null ? null : !!r.spoiler,
        createdAt: r.created_at,
        score: r.overall_score ?? null,
      }
    : null;

// Legacy attachments predate scene IDs. Both the note and image responses must
// use the same synthesized ID for a matching scene.
export const legacyCaptureSceneId = (noteId, index) => {
  const original = noteId.slice(5);
  if (/^[a-f0-9-]{36}$/.test(original)) return `capture-${original}-${index}`;
  const fallback = createHash('sha256').update(noteId).digest('hex').slice(0, 36);
  return `capture-${fallback}-${index}`;
};

export function linkLegacyCaptureScenes(scenes, noteId, legacyImages) {
  for (const { index, time } of legacyImages) {
    const sceneId = legacyCaptureSceneId(noteId, index);
    if (scenes.some((scene) => scene.sceneId === sceneId)) continue;
    const match = scenes.find((scene) => !scene.sceneId && scene.time === time);
    if (match) match.sceneId = sceneId;
  }
}

export function getNote(db, userId, id) {
  const n = ownNote(db, userId, id),
    d = db
      .prepare(
        'SELECT d.*,f.note_id IS NOT NULL AS followers FROM note_drafts d LEFT JOIN follower_drafts f ON f.note_id=d.note_id WHERE d.note_id=?',
      )
      .get(id);
  const p = n.published_revision_id
    ? db
        .prepare(
          `SELECT r.*,f.revision_id IS NOT NULL AS followers,${revisionScore('r')} overall_score FROM note_revisions r LEFT JOIN follower_revisions f ON f.revision_id=r.id WHERE r.id=? AND r.note_id=?`,
        )
        .get(n.published_revision_id, id)
    : null;
  const s = db.prepare('SELECT name,name_cn FROM subjects WHERE id=?').get(n.subject_id);
  const e = n.episode_id
    ? db.prepare('SELECT sort,name,name_cn,type FROM episodes WHERE id=?').get(n.episode_id)
    : null;
  const companion = db
    .prepare(
      `SELECT (
          SELECT json_group_array(json_object('index', key, 'time', json_extract(value,'$.time')))
          FROM json_each(b.images)
          WHERE coalesce(json_extract(value,'$.sceneId'),'')=''
        ) AS legacy_images
        FROM companion_batches b WHERE b.note_id=?`,
    )
    .get(n.id);
  const draftScenes = d ? JSON.parse(d.scenes) : [];
  if (companion) linkLegacyCaptureScenes(draftScenes, n.id, JSON.parse(companion.legacy_images));
  return {
    id: n.id,
    companion: !!companion,
    subjectId: n.subject_id,
    subjectTitle: s.name_cn || s.name,
    episodeId: n.episode_id,
    episode: e,
    scope: n.scope,
    version: n.version,
    createdAt: n.created_at,
    updatedAt: n.updated_at,
    draft: d
      ? {
          body: d.body,
          title: d.title || '',
          feeling: d.feeling,
          scenes: draftScenes,
          isPublic: !!d.is_public,
          visibility: d.is_public ? 'public' : d.followers ? 'followers' : 'private',
          spoiler: null,
          updatedAt: d.updated_at,
        }
      : null,
    published: serializeRevision(p),
  };
}
function visibilityFor(input, fallback = 'private') {
  const visibility =
    input.visibility === undefined
      ? input.isPublic === undefined
        ? fallback
        : input.isPublic
          ? 'public'
          : 'private'
      : input.visibility;
  if (
    !['private', 'followers', 'public'].includes(visibility) ||
    (input.isPublic !== undefined &&
      (typeof input.isPublic !== 'boolean' || input.isPublic !== (visibility === 'public')))
  )
    throw new InputError('无效笔记可见范围');
  return visibility;
}
function writeDraft(db, id, c, t, visibility) {
  db.prepare(
    'INSERT INTO note_drafts(note_id,body,feeling,scenes,is_public,updated_at,title) VALUES(?,?,?,?,?,?,?) ON CONFLICT(note_id) DO UPDATE SET body=excluded.body,feeling=excluded.feeling,scenes=excluded.scenes,is_public=excluded.is_public,updated_at=excluded.updated_at,title=excluded.title',
  ).run(id, c.body, c.feeling, JSON.stringify(c.scenes), c.isPublic ? 1 : 0, t, c.title);
  if (visibility === 'followers')
    db.prepare('INSERT OR IGNORE INTO follower_drafts VALUES(?)').run(id);
  else db.prepare('DELETE FROM follower_drafts WHERE note_id=?').run(id);
}
export function noteMarksWatched(content) {
  return !!(
    content &&
    (content.body.trim() || content.feeling || content.scenes.some((s) => s.text.trim()))
  );
}

export function noteRequestHash(subjectId, episodeId, scope, content, visibility) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        subjectId,
        episodeId ?? null,
        scope,
        content,
        ...(visibility === 'followers' ? [visibility] : []),
      ]),
    )
    .digest('hex');
}

export function createNote(db, userId, input, { updateProgress = true } = {}) {
  object(input, [
    'subjectId',
    'episodeId',
    'scope',
    'body',
    'title',
    'feeling',
    'scenes',
    'isPublic',
    'visibility',
    'idempotencyKey',
  ]);
  if (!['episode', 'overall'].includes(input.scope))
    throw new InputError('scope 必须为 episode 或 overall');
  subject(db, input.subjectId);
  if (input.scope === 'episode') episode(db, input.subjectId, input.episodeId);
  else if (input.episodeId !== undefined && input.episodeId !== null)
    throw new InputError('整体评价不能绑定单集');
  const fallback = db
    .prepare('SELECT default_visibility FROM account_preferences WHERE user_id=?')
    .get(userId)?.default_visibility;
  const visibility = visibilityFor(input, fallback);
  const c = validateContent({ ...input, isPublic: visibility === 'public' }, input.scope),
    key = input.idempotencyKey;
  if (key !== undefined) string(key, '幂等键', 128);
  const hash = noteRequestHash(input.subjectId, input.episodeId, input.scope, c, visibility);
  return transaction(db, () => {
    if (key) {
      const previous = db
        .prepare('SELECT * FROM idempotency_keys WHERE user_id=? AND key=?')
        .get(userId, key);
      if (previous) {
        if (previous.request_hash !== hash) throw new ServiceError(409, '幂等键已用于其他内容');
        return getNote(db, userId, previous.resource_id);
      }
    }
    const id = `note_${randomUUID()}`,
      t = now();
    db.prepare(
      'INSERT INTO notes(id,user_id,subject_id,episode_id,scope,created_at,version,updated_at) VALUES(?,?,?,?,?,?,1,?)',
    ).run(id, userId, input.subjectId, input.episodeId ?? null, input.scope, t, t);
    writeDraft(db, id, c, t, visibility);
    if (updateProgress && input.scope === 'episode' && noteMarksWatched(c))
      markEpisodes(db, userId, input.subjectId, input.episodeId, true);
    if (key) db.prepare('INSERT INTO idempotency_keys VALUES(?,?,?,?)').run(userId, key, hash, id);
    return getNote(db, userId, id);
  });
}
export function saveDraft(db, userId, id, input) {
  object(input, [
    'expectedVersion',
    'title',
    'body',
    'feeling',
    'scenes',
    'isPublic',
    'visibility',
  ]);
  return transaction(db, () => {
    const n = ownNote(db, userId, id);
    version(n, input.expectedVersion);
    const old = getNote(db, userId, id).draft;
    const visibility = visibilityFor(input, old.visibility);
    const c = validateContent({ ...old, ...input, isPublic: visibility === 'public' }, n.scope),
      t = now();
    writeDraft(db, id, c, t, visibility);
    db.prepare('UPDATE notes SET version=version+1,updated_at=? WHERE id=? AND user_id=?').run(
      t,
      id,
      userId,
    );
    if (
      n.scope === 'episode' &&
      noteMarksWatched(c) &&
      !db.prepare('SELECT 1 FROM companion_batches WHERE note_id=?').get(id)
    )
      markEpisodes(db, userId, n.subject_id, n.episode_id, true);
    return getNote(db, userId, id);
  });
}
export function publishNote(
  db,
  userId,
  id,
  input,
  { allowPublic = true, allowFollowers = false, onPublished } = {},
) {
  object(input, ['expectedVersion', 'spoiler', 'score', 'ratingSnapshot']);
  return transaction(db, () => {
    const n = ownNote(db, userId, id);
    version(n, input.expectedVersion);
    const note = getNote(db, userId, id);
    const c = note.draft;
    if (!c) throw new InputError('没有可发布的草稿');
    const privateCapture = note.companion && c.visibility === 'private';
    const hasScene = (s) => s.text.trim() || (privateCapture && s.time);
    if ((!allowPublic && c.isPublic) || (!allowFollowers && c.visibility === 'followers'))
      throw new ServiceError(403, '邀请制内测暂不开放公开发布', 'FEATURE_DISABLED');
    if (
      input.score !== undefined &&
      (n.scope !== 'overall' ||
        !Number.isInteger(input.score) ||
        input.score < 1 ||
        input.score > 10)
    )
      throw new InputError('只有整体评价可附带1至10整数评分');
    if (
      !c.title.trim() &&
      !c.body.trim() &&
      !c.feeling &&
      !c.scenes.some(hasScene) &&
      input.score === undefined
    )
      throw new InputError('不能发布空白记录');
    if (c.scenes.some((s) => !hasScene(s))) throw new InputError('名场面描述不能为空');
    if (c.visibility !== 'private' && typeof input.spoiler !== 'boolean')
      throw new InputError('公开发布必须重新声明有无剧透');
    if (input.spoiler !== undefined && typeof input.spoiler !== 'boolean')
      throw new InputError('spoiler 必须是布尔值');
    if (
      input.ratingSnapshot !== undefined &&
      (n.scope !== 'overall' ||
        !Number.isInteger(input.ratingSnapshot) ||
        input.ratingSnapshot < 1 ||
        input.ratingSnapshot > 10)
    )
      throw new InputError('评分快照须为1至10整数');
    const previousScore = getNote(db, userId, id).published?.score;
    const snapshot =
      n.scope === 'overall'
        ? (input.score ??
          input.ratingSnapshot ??
          previousScore ??
          ratingHistory(db, userId, n.subject_id).current?.score ??
          null)
        : null;
    const rid = `revision_${randomUUID()}`,
      t = now(),
      next = n.version + 1;
    db.prepare(
      "INSERT INTO note_revisions(id,note_id,version,state,body,feeling,scenes,is_public,spoiler,created_at,title,score_snapshot) VALUES(?,?,?,'published',?,?,?,?,?,?,?,?)",
    ).run(
      rid,
      id,
      next,
      c.body,
      c.feeling,
      JSON.stringify(c.scenes),
      c.isPublic ? 1 : 0,
      c.visibility !== 'private' ? (input.spoiler ? 1 : 0) : null,
      t,
      c.title,
      snapshot,
    );
    if (c.visibility === 'followers')
      db.prepare('INSERT INTO follower_revisions VALUES(?)').run(rid);
    db.prepare(
      'UPDATE notes SET version=?,updated_at=?,published_revision_id=? WHERE id=? AND user_id=?',
    ).run(next, t, rid, id, userId);
    if (input.score !== undefined) insertRating(db, userId, n.subject_id, input.score, rid);
    if (n.scope === 'episode') markEpisodes(db, userId, n.subject_id, n.episode_id, true);
    onPublished?.(rid);
    return getNote(db, userId, id);
  });
}
export function mutateNote(db, userId, id, action, input) {
  object(input, ['expectedVersion']);
  return transaction(db, () => {
    const n = ownNote(db, userId, id, action === 'restore');
    version(n, input.expectedVersion);
    const t = now();
    if (action === 'delete')
      db.prepare(
        'UPDATE notes SET deleted_at=?,version=version+1,updated_at=?,published_revision_id=NULL WHERE id=? AND user_id=?',
      ).run(t, t, id, userId);
    else if (action === 'restore') {
      if (!n.deleted_at) throw new InputError('笔记未删除');
      db.prepare(
        'UPDATE notes SET deleted_at=NULL,version=version+1,updated_at=?,published_revision_id=NULL WHERE id=? AND user_id=?',
      ).run(t, id, userId);
      db.prepare('UPDATE note_drafts SET is_public=0,updated_at=? WHERE note_id=?').run(t, id);
    } else if (action === 'unpublish') {
      db.prepare(
        'UPDATE notes SET published_revision_id=NULL,version=version+1,updated_at=? WHERE id=? AND user_id=?',
      ).run(t, id, userId);
      db.prepare('UPDATE note_drafts SET is_public=0,updated_at=? WHERE note_id=?').run(t, id);
    } else throw new InputError('无效操作');
    if (action !== 'delete') db.prepare('DELETE FROM follower_drafts WHERE note_id=?').run(id);
    return action === 'delete'
      ? { id, deleted: true, version: n.version + 1 }
      : getNote(db, userId, id);
  });
}
export function noteHistory(db, userId, id) {
  ownNote(db, userId, id);
  return db
    .prepare(
      `SELECT r.*,f.revision_id IS NOT NULL AS followers,${revisionScore('r')} overall_score FROM note_revisions r LEFT JOIN follower_revisions f ON f.revision_id=r.id WHERE note_id=? ORDER BY version DESC`,
    )
    .all(id)
    .map(serializeRevision);
}
function pagination(p) {
  const page = Number(p.get('page') || 1),
    limit = Number(p.get('limit') || 20);
  if (
    !Number.isInteger(page) ||
    page < 1 ||
    page > 100000 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100
  )
    throw new InputError('分页参数无效');
  return { page, limit };
}
export function listNotes(db, userId, p) {
  const { page, limit } = pagination(p),
    clauses = ['n.user_id=?', 'n.deleted_at IS NULL'],
    args = [userId];
  if (p.get('meaningful') !== 'false') clauses.push(meaningfulDraft);
  for (const [param, column] of [
    ['subjectId', 'subject_id'],
    ['episodeId', 'episode_id'],
    ['scope', 'scope'],
  ])
    if (p.has(param)) {
      clauses.push(`n.${column}=?`);
      args.push(string(p.get(param), param));
    }
  if (p.has('q')) {
    const q = p.get('q');
    if (q.length > 100) throw new InputError('搜索词最多100字');
    clauses.push(
      "(d.title LIKE ? ESCAPE '\\' OR d.body LIKE ? ESCAPE '\\' OR d.scenes LIKE ? ESCAPE '\\')",
    );
    const pattern = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    args.push(pattern, pattern, pattern);
  }
  const where = clauses.join(' AND '),
    join = 'notes n JOIN note_drafts d ON d.note_id=n.id';
  if (p.get('view') === 'subjects') {
    const total = db
      .prepare(`SELECT count(DISTINCT n.subject_id) n FROM ${join} WHERE ${where}`)
      .get(...args).n;
    const items = db
      .prepare(
        `SELECT s.id,s.bangumi_id,s.name,s.name_cn,s.image_url,
        count(*) AS noteCount,max(n.updated_at) AS latestNoteAt
       FROM ${join} JOIN subjects s ON s.id=n.subject_id
       WHERE ${where}
       GROUP BY s.id
       ORDER BY latestNoteAt DESC,s.id
       LIMIT ? OFFSET ?`,
      )
      .all(...args, limit, (page - 1) * limit);
    return { items, total, page, limit };
  }
  const total = db.prepare(`SELECT count(*) n FROM ${join} WHERE ${where}`).get(...args).n;
  if (p.get('view') === 'index') {
    const rows = db
      .prepare(
        `SELECT n.id,n.subject_id subjectId,n.episode_id episodeId,n.scope,
      n.version,n.created_at createdAt,n.updated_at updatedAt,coalesce(nullif(s.name_cn,''),s.name) subjectTitle,
      e.sort,e.name,e.name_cn,e.type,d.title,d.feeling,d.is_public,d.updated_at draftUpdatedAt,
      f.note_id IS NOT NULL followers, b.note_id IS NOT NULL companion
      FROM ${join} JOIN subjects s ON s.id=n.subject_id LEFT JOIN episodes e ON e.id=n.episode_id
      LEFT JOIN follower_drafts f ON f.note_id=n.id LEFT JOIN companion_batches b ON b.note_id=n.id
      WHERE ${where} ORDER BY n.updated_at DESC,n.id LIMIT ? OFFSET ?`,
      )
      .all(...args, limit, (page - 1) * limit);
    const items = rows.map(
      ({
        sort,
        name,
        name_cn,
        type,
        title,
        feeling,
        is_public,
        draftUpdatedAt,
        followers,
        companion,
        ...note
      }) => ({
        ...note,
        companion: !!companion,
        episode: note.episodeId ? { sort, name, name_cn, type } : null,
        draft: {
          title:
            title.trim() ||
            `${note.subjectTitle} · ${note.scope === 'overall' ? '整体评价' : `第 ${sort ?? '?'} 话感想`}`,
          body: '',
          scenes: [],
          feeling,
          isPublic: !!is_public,
          visibility: is_public ? 'public' : followers ? 'followers' : 'private',
          spoiler: null,
          updatedAt: draftUpdatedAt,
        },
        published: null,
      }),
    );
    return { items, total, page, limit };
  }
  const items = db
    .prepare(
      `SELECT n.id FROM ${join} WHERE ${where} ORDER BY n.updated_at DESC,n.id LIMIT ? OFFSET ?`,
    )
    .all(...args, limit, (page - 1) * limit)
    .map((row) => getNote(db, userId, row.id));
  return { items, total, page, limit };
}
export function listTrash(db, userId, p) {
  const { page, limit } = pagination(p);
  const total = db
    .prepare('SELECT count(*) n FROM notes WHERE user_id=? AND deleted_at IS NOT NULL')
    .get(userId).n;
  const items = db
    .prepare(
      "SELECT n.id,n.subject_id AS subjectId,n.episode_id AS episodeId,n.scope,n.deleted_at AS deletedAt,n.version,COALESCE(NULLIF(s.name_cn,''),s.name) AS subjectTitle,e.sort AS episodeSort,substr(COALESCE(d.body,''),1,80) AS preview FROM notes n JOIN subjects s ON s.id=n.subject_id LEFT JOIN episodes e ON e.id=n.episode_id LEFT JOIN note_drafts d ON d.note_id=n.id WHERE n.user_id=? AND n.deleted_at IS NOT NULL ORDER BY n.deleted_at DESC,n.id LIMIT ? OFFSET ?",
    )
    .all(userId, limit, (page - 1) * limit);
  return { items, total, page, limit };
}
export function publicImpressions(db, subjectId, p, { community = false, viewerId = null } = {}) {
  subject(db, subjectId);
  const { page, limit } = pagination(p);
  const show = p.get('includeSpoilers') === 'true';
  const scope = p.get('scope'),
    episodeId = p.get('episodeId');
  if (scope !== null && !['episode', 'overall'].includes(scope))
    throw new InputError('无效感想范围');
  if (episodeId !== null && (scope === 'overall' || !/^[A-Za-z0-9_-]{1,200}$/.test(episodeId)))
    throw new InputError('无效感想章节');
  const clauses = ['n.subject_id=?', 'n.deleted_at IS NULL'];
  const args = [subjectId];
  if (community) {
    clauses.push("n.user_id<>'local-user'", impressionAudience);
    args.push(viewerId, viewerId);
  } else clauses.push('r.is_public=1');
  if (p.get('following') === 'true') {
    clauses.push(
      'EXISTS (SELECT 1 FROM user_follows WHERE follower_id=? AND followed_id=n.user_id)',
    );
    args.push(viewerId);
  }
  for (const [field, value] of [
    ['n.id', p.get('noteId')],
    ['n.scope', scope],
    ['n.episode_id', episodeId],
  ]) {
    if (value === null) continue;
    clauses.push(`${field}=?`);
    args.push(value);
  }
  const where = clauses.join(' AND ');
  const join =
    'notes n JOIN note_revisions r ON r.id=n.published_revision_id JOIN users u ON u.id=n.user_id';
  const total = db.prepare(`SELECT count(*) n FROM ${join} WHERE ${where}`).get(...args).n;
  const items = db
    .prepare(
      `SELECT n.id,n.scope,n.episode_id,n.user_id,r.*,${revisionScore('r')} overall_score,u.display_name FROM ${join} WHERE ${where} ORDER BY r.created_at DESC,r.rowid DESC LIMIT ? OFFSET ?`,
    )
    .all(...args, limit, (page - 1) * limit)
    .map((r) => ({
      noteId: r.note_id,
      scope: r.scope,
      episodeId: r.episode_id,
      author: r.display_name,
      ...(community
        ? {
            authorId: r.user_id,
            visibility: r.is_public ? 'public' : 'followers',
            likeCount: db
              .prepare('SELECT count(*) AS n FROM impression_likes WHERE revision_id=?')
              .get(r.id).n,
            replyCount: db
              .prepare('SELECT count(*) AS n FROM impression_replies WHERE revision_id=? AND id NOT IN (SELECT id FROM hidden_replies)')
              .get(r.id).n,
            liked: !!db
              .prepare('SELECT 1 FROM impression_likes WHERE revision_id=? AND user_id=?')
              .get(r.id, viewerId),
          }
        : {}),
      version: r.version,
      createdAt: r.created_at,
      spoiler: !!r.spoiler,
      hidden: !!r.spoiler && !show,
      ...(!r.spoiler || show
        ? {
            body: r.body,
            title: r.title || '',
            score: r.overall_score ?? null,
            feeling: r.feeling,
            scenes: JSON.parse(r.scenes),
          }
        : {}),
    }));
  return { items, total, page, limit };
}
export const impressionAudience = `(r.is_public=1 OR (
  EXISTS (SELECT 1 FROM follower_revisions f WHERE f.revision_id=r.id) AND
  (n.user_id=? OR EXISTS (SELECT 1 FROM user_follows WHERE follower_id=? AND followed_id=n.user_id))
))`;
export function progress(db, userId, subjectId) {
  subject(db, subjectId);
  return {
    subjectId,
    collection:
      db
        .prepare('SELECT status,updated_at FROM collections WHERE user_id=? AND subject_id=?')
        .get(userId, subjectId) || null,
    episodes: db
      .prepare(
        'SELECT episode_id,watched,updated_at FROM episode_progress WHERE user_id=? AND subject_id=?',
      )
      .all(userId, subjectId)
      .map((e) => ({ ...e, watched: !!e.watched })),
    history: db
      .prepare(
        'SELECT id,episode_id,watched_at FROM watch_events WHERE user_id=? AND subject_id=? ORDER BY watched_at DESC,rowid DESC LIMIT 100',
      )
      .all(userId, subjectId),
  };
}
export function setCollection(db, userId, subjectId, input) {
  object(input, ['status']);
  subject(db, subjectId);
  if (!['wish', 'doing', 'done', 'hold', 'dropped', null].includes(input.status))
    throw new InputError('无效收藏状态');
  if (input.status === null)
    db.prepare('DELETE FROM collections WHERE user_id=? AND subject_id=?').run(userId, subjectId);
  else
    db.prepare(
      'INSERT INTO collections VALUES(?,?,?,?) ON CONFLICT(user_id,subject_id) DO UPDATE SET status=excluded.status,updated_at=excluded.updated_at',
    ).run(userId, subjectId, input.status, now());
  return progress(db, userId, subjectId);
}
export function setEpisode(db, userId, subjectId, episodeId, input) {
  object(input, ['watched', 'addToWatching']);
  subject(db, subjectId);
  episode(db, subjectId, episodeId);
  if (typeof input.watched !== 'boolean') throw new InputError('watched 必须是布尔值');
  if (input.addToWatching !== undefined && typeof input.addToWatching !== 'boolean')
    throw new InputError('addToWatching 必须是布尔值');
  return transaction(db, () => {
    markEpisodes(db, userId, subjectId, episodeId, input.watched, { manual: true });
    if (input.watched && input.addToWatching)
      db.prepare(
        "INSERT INTO collections VALUES(?,?,'doing',?) ON CONFLICT(user_id,subject_id) DO NOTHING",
      ).run(userId, subjectId, now());
    return progress(db, userId, subjectId);
  });
}
function markEpisodes(
  db,
  userId,
  subjectId,
  episodeId,
  watched,
  { manual = false, onlyEpisode = false } = {},
) {
  const target = db.prepare('SELECT type,sort FROM episodes WHERE id=?').get(episodeId);
  // Numbering is independent for the main story, specials, OP/ED, etc.
  const targets =
    watched && !onlyEpisode
      ? db
          .prepare(
            'SELECT id FROM episodes WHERE subject_id=? AND type=? AND sort<=? ORDER BY sort,id',
          )
          .all(subjectId, target.type, target.sort)
      : [{ id: episodeId }];
  const t = now();
  const update = db.prepare(
    'INSERT INTO episode_progress VALUES(?,?,?,?,?) ON CONFLICT(user_id,episode_id) DO UPDATE SET watched=excluded.watched,updated_at=excluded.updated_at',
  );
  const lookup = db.prepare(
    'SELECT watched FROM episode_progress WHERE user_id=? AND episode_id=?',
  );
  for (const ep of targets) {
    const previous = lookup.get(userId, ep.id);
    if (watched && previous?.watched === 0 && !(manual && ep.id === episodeId)) continue;
    if (previous?.watched === Number(watched)) continue;
    update.run(userId, subjectId, ep.id, watched ? 1 : 0, t);
    if (watched && !previous?.watched)
      db.prepare('INSERT INTO watch_events VALUES(?,?,?,?,?)').run(
        `watch_${randomUUID()}`,
        userId,
        subjectId,
        ep.id,
        t,
      );
  }
}

export function quickRecordEpisode(db, userId, subjectId, episodeId, input) {
  object(input, ['feeling', 'body', 'idempotencyKey', 'allowWatched']);
  if (input.allowWatched !== undefined && typeof input.allowWatched !== 'boolean')
    throw new InputError('allowWatched 必须为布尔值');
  if (!feelings.includes(input.feeling)) throw new InputError('请选择单集观感');
  const idempotencyKey = `quick-record:${string(input.idempotencyKey, '幂等键', 100)}`;
  return transaction(db, () => {
    const existing = db
      .prepare('SELECT 1 FROM idempotency_keys WHERE user_id=? AND key=?')
      .get(userId, idempotencyKey);
    const watched = db
      .prepare('SELECT 1 FROM episode_progress WHERE user_id=? AND episode_id=? AND watched=1')
      .get(userId, episodeId);
    if (!existing && watched && !input.allowWatched)
      throw new ServiceError(
        409,
        '这一话已经标为已看，可打开笔记补写感想',
        'EPISODE_ALREADY_WATCHED',
      );
    const note = createNote(
      db,
      userId,
      {
        subjectId,
        episodeId,
        scope: 'episode',
        feeling: input.feeling,
        body: input.body,
        visibility: 'private',
        idempotencyKey,
      },
      { updateProgress: false },
    );
    const progressChanged = !existing && !watched;
    if (progressChanged)
      markEpisodes(db, userId, subjectId, episodeId, true, { manual: true, onlyEpisode: true });
    return {
      note,
      progress: progress(db, userId, subjectId),
      replayed: !!existing,
      progressChanged,
    };
  });
}
export function ratingHistory(db, userId, subjectId) {
  subject(db, subjectId);
  const items = db
    .prepare(
      'SELECT id,score,rated_at FROM overall_ratings WHERE user_id=? AND subject_id=? ORDER BY rated_at DESC,rowid DESC',
    )
    .all(userId, subjectId);
  return { subjectId, current: items[0] || null, items };
}
function insertRating(db, userId, subjectId, score, revisionId = null) {
  const previous = db
    .prepare('SELECT MAX(rated_at) t FROM overall_ratings WHERE user_id=? AND subject_id=?')
    .get(userId, subjectId).t;
  let t = now();
  if (previous && t <= previous) t = new Date(Date.parse(previous) + 1).toISOString();
  db.prepare(
    'INSERT INTO overall_ratings(id,user_id,subject_id,score,rated_at,revision_id) VALUES(?,?,?,?,?,?)',
  ).run(`rating_${randomUUID()}`, userId, subjectId, score, t, revisionId);
}
export function addRating(db, userId, subjectId, input, onRated) {
  object(input, ['score']);
  subject(db, subjectId);
  if (!Number.isInteger(input.score) || input.score < 1 || input.score > 10)
    throw new InputError('整体评分须为1至10整数');
  return transaction(db, () => {
    insertRating(db, userId, subjectId, input.score);
    const saved = ratingHistory(db, userId, subjectId);
    onRated?.(saved.current.id);
    return saved;
  });
}
export function listCollections(db, userId, p) {
  const { page, limit } = pagination(p),
    status = p.get('status');
  if (status && !['wish', 'doing', 'done', 'hold', 'dropped'].includes(status))
    throw new InputError('无效收藏状态');
  const where = 'c.user_id=?' + (status ? ' AND c.status=?' : '');
  const args = status ? [userId, status] : [userId];
  const counts = { wish: 0, doing: 0, done: 0, hold: 0, dropped: 0 };
  for (const row of db
    .prepare('SELECT status, count(*) AS n FROM collections WHERE user_id=? GROUP BY status')
    .all(userId))
    counts[row.status] = row.n;
  const total = status
    ? counts[status]
    : Object.values(counts).reduce((sum, count) => sum + count, 0);
  const infobox = db.prepare(
    `SELECT r.payload AS source, a.fields AS archive
       FROM subjects s LEFT JOIN source_records r ON r.subject_id=s.id
       LEFT JOIN archive_infoboxes a ON a.subject_id=s.id WHERE s.id=?`,
  );
  const next = db.prepare(
    `SELECT e.id, e.sort, e.name, e.name_cn FROM episodes e
      WHERE e.subject_id=? AND e.type=0 AND e.sort>0
        AND NOT EXISTS (SELECT 1 FROM episode_progress p
                         WHERE p.user_id=? AND p.episode_id=e.id AND p.watched=1)
      ORDER BY e.sort, e.bangumi_id LIMIT 1`,
  );
  const episodeCounts = db.prepare(
    `SELECT count(*) AS total, count(p.episode_id) AS watched
       FROM episodes e LEFT JOIN episode_progress p
         ON p.episode_id=e.id AND p.user_id=? AND p.watched=1
      WHERE e.subject_id=? AND e.type=0 AND e.sort>0`,
  );
  const items = db
    .prepare(
      `SELECT s.*,c.status,c.updated_at collectionUpdatedAt FROM collections c JOIN subjects s ON s.id=c.subject_id WHERE ${where} ORDER BY c.updated_at DESC,c.subject_id LIMIT ? OFFSET ?`,
    )
    .all(...args, limit, (page - 1) * limit)
    .map((s) => {
      const fields = infobox.get(s.id);
      const episodeCount = episodeCounts.get(userId, s.id);
      const declared = declaredEpisodeCount(
        JSON.parse(fields.source)?.infobox,
        JSON.parse(fields.archive),
      );
      return {
        ...serialize(db, s),
        watched: episodeCount.watched,
        myScore: ratingHistory(db, userId, s.id).current?.score ?? null,
        totalEpisodes: declared ?? (episodeCount.total || null),
        nextEpisode: s.status === 'doing' ? (next.get(s.id, userId) ?? null) : null,
      };
    });
  return { items, total, page, limit, counts };
}

export function annualStats(db, userId, p, { publicOnly = false } = {}) {
  // 年份按北京时间划分，北京时间元旦 0 点是 UTC 前一天 16 点。
  const value = p.get('year') ?? String(new Date(Date.now() + 8 * 3600_000).getUTCFullYear());
  if (!/^\d{4}$/.test(value) || Number(value) < 1900 || Number(value) > 2200)
    throw new InputError('无效统计年份');
  const year = Number(value);
  const source = publicOnly
    ? `JOIN note_revisions d ON d.id=n.published_revision_id AND d.is_public=1
       JOIN subjects s ON s.id=n.subject_id AND s.nsfw=0`
    : 'JOIN note_drafts d ON d.note_id=n.id';
  // 归年看笔记的创建时间，之后修改或重新发布都不会换年份；同年有多篇时取最近一篇的观感。
  const latest = publicOnly ? 'd.created_at' : 'n.updated_at';
  const perEpisode = db
    .prepare(
      `WITH entries AS (
      SELECT n.episode_id AS episodeId,n.subject_id AS subjectId,d.feeling,
             row_number() OVER (PARTITION BY n.episode_id ORDER BY ${latest} DESC,n.id DESC) AS position
        FROM notes n ${source}
       WHERE n.user_id=? AND n.deleted_at IS NULL AND n.scope='episode'
         AND d.feeling IS NOT NULL AND n.created_at>=? AND n.created_at<?
    ) SELECT episodeId, subjectId, feeling FROM entries WHERE position=1`,
    )
    .all(userId, `${year - 1}-12-31T16:00:00.000Z`, `${year}-12-31T16:00:00.000Z`);
  const distribution = Object.fromEntries(feelings.map((feeling) => [feeling, 0]));
  const masterpieces = new Map();
  for (const entry of perEpisode) {
    distribution[entry.feeling]++;
    if (entry.feeling === 'masterpiece')
      masterpieces.set(entry.subjectId, (masterpieces.get(entry.subjectId) || 0) + 1);
  }
  const title = db.prepare(
    "SELECT coalesce(nullif(name_cn, ''),name) AS title FROM subjects WHERE id=?",
  );
  const masterpieceRanking = [...masterpieces]
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
    .slice(0, 20)
    .map(([subjectId, count]) => ({ subjectId, title: title.get(subjectId).title, count }));
  return { year, total: perEpisode.length, distribution, masterpieceRanking };
}
export function notebookSummary(db, userId, subjectId) {
  subject(db, subjectId);
  const episodes = db
    .prepare(
      `SELECT n.episode_id episodeId,count(*) noteCount,max(COALESCE(r.spoiler,0)) spoiler FROM notes n JOIN note_drafts d ON d.note_id=n.id LEFT JOIN note_revisions r ON r.id=n.published_revision_id WHERE n.user_id=? AND n.subject_id=? AND n.scope='episode' AND n.deleted_at IS NULL AND ${meaningfulDraft} GROUP BY n.episode_id`,
    )
    .all(userId, subjectId)
    .map((e) => ({
      ...e,
      spoiler: !!e.spoiler,
      feeling:
        db
          .prepare(
            'SELECT d.feeling FROM notes n JOIN note_drafts d ON d.note_id=n.id WHERE n.user_id=? AND n.episode_id=? AND n.deleted_at IS NULL AND d.feeling IS NOT NULL ORDER BY n.updated_at DESC,n.id LIMIT 1',
          )
          .get(userId, e.episodeId)?.feeling ?? null,
    }));
  return { episodes };
}
