import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { checkCompanionQuota } from './companion.mjs';
import { exportPersonal, restorePersonal } from './backup.mjs';
import { ServiceError, addRating } from './personal.mjs';
import { InputError } from './catalog.mjs';

const secret = randomBytes(32);
const invalid = () => {
  throw new ServiceError(409, '记录或同步设置已变化，请重新预检。');
};
const labels = { doing: '在看', wish: '想看', done: '看过', hold: '搁置', dropped: '抛弃' };
const latest =
  'SELECT * FROM overall_ratings WHERE user_id=? AND subject_id=? ORDER BY rated_at DESC,rowid DESC LIMIT 1';

export function restoreUpload(db, userId, hosted, payload, connection) {
  const { backup, dryRun, token, choices, upload } = payload;
  if (typeof dryRun !== 'boolean' || !backup?.data)
    throw new InputError('请先选择本站个人备份并预检。');
  // Bind every image to the preview without serializing two full image collections at once.
  const snapshot = JSON.stringify(
    [userId, upload, backup, connection, exportPersonal(db, userId).data],
    (key, value) =>
      key === 'images' && typeof value === 'string'
        ? createHash('sha256').update(value).digest('hex')
        : value,
  );
  const digest = createHmac('sha256', secret).update(snapshot).digest('hex');
  if (!dryRun && (token !== digest || typeof choices !== 'string' || /[^01]/.test(choices)))
    invalid();
  const conflicts = [],
    jobs = new Map(),
    kept = new Set(),
    replacing = new Set(),
    ratingGroups = new Map(),
    drafts = new Map(),
    images = new Map();
  const data = backup.data;
  for (const key of ['ratings', 'drafts', 'companionBatches'])
    if (data[key] !== undefined && !Array.isArray(data[key]))
      throw new InputError('无效的备份数据');
  for (const d of data.drafts ?? []) drafts.set(d?.note_id, d);
  for (const d of data.companionBatches ?? []) images.set(d?.note_id, d?.images);
  const extraHistory = new Set();
  const hasRevision = db.prepare(
    'SELECT 1 FROM note_revisions r JOIN notes n ON n.id=r.note_id WHERE r.id=? AND n.user_id=? AND r.note_id=?',
  );
  if (Array.isArray(data.revisions))
    for (const r of data.revisions) {
      if (
        typeof r?.id === 'string' &&
        typeof r?.note_id === 'string' &&
        !hasRevision.get(r.id, userId, r.note_id)
      )
        extraHistory.add(r.note_id);
    }
  const incoming = new Map();
  for (const r of data.ratings ?? [])
    if (r && (incoming.get(r.subject_id)?.rated_at ?? '') <= r.rated_at)
      incoming.set(r.subject_id, r);
  const sidByExternal = new Map(
    (Array.isArray(data.subjects) ? data.subjects : []).map((s) => [s?.bangumi_id, s?.id]),
  );
  let replaced = 0;
  function ask(kind, row, current, next) {
    const name = db
      .prepare("SELECT coalesce(nullif(name_cn,''),name) name FROM subjects WHERE id=?")
      .get(row.subject_id)?.name;
    const ep = row.episode_id
      ? db.prepare('SELECT sort FROM episodes WHERE id=?').get(row.episode_id)?.sort
      : null;
    const index =
      conflicts.push({
        kind,
        name: name + (ep != null ? ' · 第 ' + ep + ' 集' : ''),
        current,
        next,
      }) - 1;
    if (dryRun) return false;
    if (choices[index] === undefined) invalid();
    if (choices[index] === '1') {
      replaced++;
      return true;
    }
    return false;
  }
  function job(sid) {
    if (!jobs.has(sid)) jobs.set(sid, {});
    return jobs.get(sid);
  }
  function handle(table, row, old) {
    if (old?.user_id && old.user_id !== userId)
      throw new InputError('记录标识不属于当前账号，无法合并。');
    const sid = row.subject_id;
    if (table === 'notes' && old) {
      if (old.subject_id !== sid || old.episode_id !== row.episode_id || old.scope !== row.scope)
        throw new InputError('同一笔记的作品或集数不一致');
      const draft = db.prepare('SELECT * FROM note_drafts WHERE note_id=?').get(row.id),
        next = drafts.get(row.id);
      const changed =
        ['title', 'body', 'feeling', 'scenes'].some(
          (k) => draft?.[k] !== (k === 'title' ? (next?.title ?? '') : next?.[k]),
        ) ||
        old.deleted_at !== row.deleted_at ||
        extraHistory.has(row.id) ||
        db.prepare('SELECT images FROM companion_batches WHERE note_id=?').get(row.id)?.images !==
          images.get(row.id);
      const describe = (n, d) =>
        [
          n.deleted_at ? '回收站' : '',
          d?.title || d?.body?.slice?.(0, 40) || '无标题',
          n.updated_at.slice(0, 10),
        ]
          .filter(Boolean)
          .join(' · ');
      if (
        !changed ||
        !ask(
          extraHistory.has(row.id) ? '笔记及历史版本' : '笔记',
          row,
          describe(old, draft),
          describe(row, next),
        )
      ) {
        kept.add(row.id);
        return true;
      }
      replacing.add(row.id);
      db.prepare(
        'UPDATE notes SET deleted_at=?,updated_at=?,version=max(version,?)+1,published_revision_id=NULL WHERE id=? AND user_id=?',
      ).run(row.deleted_at, row.updated_at, row.version, row.id, userId);
      db.prepare('DELETE FROM follower_drafts WHERE note_id=?').run(row.id);
      db.prepare('DELETE FROM companion_batches WHERE note_id=?').run(row.id);
      return true;
    }
    if (table === 'note_drafts' || table === 'companion_batches' || table === 'idempotency_keys') {
      const id = row.note_id ?? row.resource_id;
      if (kept.has(id)) return true;
      if (old && table === 'note_drafts' && replacing.has(id)) {
        db.prepare(
          'UPDATE note_drafts SET title=?,body=?,feeling=?,scenes=?,is_public=0,updated_at=? WHERE note_id=?',
        ).run(row.title, row.body, row.feeling, row.scenes, row.updated_at, id);
        return true;
      }
    }
    if (table === 'note_revisions') {
      if (old && old.note_id !== row.note_id) throw new InputError('历史版本关联不一致');
      if (
        old &&
        ['title', 'body', 'scenes', 'feeling', 'score_snapshot', 'state'].some(
          (k) => old[k] !== row[k],
        ) &&
        !kept.has(row.note_id)
      )
        throw new InputError('同一历史版本内容不一致，请检查备份来源');
      if (old || kept.has(row.note_id)) return true;
      row.is_public = 0;
      if (
        replacing.has(row.note_id) &&
        db
          .prepare('SELECT 1 FROM note_revisions WHERE note_id=? AND version=?')
          .get(row.note_id, row.version)
      ) {
        row.version = db
          .prepare('UPDATE notes SET version=version+1 WHERE id=? RETURNING version')
          .get(row.note_id).version;
      }
    }
    if (table === 'collections' || table === 'episode_progress') {
      const shelf = table === 'collections',
        field = shelf ? 'status' : 'watched',
        label = (v) => (shelf ? labels[v] : v ? '已看' : '未看');
      if (
        old &&
        old[field] !== row[field] &&
        !ask(shelf ? '收藏' : '进度', row, label(old[field]), label(row[field]))
      )
        return true;
      if (shelf && connection?.syncCollection) job(sid).collection = row.status;
      if (!shelf && connection?.syncWatched && row.watched)
        (job(sid).episodes ??= []).push(row.episode_id);
      if (old) {
        if (old[field] !== row[field]) {
          if (shelf)
            db.prepare(
              'UPDATE collections SET status=?,updated_at=? WHERE user_id=? AND subject_id=?',
            ).run(row.status, row.updated_at, userId, sid);
          else
            db.prepare(
              'UPDATE episode_progress SET watched=?,updated_at=? WHERE user_id=? AND episode_id=?',
            ).run(row.watched, row.updated_at, userId, row.episode_id);
        }
        return true;
      }
    }
    if (table === 'watch_events' && old) {
      if (old.subject_id !== sid || old.episode_id !== row.episode_id)
        throw new InputError('观看历史关联不一致');
      if (old.watched_at !== row.watched_at && ask('观看时间', row, old.watched_at, row.watched_at))
        db.prepare('UPDATE watch_events SET watched_at=? WHERE user_id=? AND id=?').run(
          row.watched_at,
          userId,
          row.id,
        );
      return true;
    }
    if (table === 'overall_ratings') {
      if (old && old.subject_id !== sid) throw new InputError('评分关联不一致');
      if (!ratingGroups.has(sid)) {
        const external = db
          .prepare('SELECT bangumi_id FROM subjects WHERE id=?')
          .get(sid).bangumi_id;
        const next = incoming.get(sidByExternal.get(external)),
          current = db.prepare(latest).get(userId, sid);
        const keep =
          current &&
          current.score !== next.score &&
          !ask('当前评分', row, current.score + ' 分', next.score + ' 分');
        ratingGroups.set(sid, keep ? null : next.score);
      }
      if (!ratingGroups.get(sid) || old) return true;
      if (
        row.revision_id &&
        db.prepare('SELECT 1 FROM overall_ratings WHERE revision_id=?').get(row.revision_id)
      )
        row.revision_id = null;
    }
    return false;
  }
  function finish() {
    if (images.size) checkCompanionQuota(db, userId);
    if (!dryRun && choices.length !== conflicts.length) invalid();
    for (const [sid, score] of ratingGroups) {
      if (!score) continue;
      let rating = db.prepare(latest).get(userId, sid);
      if (rating?.score !== score) rating = addRating(db, userId, sid, { score }).current;
      if (connection?.syncRating) job(sid).rating = rating.id;
    }
    const batch = randomUUID();
    if (!dryRun && connection) {
      if (db.prepare('SELECT 1 FROM restore_sync WHERE user_id=? AND result IS NULL').get(userId))
        throw new ServiceError(409, '上一次备份仍在同步，请稍后再试。');
      db.prepare('DELETE FROM restore_sync WHERE user_id=?').run(userId);
      const save = db.prepare(
        'INSERT INTO restore_sync(user_id,subject_id,batch,target,payload) VALUES(?,?,?,?,?)',
      );
      for (const [sid, task] of jobs)
        save.run(userId, sid, batch, connection.bangumiId, JSON.stringify(task));
    }
    const sync = [
      connection?.syncCollection && '收藏',
      connection?.syncRating && '评分',
      connection?.syncWatched && '已看进度',
    ].filter(Boolean);
    return dryRun
      ? { token: digest, conflicts, sync, message: '预检完成' }
      : {
          pending: jobs.size,
          message:
            '恢复完成，覆盖 ' +
            replaced +
            ' 项，保留 ' +
            (conflicts.length - replaced) +
            ' 项。' +
            (jobs.size
              ? '正在核对 Bangumi。'
              : sync.length
                ? '没有需要同步的记录。'
                : '未开启 Bangumi 自动同步。'),
        };
  }
  return restorePersonal(db, backup, { userId, dryRun, plan: { hosted, handle, finish, kept } });
}
export function restoreQueue(db, bgm) {
  let busy = false,
    timer,
    closed = false;
  function start() {
    if (busy || closed) return;
    busy = true;
    const step = async () => {
      if (closed) return;
      try {
        const row = db
          .prepare('SELECT * FROM restore_sync WHERE result IS NULL ORDER BY rowid LIMIT 1')
          .get();
        if (!row) {
          busy = false;
          return;
        }
        let result = 'ok',
          delay = 650;
        try {
          await bgm.syncRestored(row.user_id, row.subject_id, row.target, JSON.parse(row.payload));
        } catch (error) {
          result =
            {
              401: '请重新授权',
              403: '无权限',
              404: '未找到收藏',
              409: '数据或绑定已变化',
              429: '请求过于频繁',
            }[error.status] ?? '读回未确认';
          if (error.status === 429 || error.retryAt)
            delay = Math.max(60000, (error.retryAt || 0) - Date.now());
        }
        if (closed) return;
        db.prepare(
          'UPDATE restore_sync SET result=? WHERE user_id=? AND subject_id=? AND batch=?',
        ).run(result, row.user_id, row.subject_id, row.batch);
        timer = setTimeout(step, delay);
        timer.unref();
      } catch {
        busy = false;
        console.warn('备份同步任务中断');
      }
    };
    timer = setTimeout(step, 0);
    timer.unref();
  }
  function status(userId) {
    const summary = db
      .prepare(
        "SELECT count(*) total,count(*) FILTER(WHERE result IS NULL) pending,count(*) FILTER(WHERE result='ok') confirmed FROM restore_sync WHERE user_id=?",
      )
      .get(userId);
    const errors = db
      .prepare(
        "SELECT coalesce(nullif(s.name_cn,''),s.name) name,r.result FROM restore_sync r JOIN subjects s ON s.id=r.subject_id WHERE r.user_id=? AND r.result<>'ok' LIMIT 20",
      )
      .all(userId);
    const batch = db
      .prepare('SELECT batch FROM restore_sync WHERE user_id=? LIMIT 1')
      .get(userId)?.batch;
    return { ...summary, errors, batch };
  }
  return {
    start,
    status,
    retry(userId, batch) {
      if (
        typeof batch !== 'string' ||
        !db
          .prepare(
            "UPDATE restore_sync SET result=NULL WHERE user_id=? AND batch=? AND result<>'ok'",
          )
          .run(userId, batch).changes
      )
        invalid();
      start();
    },
    close() {
      closed = true;
      clearTimeout(timer);
    },
  };
}
