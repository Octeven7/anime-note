import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { InputError } from './catalog.mjs';
import { transaction } from './database.mjs';
import { LOCAL_USER_ID, ServiceError, object } from './personal.mjs';

/**
 * 站内消息：版本更新公告（含首登弹窗状态）与用户反馈。
 *
 * - 公告发布后，账号在发布之前注册的才算未读；新账号不会补看注册前的公告。
 * - shown_at 记录弹窗已出现过，弹窗每个账号只出现一次；read_at 才是「我已知晓」。
 * - server/release-notes.json 随版本发布：版本号不高于 package.json 的条目会在启动时
 *   以 id `release-v<版本>` 写入一次，之后管理员在后台的编辑不会被覆盖。
 */

const now = () => new Date().toISOString();
const TITLE_MAX = 80;
const BODY_MAX = 6000;
const FEEDBACK_MAX = 2000;
const FEEDBACK_PER_DAY = 10;
const LIST_LIMIT = 20;
const KINDS = ['release', 'notice'];
const FEEDBACK_KINDS = ['bug', 'idea', 'other'];
const CLIENTS = ['web', 'companion', 'desktop'];

function text(value, label, max, { optional = false } = {}) {
  if (optional && (value === undefined || value === null || value === '')) return null;
  if (typeof value !== 'string') throw new InputError(`${label}格式错误`);
  const trimmed = value.trim();
  if (!trimmed) throw new InputError(`${label}不能为空`);
  if (trimmed.length > max) throw new InputError(`${label}最多 ${max} 字`);
  return trimmed;
}
function versionText(value) {
  if (value === undefined || value === null || value === '') return null;
  const match = typeof value === 'string' && /^v?(\d+)\.(\d+)\.(\d+)$/i.exec(value.trim());
  if (!match) throw new InputError('版本号格式应为 x.y.z');
  return `${match[1]}.${match[2]}.${match[3]}`;
}
function compareVersions(a, b) {
  const pa = a.split('.').map(Number),
    pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}
function ids(value) {
  if (!Array.isArray(value) || !value.length || value.length > 50)
    throw new InputError('ids 格式错误');
  for (const id of value)
    if (typeof id !== 'string' || !/^[A-Za-z0-9._-]{1,80}$/.test(id))
      throw new InputError('ids 格式错误');
  return [...new Set(value)];
}
function page(value) {
  const n = parseInt(value, 10);
  return Number.isInteger(n) && n > 0 ? Math.min(n, 10000) : 1;
}

const toAnnouncement = (row) => ({
  id: row.id,
  kind: row.kind,
  version: row.version,
  title: row.title,
  body: row.body,
  popup: !!row.popup,
  publishedAt: row.published_at,
});

/** 读取 release-notes.json 中已到版本的条目并写入一次。返回新写入的条数。 */
export function syncReleaseNotes(db, { notes, appVersion }) {
  if (!Array.isArray(notes) || !appVersion) return 0;
  const insert = db.prepare(
    `INSERT INTO announcements(id,kind,version,title,body,popup,published_at,created_at,updated_at)
     SELECT ?,'release',?,?,?,1,?,?,? WHERE NOT EXISTS (SELECT 1 FROM removed_releases WHERE id=?)
     ON CONFLICT(id) DO NOTHING`,
  );
  let added = 0;
  for (const note of notes) {
    const version = versionText(note.version);
    if (!version || compareVersions(version, appVersion) > 0) continue;
    const at = now();
    const result = insert.run(
      `release-v${version}`,
      version,
      text(note.title, '公告标题', TITLE_MAX),
      text(note.body, '公告正文', BODY_MAX),
      at,
      at,
      at,
      `release-v${version}`,
    );
    added += Number(result.changes);
  }
  return added;
}

export function loadReleaseNotes() {
  try {
    const appVersion = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ).version;
    const notes = JSON.parse(
      readFileSync(new URL('./release-notes.json', import.meta.url), 'utf8'),
    );
    return { appVersion: versionText(appVersion), notes };
  } catch {
    return { appVersion: null, notes: [] };
  }
}

// 账号注册前发布的公告视为已读，不进入未读和弹窗。
const visible = `FROM announcements a
  JOIN users u ON u.id=?
  LEFT JOIN announcement_reads r ON r.announcement_id=a.id AND r.user_id=u.id
  WHERE a.published_at IS NOT NULL`;
const unreadClause = `r.read_at IS NULL AND a.published_at>=u.created_at`;

export function announcements(db, userId) {
  const rows = db
    .prepare(
      `SELECT a.*,r.shown_at,r.read_at,
        CASE WHEN ${unreadClause} THEN 0 ELSE 1 END AS is_read
       ${visible} ORDER BY a.published_at DESC,a.id DESC LIMIT ${LIST_LIMIT}`,
    )
    .all(userId);
  const { n } = db.prepare(`SELECT count(*) n ${visible} AND ${unreadClause}`).get(userId);
  return {
    items: rows.map((row) => ({
      ...toAnnouncement(row),
      read: !!row.is_read,
      readAt: row.read_at,
      shownAt: row.shown_at,
    })),
    unreadCount: n,
  };
}

/** mark: 'shown' 记录弹窗出现过；'read' 记录已知晓（同时补记 shown）。 */
export function markAnnouncements(db, userId, input) {
  object(input, ['ids', 'all', 'mark']);
  if (!['shown', 'read'].includes(input.mark)) throw new InputError('mark 格式错误');
  const at = now();
  const targets =
    input.all === true
      ? db
          .prepare(`SELECT a.id ${visible} AND ${unreadClause}`)
          .all(userId)
          .map((r) => r.id)
      : ids(input.ids);
  const exists = db.prepare('SELECT 1 FROM announcements WHERE id=? AND published_at IS NOT NULL');
  const upsert =
    input.mark === 'read'
      ? db.prepare(
          `INSERT INTO announcement_reads(user_id,announcement_id,shown_at,read_at) VALUES(?,?,?,?)
           ON CONFLICT DO UPDATE SET shown_at=coalesce(shown_at,excluded.shown_at),
             read_at=coalesce(read_at,excluded.read_at)`,
        )
      : db.prepare(
          `INSERT INTO announcement_reads(user_id,announcement_id,shown_at,read_at) VALUES(?,?,?,NULL)
           ON CONFLICT DO UPDATE SET shown_at=coalesce(shown_at,excluded.shown_at)`,
        );
  let changed = 0;
  for (const id of targets) {
    if (!exists.get(id)) continue;
    const args = input.mark === 'read' ? [userId, id, at, at] : [userId, id, at];
    changed += Number(upsert.run(...args).changes);
  }
  return { ok: true, changed, unreadCount: announcements(db, userId).unreadCount };
}

// ---------- 管理员：公告 ----------

export function adminAnnouncements(db) {
  const rows = db
    .prepare(
      `SELECT a.*,
        (SELECT count(*) FROM announcement_reads r WHERE r.announcement_id=a.id AND r.read_at IS NOT NULL) reads,
        (SELECT count(*) FROM announcement_reads r WHERE r.announcement_id=a.id AND r.shown_at IS NOT NULL) shown,
        (SELECT count(*) FROM users u WHERE a.published_at IS NOT NULL AND u.created_at<=a.published_at AND u.id<>?) audience
       FROM announcements a
       ORDER BY a.published_at IS NOT NULL, coalesce(a.published_at,a.updated_at) DESC
       LIMIT 100`,
    )
    .all(LOCAL_USER_ID);
  return {
    items: rows.map((row) => ({
      ...toAnnouncement(row),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      reads: row.reads,
      shown: row.shown,
      audience: row.audience,
    })),
  };
}

function announcementInput(input) {
  object(input, ['kind', 'version', 'title', 'body', 'popup', 'publish']);
  const kind = input.kind ?? 'release';
  if (!KINDS.includes(kind)) throw new InputError('公告类型错误');
  if (input.popup !== undefined && typeof input.popup !== 'boolean')
    throw new InputError('popup 格式错误');
  if (input.publish !== undefined && typeof input.publish !== 'boolean')
    throw new InputError('publish 格式错误');
  return {
    kind,
    version: versionText(input.version),
    title: text(input.title, '公告标题', TITLE_MAX),
    body: text(input.body, '公告正文', BODY_MAX),
    popup: input.popup === false ? 0 : 1,
    publish: input.publish,
  };
}

export function createAnnouncement(db, input) {
  const value = announcementInput(input);
  const at = now();
  const id = 'ann_' + randomUUID();
  db.prepare(
    `INSERT INTO announcements(id,kind,version,title,body,popup,published_at,created_at,updated_at)
     VALUES(?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    value.kind,
    value.version,
    value.title,
    value.body,
    value.popup,
    value.publish ? at : null,
    at,
    at,
  );
  return { id };
}

/** 编辑公告。publish=true 首次发布记当前时间；publish=false 撤回为草稿，已读记录保留。 */
export function updateAnnouncement(db, id, input) {
  const row = db.prepare('SELECT * FROM announcements WHERE id=?').get(id);
  if (!row) throw new ServiceError(404, '公告不存在', 'NOT_FOUND');
  const value = announcementInput(input);
  const at = now();
  const published =
    value.publish === true
      ? (row.published_at ?? at)
      : value.publish === false
        ? null
        : row.published_at;
  db.prepare(
    `UPDATE announcements SET kind=?,version=?,title=?,body=?,popup=?,published_at=?,updated_at=? WHERE id=?`,
  ).run(value.kind, value.version, value.title, value.body, value.popup, published, at, id);
  return { ok: true };
}

export function deleteAnnouncement(db, id) {
  const result = db.prepare('DELETE FROM announcements WHERE id=?').run(id);
  if (!result.changes) throw new ServiceError(404, '公告不存在', 'NOT_FOUND');
  return { ok: true };
}

// ---------- 反馈 ----------

// Only the exact public revision the reader saw may be reported or reviewed.
// A stale report never exposes an edited draft or a later public version.
const currentPublic = `FROM notes n JOIN note_revisions r ON n.published_revision_id=r.id
 JOIN subjects s ON s.id=n.subject_id AND s.nsfw=0
 WHERE n.deleted_at IS NULL AND n.user_id<>'local-user' AND r.is_public=1 AND r.state='published'`;
function visibleReply(db, revision, id) {
  return db
    .prepare(
      `SELECT id,user_id actor,body FROM impression_replies
 WHERE id=? AND revision_id=? AND id NOT IN (SELECT id FROM hidden_replies)`,
    )
    .get(id, revision);
}
export function reportContent(db, userId, input) {
  object(input, ['kind', 'body', 'target', 'idempotencyKey']);
  const key = input.idempotencyKey;
  if (key !== undefined && (typeof key !== 'string' || !/^[a-zA-Z0-9_-]{16,64}$/.test(key)))
    throw new InputError('举报请求编号无效');
  object(input.target, ['noteId', 'version', 'replyId']);
  const { noteId, version, replyId } = input.target;
  if (
    input.kind !== 'report' ||
    typeof noteId !== 'string' ||
    !Number.isSafeInteger(version) ||
    version < 1 ||
    (replyId !== undefined && (typeof replyId !== 'string' || !replyId))
  )
    throw new InputError('举报目标无效');
  return transaction(db, () => {
    const row = db
      .prepare('SELECT r.id ' + currentPublic + ' AND n.id=? AND r.version=?')
      .get(noteId, version);
    if (!row || (replyId && !visibleReply(db, row.id, replyId)))
      throw new ServiceError(404, '内容已变更或不可见，请刷新页面', 'NOT_FOUND');
    // Keep the existing 36-character admin route. Legacy IDs contain UUID hyphens.
    let id;
    if (key !== undefined) {
      id =
        'fb_' +
        createHash('sha256')
          .update(JSON.stringify([userId, key]))
          .digest('hex')
          .slice(0, 36);
      const previous = db
        .prepare(
          `SELECT f.body,r.revision_id,r.reply_id FROM feedback f
         JOIN feedback_reports r ON r.feedback_id=f.id WHERE f.user_id=? AND f.id=?`,
        )
        .get(userId, id);
      if (previous) {
        if (
          previous.revision_id !== row.id ||
          previous.reply_id !== (replyId ?? null) ||
          previous.body !== text(input.body, '反馈内容', FEEDBACK_MAX)
        )
          throw new ServiceError(409, '这次举报的内容已变更，请先核对我的反馈', 'CONFLICT');
        return { id };
      }
    }
    const feedback = submitFeedback(
      db,
      userId,
      { kind: 'other', body: input.body, includeContext: false },
      { id },
    );
    db.prepare('INSERT INTO feedback_reports(feedback_id,revision_id,reply_id) VALUES(?,?,?)').run(
      feedback.id,
      row.id,
      replyId ?? null,
    );
    return feedback;
  });
}
function reviewTarget(db, row) {
  const note = db
    .prepare('SELECT r.id,n.user_id actor,r.title,r.body,r.scenes ' + currentPublic + ' AND r.id=?')
    .get(row.revision_id);
  if (!note) return null;
  if (!row.reply_id)
    return {
      kind: '笔记',
      ...note,
      scenes: JSON.parse(note.scenes).map(({ time, text }) => ({ time, text })),
    };
  const reply = visibleReply(db, note.id, row.reply_id);
  return reply ? { kind: '评论', ...reply } : null;
}

const toFeedback = (row) => ({
  id: row.id,
  kind: row.revision_id ? 'report' : row.kind,
  body: row.body,
  client: row.client,
  page: row.page,
  appVersion: row.app_version,
  status: row.status,
  reply: row.admin_note,
  createdAt: row.created_at,
  handledAt: row.handled_at,
});

export function submitFeedback(db, userId, input, { userAgent, id = 'fb_' + randomUUID() } = {}) {
  object(input, ['kind', 'body', 'client', 'page', 'appVersion', 'includeContext']);
  if (!FEEDBACK_KINDS.includes(input.kind)) throw new InputError('反馈类型错误');
  const client = input.client ?? 'web';
  if (!CLIENTS.includes(client)) throw new InputError('客户端类型错误');
  const body = text(input.body, '反馈内容', FEEDBACK_MAX);
  const withContext = input.includeContext !== false;
  const page = withContext
    ? text(input.page, '页面', 300, { optional: true })?.split(/[?#]/, 1)[0] || null
    : null;
  const appVersion = withContext ? text(input.appVersion, '版本', 40, { optional: true }) : null;
  const ua =
    withContext && typeof userAgent === 'string' && userAgent ? userAgent.slice(0, 400) : null;
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const { n } = db
    .prepare('SELECT count(*) n FROM feedback WHERE user_id=? AND created_at>?')
    .get(userId, since);
  if (n >= FEEDBACK_PER_DAY)
    throw new ServiceError(429, '今天的反馈有点多了，明天再来，或在已有反馈里补充', 'RATE_LIMITED');
  db.prepare(
    `INSERT INTO feedback(id,user_id,kind,body,client,page,app_version,user_agent,created_at)
     VALUES(?,?,?,?,?,?,?,?,?)`,
  ).run(id, userId, input.kind, body, client, page, appVersion, ua, now());
  return { id };
}

export function myFeedback(db, userId) {
  return {
    items: db
      .prepare(
        `SELECT f.*,p.revision_id FROM feedback f LEFT JOIN feedback_reports p ON p.feedback_id=f.id WHERE f.user_id=? ORDER BY f.created_at DESC,f.id DESC LIMIT ${LIST_LIMIT}`,
      )
      .all(userId)
      .map(toFeedback),
  };
}

export function adminFeedback(db, params, communityEnabled = false) {
  const status = params.get('status');
  const where = status === 'open' || status === 'done' ? 'WHERE f.status=?' : '';
  const args = where ? [status] : [];
  const limit = LIST_LIMIT;
  const current = page(params.get('page'));
  const total = db.prepare(`SELECT count(*) n FROM feedback f ${where}`).get(...args).n;
  const open = db.prepare(`SELECT count(*) n FROM feedback WHERE status='open'`).get().n;
  const rows = db
    .prepare(
      `SELECT f.*,u.display_name,c.username,p.revision_id,p.reply_id,p.review_version FROM feedback f
       LEFT JOIN feedback_reports p ON p.feedback_id=f.id
       JOIN users u ON u.id=f.user_id
       LEFT JOIN account_credentials c ON c.user_id=f.user_id
       ${where} ORDER BY f.created_at DESC,f.id DESC LIMIT ? OFFSET ?`,
    )
    .all(...args, limit, (current - 1) * limit);
  return {
    items: rows.map((row) => ({
      ...toFeedback(row),
      ...(row.revision_id
        ? {
            reviewVersion: row.review_version,
            target: communityEnabled ? reviewTarget(db, row) : null,
          }
        : {}),
      userAgent: row.user_agent,
      user: { id: row.user_id, displayName: row.display_name, username: row.username ?? null },
    })),
    total,
    open,
    page: current,
    limit,
  };
}

export function updateFeedback(db, id, input) {
  return transaction(db, () => {
    object(input, ['status', 'reply', 'expectedReviewVersion']);
    const row = db.prepare('SELECT * FROM feedback WHERE id=?').get(id);
    if (!row) throw new ServiceError(404, '反馈不存在', 'NOT_FOUND');
    const report = db
      .prepare('SELECT review_version FROM feedback_reports WHERE feedback_id=?')
      .get(id);
    if (report) {
      if (report.review_version !== input.expectedReviewVersion)
        throw new ServiceError(409, '这条举报已更新，请刷新后核对处理结果', 'CONFLICT');
      db.prepare(
        'UPDATE feedback_reports SET review_version=review_version+1 WHERE feedback_id=?',
      ).run(id);
    }
    const status = input.status ?? row.status;
    if (!['open', 'done'].includes(status)) throw new InputError('状态错误');
    const reply =
      input.reply === undefined
        ? row.admin_note
        : text(input.reply, '回复', 1000, { optional: true });
    const handled = status === 'done' ? (row.status === 'done' ? row.handled_at : now()) : null;
    db.prepare('UPDATE feedback SET status=?,admin_note=?,handled_at=? WHERE id=?').run(
      status,
      reply,
      handled,
      id,
    );
    return { ok: true };
  });
}
