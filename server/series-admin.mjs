import { randomUUID, createHash } from 'node:crypto';
import { transaction } from './database.mjs';
import { InputError } from './catalog.mjs';
import { object, ServiceError } from './personal.mjs';
import { viewingGuides } from './series-guides.mjs';
import { publicBook } from './handbooks.mjs';
const invalid = (msg) => {
  throw new InputError(msg);
};
function text(x, max, empty = false) {
  if (typeof x !== 'string' || (!empty && !x.trim()) || x.length > max || x.includes('\0'))
    invalid('请检查内容和长度');
  return x.trim();
}
function revision(db, key) {
  const guide = db.prepare('SELECT * FROM viewing_guides WHERE key=?').get(key);
  if (!guide) return null;
  const steps = db.prepare('SELECT * FROM viewing_steps WHERE guide=? ORDER BY rowid').all(key);
  return createHash('sha256')
    .update(JSON.stringify([guide, steps]))
    .digest('hex');
}
export function editable(db, guide) {
  return { ...guide, revision: revision(db, guide.key) };
}
export function directory(db) {
  return {
    items: db
      .prepare(
        `SELECT g.key,g.name,g.source,s.id,s.bangumi_id bgm,coalesce(nullif(s.name_cn,''),s.name) title
 FROM viewing_guides g JOIN viewing_steps v ON v.rowid=(SELECT min(rowid) FROM viewing_steps WHERE guide=g.key)
 JOIN subjects s ON s.bangumi_id=v.bgm AND s.nsfw=0
 ORDER BY g.source='auto',g.source='paused',g.rowid DESC`,
      )
      .all(),
  };
}
export function saveGuide(db, input) {
  object(input, ['key', 'revision', 'name', 'note', 'branches', 'paused']);
  if (input.paused !== undefined && typeof input.paused !== 'boolean') invalid('无效的展示状态');
  const key = input.key === null ? 'custom-' + randomUUID() : text(input.key, 100);
  const name = text(input.name, 90),
    note = text(input.note, 800, true);
  if (!Array.isArray(input.branches) || !input.branches.length || input.branches.length > 30)
    invalid('需要 1 到 30 条分支');
  return transaction(db, () => {
    const previous = revision(db, key);
    const active = publicBook(db, key);
    if (previous !== input.revision || (!previous && input.key !== null))
      throw new ServiceError(409, '路线已更新，请重新打开后再编辑');
    db.prepare('DELETE FROM viewing_guides WHERE key=?').run(key);
    db.prepare('INSERT INTO viewing_guides VALUES(?,?,?,?)').run(
      key,
      input.paused ? 'paused' : 'editor',
      name,
      note,
    );
    const insert = db.prepare('INSERT INTO viewing_steps VALUES(?,?,?,?,?)');
    const find = db.prepare(
      "SELECT id FROM subjects WHERE bangumi_id=? AND nsfw=0 AND length(air_date)=10 AND air_date<=date('now','+8 hours')",
    );
    const labels = new Set();
    let first;
    for (const b of input.branches) {
      object(b, ['label', 'steps']);
      const label = text(b.label, 50);
      if (labels.has(label)) invalid('分支名不能重复');
      labels.add(label);
      if (!Array.isArray(b.steps) || !b.steps.length || b.steps.length > 150)
        invalid('每条分支需要 1 到 150 部作品');
      const seen = new Set();
      for (const item of b.steps) {
        object(item, ['bgm', 'optional']);
        if (!Number.isSafeInteger(item.bgm) || typeof item.optional !== 'boolean')
          invalid('作品参数不正确');
        const row = find.get(item.bgm);
        if (!row) invalid('作品不存在、日期不明或尚未播出');
        if (seen.has(item.bgm)) invalid('同一分支内不能重复添加作品');
        first ??= row.id;
        insert.run(key, label, seen.size, item.bgm, Number(item.optional));
        seen.add(item.bgm);
      }
    }
    if (active && !publicBook(db, key)) invalid('请先暂停或修改引用这些作品的补番指南');
    return { key, id: first };
  });
}
export function searchWorks(db, q) {
  const term = text(q, 100);
  return {
    items: db
      .prepare(
        `SELECT id,bangumi_id bgm,coalesce(nullif(name_cn,''),name) title,air_date airDate
 FROM subjects WHERE nsfw=0 AND (bangumi_id=? OR instr(lower(name_cn),lower(?)) OR instr(lower(name),lower(?))
 OR id IN (SELECT subject_id FROM subject_aliases WHERE instr(lower(name),lower(?))))
 ORDER BY bangumi_id=? DESC,name_cn=? DESC,rating_count DESC,bangumi_id LIMIT 40`,
      )
      .all(term, term, term, term, term, term),
  };
}
export function feedback(db, user, input) {
  object(input, ['id', 'key', 'branch', 'body', 'version', 'planId', 'stepId']);
  const id = text(input.id, 80),
    key = text(input.key, 100),
    body = text(input.body, 1500);
  return transaction(db, () => {
    const g = viewingGuides(db, id).find((g) => g.key === key);
    if (!g) invalid('路线已变化，请刷新后重试');
    let branch;
    const { version, planId, stepId } = input;
    if (version !== undefined || planId !== undefined || stepId !== undefined) {
      const book = publicBook(db, key);
      const plan = book?.plans.find((p) => p.id === planId);
      if (
        !plan ||
        book.version !== version ||
        (stepId !== undefined && !plan.order.includes(stepId))
      )
        invalid('指南已变化，请刷新后重试');
      branch = plan.name;
    } else {
      branch = text(input.branch, 50);
      if (!g.branches.some((b) => b.label === branch)) invalid('路线已变化，请刷新后重试');
    }
    const recent = db
      .prepare('SELECT body,guide,branch FROM series_feedback WHERE user_id=? AND created_at>=?')
      .all(user, new Date(Date.now() - 3600000).toISOString());
    if (recent.length >= 15) throw new ServiceError(429, '提交过于频繁，请稍后再试');
    if (recent.some((r) => r.guide === key && r.branch === branch && r.body === body))
      invalid('相同反馈已收到');
    db.prepare(
      'INSERT INTO series_feedback(user_id,subject_id,guide,name,branch,body,created_at,guide_version,plan_id,step_id) VALUES(?,?,?,?,?,?,?,?,?,?)',
    ).run(
      user,
      id,
      key,
      g.name,
      branch,
      body,
      new Date().toISOString(),
      version ?? null,
      planId ?? null,
      stepId ?? null,
    );
    return { ok: true };
  });
}
export function inbox(db, params) {
  const status = params.get('status') || 'open',
    page = Number(params.get('page') || 1);
  if (
    !['open', 'done'].includes(status) ||
    !Number.isSafeInteger(page) ||
    page < 1 ||
    page > 1000000
  )
    invalid('无效的筛选条件');
  const count = (s) => db.prepare('SELECT count(*) n FROM series_feedback WHERE status=?').get(s).n;
  return {
    open: count('open'),
    total: count(status),
    items: db
      .prepare(
        `SELECT f.id,f.guide,f.name,f.branch,f.body,f.created_at createdAt,f.guide_version version,f.plan_id planId,f.step_id stepId,
 u.display_name author,s.id subjectId,s.bangumi_id bgm,coalesce(nullif(s.name_cn,''),s.name) title
 FROM series_feedback f JOIN users u ON u.id=f.user_id JOIN subjects s ON s.id=f.subject_id
 WHERE status=? ORDER BY f.id DESC LIMIT 20 OFFSET ?`,
      )
      .all(status, (page - 1) * 20),
  };
}
export function resolveFeedback(db, input) {
  object(input, ['id', 'status']);
  if (!Number.isSafeInteger(input.id) || !['open', 'done'].includes(input.status))
    invalid('无效的反馈');
  if (
    !db.prepare('UPDATE series_feedback SET status=? WHERE id=?').run(input.status, input.id)
      .changes
  )
    invalid('反馈不存在');
  return { ok: true };
}
