import { createHash, createHmac, randomBytes } from 'node:crypto';
import { checkCompanionQuota } from './companion.mjs';
import { dailyPending, exportPersonal, restorePersonal } from './backup.mjs';
import { ServiceError, addRating } from './personal.mjs';
import { InputError } from './catalog.mjs';

const secret = randomBytes(32);
const invalid = () => {
  throw new ServiceError(409, '记录已变化，请重新预检。');
};
const labels = { doing: '在看', wish: '想看', done: '看过', hold: '搁置', dropped: '抛弃' };
const latest =
  'SELECT * FROM overall_ratings WHERE user_id=? AND subject_id=? ORDER BY rated_at DESC,rowid DESC LIMIT 1';

// Older callers may still supply a fifth argument with connection metadata.
// It must never change transaction ownership or trigger a delivery.
export function restoreUpload(db, userId, hosted, payload) {
  return mergeUpload(db, userId, hosted, payload);
}

export function mergeV3Records(db, userId, payload, bindV3) {
  if (!db.isTransaction || typeof bindV3 !== 'function')
    throw new Error('Missing v3 restore context');
  return mergeUpload(db, userId, true, payload, bindV3);
}

function mergeUpload(db, userId, hosted, payload, bindV3) {
  const { backup, dryRun, token, choices, upload } = payload;
  if (typeof dryRun !== 'boolean' || !backup?.data)
    throw new InputError('请先选择本站个人备份并预检。');
  let pending, digest;
  function begin(shelves) {
    pending = shelves;
    if (Array.isArray(data.revisions))
      for (const r of data.revisions) {
        if (
          typeof r?.id === 'string' &&
          typeof r?.note_id === 'string' &&
          !hasRevision.get(r.id, userId, r.note_id)
        )
          extraHistory.add(r.note_id);
      }

    // A pending task with no shelf adds a choice to the plan. Bind these extra
    // positions so a finished task cannot shift later choices onto other rows.
    const incomingShelves = new Set(data.collections.map((c) => c?.subject_id));
    const external = new Set(
      data.subjects.filter((s) => incomingShelves.has(s?.id)).map((s) => s?.bangumi_id),
    );
    const subject = db.prepare('SELECT bangumi_id FROM subjects WHERE id=?');
    const current = exportPersonal(db, userId).data;
    const collected = new Set(current.collections.map((c) => c.subject_id));
    const missing = [...pending.keys()]
      .filter((sid) => !collected.has(sid) && external.has(subject.get(sid)?.bangumi_id))
      .sort();
    const snapshot = JSON.stringify(
      [userId, upload, backup, 'local-only-v2', current],
      (key, value) =>
        key === 'images' && typeof value === 'string'
          ? createHash('sha256').update(value).digest('hex')
          : value,
    );
    const proof = createHmac('sha256', secret).update(snapshot).digest('hex');
    digest = missing.length
      ? createHmac('sha256', secret)
          .update(JSON.stringify([proof, missing]))
          .digest('hex')
      : proof;
    if (bindV3) digest = bindV3(digest);
    if (!dryRun) {
      if (missing.length && token === proof) throw dailyPending();
      if (token !== digest || typeof choices !== 'string' || /[^01]/.test(choices)) invalid();
    }
  }
  const conflicts = [],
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
  const incoming = new Map();
  for (const r of data.ratings ?? [])
    if (r && (incoming.get(r.subject_id)?.rated_at ?? '') <= r.rated_at)
      incoming.set(r.subject_id, r);
  const sidByExternal = new Map(
    (Array.isArray(data.subjects) ? data.subjects : []).map((s) => [s?.bangumi_id, s?.id]),
  );
  let replaced = 0;
  function ask(kind, row, current, next, locked = false, paused = false) {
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
        ...(locked ? { dailyPending: true } : {}),
        ...(paused ? { dailyPaused: true } : {}),
      }) - 1;
    if (dryRun) return false;
    if (choices[index] === undefined) invalid();
    if (choices[index] === '1') {
      if (locked) throw dailyPending();
      replaced++;
      return true;
    }
    return false;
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
      const locked = shelf && pending.has(sid);
      if (
        (old || locked) &&
        old?.[field] !== row[field] &&
        !ask(
          shelf ? '收藏' : '进度',
          row,
          old ? label(old[field]) : '未收藏',
          label(row[field]),
          locked,
          locked && pending.get(sid),
        )
      )
        return true;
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
      if (old.watched_at === row.watched_at) return true;
      // The catch-up button relies on this event matching current progress.
      // Keep that evidence until the pending episode is resolved.
      const task =
        pending.has(sid) &&
        db
          .prepare(
            `
        SELECT q.retry_at FROM bangumi_watched_retries q
        JOIN episode_progress p ON p.user_id=q.user_id AND p.episode_id=q.episode_id
        WHERE q.user_id=? AND q.episode_id=? AND p.subject_id=? AND p.watched=1 AND p.updated_at=?
      `,
          )
          .get(userId, row.episode_id, sid, old.watched_at);
      if (ask('观看时间', row, old.watched_at, row.watched_at, !!task, task?.retry_at === null))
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
      const rating = db.prepare(latest).get(userId, sid);
      if (rating?.score !== score) addRating(db, userId, sid, { score });
    }
    return dryRun
      ? { token: digest, conflicts, sync: [], syncCount: 0, localOnly: true, message: '预检完成' }
      : {
          ...(bindV3 ? { replaced, kept: conflicts.length - replaced } : {}),
          pending: 0,
          localOnly: true,
          message:
            '恢复完成，覆盖 ' +
            replaced +
            ' 项，保留 ' +
            (conflicts.length - replaced) +
            ' 项。仅写入团子手记，未向 Bangumi 同步。',
        };
  }
  return restorePersonal(db, backup, {
    userId,
    dryRun,
    plan: { outer: !!bindV3, hosted, begin, handle, finish, kept },
  });
}
