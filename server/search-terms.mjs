import { transaction } from './database.mjs';
import { InputError, previewKeyword } from './catalog.mjs';
import { isOwnTitle, normalizeTitle, syncCuratedKeys } from './catalog-title-search.mjs';
import { object, ServiceError } from './personal.mjs';

const MAX_WORKS = 20;
const MAX_POSITION = 500;
const TITLE = "coalesce(nullif(s.name_cn,''),s.name)";
const invalid = (message) => {
  throw new InputError(message);
};

function text(value, max, label) {
  if (typeof value !== 'string' || value.length > max || value.includes('\0'))
    invalid(`${label}最多 ${max} 字`);
  return value.trim();
}
function termKey(term) {
  const key = normalizeTitle(term);
  if (!key) invalid('搜索词需要包含文字或数字');
  return key;
}
function links(works) {
  if (!Array.isArray(works) || works.length > MAX_WORKS)
    invalid(`一个词最多关联 ${MAX_WORKS} 部番剧`);
  const seen = new Set(),
    places = new Set();
  return works.map((work) => {
    object(work, ['bgm', 'position']);
    const { bgm, position = null } = work;
    if (!Number.isSafeInteger(bgm) || bgm < 1 || seen.has(bgm)) invalid('关联的番剧有误或重复');
    seen.add(bgm);
    if (position !== null) {
      if (!Number.isInteger(position) || position < 1 || position > MAX_POSITION)
        invalid(`位置需为 1 到 ${MAX_POSITION} 的整数`);
      if (places.has(position)) invalid(`有两部番剧都放在第 ${position} 位`);
      places.add(position);
    }
    return { bgm, position };
  });
}

/** Everything an administrator needs to see at a glance, including what no longer works. */
export function listTerms(db) {
  const works = db
    .prepare(
      `SELECT w.term_id,w.bgm,w.position,s.id,${TITLE} title,s.air_date airDate,s.rating_count votes,s.nsfw
       FROM search_term_works w LEFT JOIN subjects s ON s.bangumi_id=w.bgm
       ORDER BY (s.id IS NOT NULL AND s.nsfw=0),w.position IS NULL,w.position,s.rating_count DESC,w.bgm`,
    )
    .all();
  const items = db
    .prepare(
      `SELECT id,term,note,enabled,revision,created_at createdAt,updated_at updatedAt
       FROM search_terms ORDER BY updated_at DESC,id DESC`,
    )
    .all()
    .map((row) => {
      const linked = works
        .filter((work) => work.term_id === row.id)
        .map(({ term_id, nsfw, ...work }) => ({
          ...work,
          // missing 与 hidden 会让这条关联搜不到，redundant 只是提醒。
          issue: !work.id
            ? 'missing'
            : nsfw
              ? 'hidden'
              : work.position === null && isOwnTitle(db, work.id, row.term)
                ? 'redundant'
                : null,
        }));
      return { ...row, enabled: !!row.enabled, works: linked };
    });
  return { items, maxWorks: MAX_WORKS, maxPosition: MAX_POSITION };
}

/** Enabled links that visitors cannot reach. Cheap enough for the polling dashboard. */
export function brokenTerms(db) {
  return db
    .prepare(
      `SELECT count(DISTINCT t.id) n FROM search_terms t LEFT JOIN search_term_works w ON w.term_id=t.id
       LEFT JOIN subjects s ON s.bangumi_id=w.bgm WHERE t.enabled=1 AND (s.id IS NULL OR s.nsfw=1)`,
    )
    .get().n;
}

/** The site's own ranking for a term, with the unsaved links applied. */
export function previewTerm(db, params) {
  const term = text(params.get('q') ?? '', 50, '搜索词');
  const key = termKey(term);
  const size = Number(params.get('limit') ?? 100);
  if (!Number.isInteger(size) || size < 1 || size > MAX_POSITION) invalid('无效的预览数量');
  const draft = links(
    (params.get('works') || '')
      .split(',')
      .filter(Boolean)
      .map((item) => {
        const [bgm, position] = item.split(':');
        return { bgm: Number(bgm), position: position ? Number(position) : null };
      }),
  );
  const subject = db.prepare('SELECT id FROM subjects WHERE bangumi_id=?');
  const linked = draft
    .map((work) => ({ ...work, id: subject.get(work.bgm)?.id }))
    .filter(({ id }) => id);
  const { rows, total } = previewKeyword(db, term, linked, size);
  const read = db.prepare(
    `SELECT s.id,s.bangumi_id bgm,${TITLE} title,s.air_date airDate,s.rating_count votes FROM subjects s WHERE s.rowid=?`,
  );
  return {
    total,
    items: rows.map((row) => read.get(row.subject_rowid)),
    // The term already is their own title, so the editor can say so before saving.
    existing: db.prepare('SELECT id,term FROM search_terms WHERE key=?').get(key) ?? null,
    natural: linked.filter(({ id }) => isOwnTitle(db, id, term)).map(({ bgm }) => bgm),
  };
}

export function saveTerm(db, input) {
  object(input, ['id', 'revision', 'term', 'note', 'enabled', 'works']);
  const term = text(input.term, 50, '搜索词'),
    key = termKey(term),
    note = text(input.note, 300, '备注'),
    works = links(input.works);
  if (typeof input.enabled !== 'boolean') invalid('无效的启用状态');
  if (!works.length) invalid('至少关联一部番剧');
  return transaction(db, () => {
    const now = new Date().toISOString();
    let id = input.id;
    const previous =
      id === null ? null : db.prepare('SELECT revision FROM search_terms WHERE id=?').get(id);
    if (id !== null && previous?.revision !== input.revision)
      throw new ServiceError(409, '这个词刚被改过或已删除，请重新打开后再编辑', 'CONFLICT');
    const same = db.prepare('SELECT id,term FROM search_terms WHERE key=?').get(key);
    if (same && same.id !== id)
      throw new ServiceError(409, `已有搜索词「${same.term}」，请直接编辑它`, 'CONFLICT');
    const before = previous
      ? db
          .prepare('SELECT bgm FROM search_term_works WHERE term_id=?')
          .all(id)
          .map(({ bgm }) => bgm)
      : [];
    const known = db.prepare('SELECT 1 FROM subjects WHERE bangumi_id=? AND nsfw=0');
    // An existing link may have left the catalog. It stays editable until the admin removes it.
    for (const { bgm } of works)
      if (!before.includes(bgm) && !known.get(bgm)) invalid(`目录里没有 #${bgm}，或该作品不公开`);
    if (previous)
      db.prepare(
        'UPDATE search_terms SET term=?,key=?,note=?,enabled=?,revision=revision+1,updated_at=? WHERE id=?',
      ).run(term, key, note, Number(input.enabled), now, id);
    else
      id = Number(
        db
          .prepare(
            'INSERT INTO search_terms(term,key,note,enabled,created_at,updated_at) VALUES(?,?,?,?,?,?)',
          )
          .run(term, key, note, Number(input.enabled), now, now).lastInsertRowid,
      );
    db.prepare('DELETE FROM search_term_works WHERE term_id=?').run(id);
    const insert = db.prepare('INSERT INTO search_term_works(term_id,bgm,position) VALUES(?,?,?)');
    for (const { bgm, position } of works) insert.run(id, bgm, position);
    for (const bgm of new Set([...before, ...works.map((work) => work.bgm)]))
      syncCuratedKeys(db, bgm);
    return { id };
  });
}

export function deleteTerm(db, id, input) {
  object(input, ['revision']);
  return transaction(db, () => {
    const works = db.prepare('SELECT bgm FROM search_term_works WHERE term_id=?').all(id);
    const { changes } = db
      .prepare('DELETE FROM search_terms WHERE id=? AND revision=?')
      .run(id, input.revision ?? null);
    if (!changes) throw new ServiceError(409, '这个词刚被改过或已删除，请刷新后再试', 'CONFLICT');
    for (const { bgm } of works) syncCuratedKeys(db, bgm);
    return { ok: true };
  });
}
