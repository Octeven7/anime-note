import { transaction } from './database.mjs';
import { object, ServiceError } from './personal.mjs';
import { InputError } from './catalog.mjs';

function check(ok, msg) {
  if (!ok) throw new InputError(msg);
}
function str(v, max = 300, optional = false) {
  check(
    typeof v === 'string' && v.length <= max && (optional || v.trim()) && !v.includes('\0'),
    '请检查文字是否为空或过长',
  );
}
function list(v, max = 100) {
  check(Array.isArray(v) && v.length > 0 && v.length <= max, '列表为空或超出限制');
}
function uniqueId(row, seen) {
  check(
    typeof row.id === 'string' && /^[a-z0-9-]{1,64}$/.test(row.id) && !seen.has(row.id),
    '编号重复或无效',
  );
  seen.add(row.id);
}
// Re-check catalog visibility on every public read, including old versions.
function validate(db, key, d, active) {
  object(d, ['intro', 'pick', 'defaultPlan', 'relations', 'steps', 'plans', 'internal', 'pending']);
  str(d.intro);
  str(d.pick);
  str(d.internal, 6000, true);
  str(d.pending, 1000, true);
  if (active) check(!d.pending.trim(), '仍有待核事项，请核实后清空再启用');
  list(d.relations, 40);
  list(d.steps);
  list(d.plans, 12);
  for (const r of d.relations) {
    object(r, ['from', 'kind', 'to', 'why']);
    for (const v of [r.from, r.kind, r.to, r.why]) str(v);
  }
  const seen = new Set(),
    plans = new Set(),
    index = new Map();
  const work = db.prepare(`SELECT s.id,coalesce(nullif(s.name_cn,''),s.name) title FROM subjects s
 JOIN viewing_steps v ON v.bgm=s.bangumi_id WHERE v.guide=? AND v.bgm=? AND s.nsfw=0 AND length(s.air_date)=10 AND s.air_date<=date('now','+8 hours') LIMIT 1`);
  const eps = db.prepare(
    'SELECT bangumi_id episode,sort,type FROM episodes WHERE subject_id=? AND type=? AND sort BETWEEN ? AND ? ORDER BY sort',
  );
  for (const x of d.steps) {
    object(x, [
      'id',
      'bgm',
      'title',
      'line',
      'range',
      'need',
      'why',
      'loss',
      'returnTo',
      'requires',
    ]);
    uniqueId(x, seen);
    for (const v of [x.title, x.line, x.why, x.loss]) str(v);
    str(x.returnTo, 300, true);
    str(x.requires, 64, true);
    str(x.range, 32, true);
    check(['必看', '建议', '可选', '替代'].includes(x.need), '请选择观看建议');
    check(Number.isSafeInteger(x.bgm), '作品编号无效');
    const w = work.get(key, x.bgm);
    check(w, '请先确认基础路线包含已播作品 ' + x.bgm);
    let episodes = [];
    if (x.range) {
      const m = /^(SP:)?(\d{1,5})(?:-(\d{1,5}))?$/.exec(x.range);
      check(m, '集段格式示例 1-24 或 SP:23');
      const a = Number(m[2]),
        b = Number(m[3] ?? m[2]);
      episodes = eps.all(w.id, m[1] ? 1 : 0, a, b).filter((e) => Number.isInteger(e.sort));
      check(
        b >= a &&
          episodes.length === b - a + 1 &&
          episodes.every((e, i) => e.sort === a + i && e.episode),
        '请核对集段 ' + x.title,
      );
    }
    index.set(x.id, {
      ...x,
      subjectId: w.id,
      subjectTitle: w.title,
      episodes: episodes.map((e) => e.episode),
    });
  }
  const used = new Set();
  for (const p of d.plans) {
    object(p, ['id', 'name', 'forWhom', 'why', 'cost', 'order']);
    uniqueId(p, plans);
    str(p.name, 50);
    str(p.forWhom);
    str(p.why);
    str(p.cost);
    list(p.order);
    const prior = new Set(),
      occupied = new Map();
    for (const id of p.order) {
      const x = index.get(id);
      check(x && !prior.has(id), '方案内有无效或重复步骤');
      check(
        !x.requires || prior.has(x.requires),
        p.name + ' 中「' + x.title + '」缺少前置步骤或顺序有误',
      );
      const ranges = occupied.get(x.bgm) ?? [];
      check(
        !ranges.some(
          (r) => !r.length || !x.episodes.length || r.some((v) => x.episodes.includes(v)),
        ),
        p.name + ' 存在重复集段',
      );
      ranges.push(x.episodes);
      occupied.set(x.bgm, ranges);
      prior.add(id);
      used.add(id);
    }
  }
  check(plans.has(d.defaultPlan), '请选择默认方案');
  if (active) check(used.size === seen.size, '还有未编入方案的步骤');
  return {
    intro: d.intro,
    pick: d.pick,
    defaultPlan: d.defaultPlan,
    relations: d.relations,
    plans: d.plans,
    steps: [...index.values()],
  };
}
export function publicBook(db, key) {
  const row = db
    .prepare(
      "SELECT * FROM handbook_versions WHERE guide=? AND action<>'draft' ORDER BY version DESC LIMIT 1",
    )
    .get(key);
  if (row?.action !== 'active') return null;
  try {
    return { version: row.version, ...validate(db, key, JSON.parse(row.document), true) };
  } catch (e) {
    if (e instanceof InputError || e instanceof SyntaxError) return null;
    throw e;
  }
}
export function readBook(db, key, at) {
  const history = db
    .prepare(
      'SELECT version,action,created FROM handbook_versions WHERE guide=? ORDER BY version DESC',
    )
    .all(key);
  const version = at ?? history[0]?.version;
  const row = db
    .prepare('SELECT document FROM handbook_versions WHERE guide=? AND version=?')
    .get(key, version ?? 0);
  if (!row) throw new ServiceError(404, '未找到指南');
  const live = history.find((h) => h.action !== 'draft');
  const reference = live?.action === 'active' ? live : history.find((h) => h.action === 'active');
  const baseline = reference
    ? JSON.parse(
        db
          .prepare('SELECT document FROM handbook_versions WHERE guide=? AND version=?')
          .get(key, reference.version).document,
      )
    : null;
  const works = db
    .prepare(
      "SELECT DISTINCT v.bgm,coalesce(nullif(s.name_cn,''),s.name) title FROM viewing_steps v JOIN subjects s ON s.bangumi_id=v.bgm WHERE v.guide=? AND s.nsfw=0",
    )
    .all(key);
  return {
    version,
    revision: history[0].version,
    history,
    works,
    baseline,
    reference: reference?.version,
    document: JSON.parse(row.document),
  };
}
export function books(db) {
  return {
    items: db
      .prepare(
        `SELECT g.key,g.name,g.source,
 (SELECT id FROM subjects WHERE bangumi_id=(SELECT bgm FROM viewing_steps WHERE guide=g.key ORDER BY rowid LIMIT 1)) subjectId
 FROM viewing_guides g WHERE EXISTS(SELECT 1 FROM handbook_versions WHERE guide=g.key) ORDER BY g.key`,
      )
      .all(),
  };
}
export function saveBook(db, key, input) {
  object(input, ['revision', 'action', 'document']);
  const { revision, action, document } = input;
  check(['active', 'paused', 'draft'].includes(action), '无效操作');
  return transaction(db, () => {
    const latest =
      db.prepare('SELECT max(version) v FROM handbook_versions WHERE guide=?').get(key).v ?? 0;
    if (latest !== revision) throw new ServiceError(409, '指南已被更新，请重新读取后再保存');
    if (action === 'paused') check(latest > 0, '尚无指南');
    const doc = action === 'paused' ? readBook(db, key).document : document;
    if (action !== 'paused') validate(db, key, doc, action === 'active');
    db.prepare('INSERT INTO handbook_versions VALUES(?,?,?,?,?)').run(
      key,
      latest + 1,
      action,
      JSON.stringify(doc),
      new Date().toISOString(),
    );
    return readBook(db, key);
  });
}
