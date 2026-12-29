import { randomUUID } from 'node:crypto';
import { transaction } from './database.mjs';
import { animeCategory, animePlatform } from './categories.mjs';
import { storeRatings } from './ratings.mjs';
import { compactSubject, compactCharacter, keyStaff } from './compact.mjs';
import { normalizeTitle, replaceTitleKeys, titleMatches } from './catalog-title-search.mjs';

export function normalize(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .toLocaleLowerCase('zh-CN');
}
const text = (value) => (typeof value === 'string' ? value : '');
const finite = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const day = (value) => (/^\d{4}-\d{2}-\d{2}$/.test(value || '') ? value : null);
const aliasesFrom = (infobox) =>
  (Array.isArray(infobox) ? infobox : [])
    .filter((i) => ['别名', '中文名'].includes(i.key))
    .flatMap((i) =>
      typeof i.value === 'string'
        ? [i.value]
        : Array.isArray(i.value)
          ? i.value.map((v) => v.v)
          : [],
    )
    .filter((v) => typeof v === 'string');
export function normalizeSubject(raw) {
  if (!Number.isSafeInteger(raw.id) || raw.id < 1 || raw.type !== 2 || !text(raw.name))
    throw new Error('Expected an animation subject with a positive Bangumi ID and name');
  const tags = [
    ...new Set(
      [
        ...(raw.tags || []).map((t) => (typeof t === 'string' ? t : t.name)),
        ...(raw.meta_tags || []),
      ].filter((v) => typeof v === 'string'),
    ),
  ];
  const ratingCount =
    finite(raw.rating?.total) ??
    (raw.score_details && typeof raw.score_details === 'object'
      ? Object.values(raw.score_details).reduce((sum, n) => sum + (finite(n) ?? 0), 0)
      : null);
  return {
    bangumiId: raw.id,
    name: raw.name,
    nameCn: text(raw.name_cn),
    summary: text(raw.summary),
    date: day(raw.date),
    platform: animePlatform(raw.platform),
    score: finite(raw.rating?.score ?? raw.score),
    ratingCount,
    rank: finite(raw.rating?.rank ?? raw.rank),
    nsfw: raw.nsfw ? 1 : 0,
    image: raw.images?.common || raw.images?.large || null,
    aliases: aliasesFrom(raw.infobox),
    tags,
  };
}

export function upsertSubject(db, raw, options) {
  return transaction(db, () => writeSubject(db, raw, options));
}

function writeSubject(
  db,
  raw,
  {
    detailComplete = false,
    fetchedAt = new Date().toISOString(),
    tagSource = detailComplete ? 'api' : 'archive',
  } = {},
) {
  const s = normalizeSubject(raw);
  const old = db.prepare('SELECT id,rank FROM subjects WHERE bangumi_id=?').get(s.bangumiId);
  const id = old?.id || `subject_${randomUUID()}`;
  const normalizedTags = [...new Set(s.tags.map((tag) => normalize(tag).trim()).filter(Boolean))];
  if (old) {
    const other = db
      .prepare('SELECT tags FROM subject_tag_sets WHERE subject_id=? AND source<>?')
      .all(id, tagSource);
    s.tags = [...new Set([...normalizedTags, ...other.flatMap((row) => JSON.parse(row.tags))])];
  } else s.tags = normalizedTags;
  if (old && !Array.isArray(raw.infobox))
    s.aliases = db
      .prepare('SELECT name FROM subject_aliases WHERE subject_id=?')
      .all(id)
      .map((a) => a.name);
  else if (old) {
    const archive = db.prepare('SELECT fields FROM archive_infoboxes WHERE subject_id=?').get(id);
    if (archive) s.aliases.push(...aliasesFrom(JSON.parse(archive.fields)));
  }
  const searchText = normalize([s.name, s.nameCn, ...s.aliases, ...s.tags].join(' '));
  db.prepare(
    `INSERT INTO subjects VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(bangumi_id) DO UPDATE SET
    name=excluded.name,name_cn=excluded.name_cn,summary=excluded.summary,air_date=excluded.air_date,
    platform=CASE WHEN excluded.platform='' THEN subjects.platform ELSE excluded.platform END,
    score=excluded.score,rating_count=COALESCE(excluded.rating_count,subjects.rating_count),rank=excluded.rank,
    nsfw=excluded.nsfw,image_url=COALESCE(excluded.image_url,subjects.image_url),search_text=excluded.search_text,updated_at=excluded.updated_at`,
  ).run(
    id,
    s.bangumiId,
    s.name,
    s.nameCn,
    s.summary,
    s.date,
    s.platform,
    s.score,
    s.ratingCount,
    s.rank,
    s.nsfw,
    s.image,
    searchText,
    fetchedAt,
  );
  db.prepare('DELETE FROM subject_aliases WHERE subject_id=?').run(id);
  db.prepare(
    'INSERT INTO subject_tag_sets VALUES(?,?,?,?) ON CONFLICT(subject_id,source) DO UPDATE SET tags=excluded.tags,fetched_at=excluded.fetched_at',
  ).run(id, tagSource, JSON.stringify(normalizedTags), fetchedAt);
  db.prepare('DELETE FROM subject_tags WHERE subject_id=?').run(id);
  for (const alias of new Set(s.aliases))
    db.prepare('INSERT INTO subject_aliases VALUES(?,?)').run(id, alias);
  replaceTitleKeys(db, id, s.bangumiId, s.name, s.nameCn, s.aliases);
  for (const tag of new Set(s.tags.map(normalize).filter(Boolean)))
    db.prepare('INSERT INTO subject_tags VALUES(?,?)').run(id, tag);
  const rowid = db.prepare('SELECT rowid FROM subjects WHERE id=?').get(id).rowid;
  db.prepare('DELETE FROM subject_search WHERE rowid=?').run(rowid);
  db.prepare('INSERT INTO subject_search(rowid,subject_id,text) VALUES(?,?,?)').run(
    rowid,
    id,
    searchText,
  );
  // Archive snapshots never replace a fully hydrated detail cache.
  if (
    detailComplete ||
    !db.prepare('SELECT detail_complete FROM source_records WHERE subject_id=?').get(id)
      ?.detail_complete
  ) {
    db.prepare(
      `INSERT INTO source_records VALUES(?,'bangumi',?,?,?) ON CONFLICT(subject_id) DO UPDATE SET payload=excluded.payload,fetched_at=excluded.fetched_at,detail_complete=excluded.detail_complete`,
    ).run(id, JSON.stringify(compactSubject(raw)), fetchedAt, detailComplete ? 1 : 0);
  }
  const ratingsAccepted = storeRatings(
    db,
    id,
    raw,
    fetchedAt,
    tagSource === 'archive' ? 'archive' : 'api',
  );
  const savedRating = db.prepare('SELECT * FROM subject_ratings WHERE subject_id=?').get(id);
  if (savedRating)
    db.prepare('UPDATE subjects SET score=?,rating_count=? WHERE id=?').run(
      savedRating.total ? Math.round((savedRating.sum / savedRating.total) * 10) / 10 : 0,
      savedRating.total,
      id,
    );
  if (!ratingsAccepted && savedRating?.source === 'api' && old)
    db.prepare('UPDATE subjects SET rank=? WHERE id=?').run(old.rank, id);
  db.prepare('UPDATE catalog_refresh SET revision=revision+1 WHERE subject_id=?').run(id);
  return id;
}

export function storeBundle(db, bundle, { sections = null, preserveEmptyRelations = false } = {}) {
  return transaction(db, () => {
    const id = sections
      ? db.prepare('SELECT id FROM subjects WHERE bangumi_id=?').get(bundle.subject.id)?.id
      : upsertSubject(db, bundle.subject, { detailComplete: true });
    if (!id) throw new InputError('本地资料库中没有该作品');
    if (sections)
      db.prepare('UPDATE catalog_refresh SET revision=revision+1 WHERE subject_id=?').run(id);
    if (sections?.includes('ratings'))
      if (!storeRatings(db, id, bundle.subject, new Date().toISOString(), 'api'))
        throw new InputError('评分分布数据不完整');
    if (!sections) {
      const fetchedAt = db
        .prepare('SELECT fetched_at FROM source_records WHERE subject_id=?')
        .get(id).fetched_at;
      db.prepare(
        'INSERT INTO subject_metadata_sync VALUES(?,?,?,NULL,?) ON CONFLICT(subject_id) DO UPDATE SET fetched_at=excluded.fetched_at,last_attempt_at=excluded.last_attempt_at,last_error=NULL,payload=excluded.payload',
      ).run(id, fetchedAt, fetchedAt, null);
    }
    for (const ep of sections && !sections.includes('episodes') ? [] : bundle.episodes) {
      if (
        !Number.isSafeInteger(ep?.id) ||
        ep.id < 1 ||
        !Number.isFinite(ep.sort) ||
        !Number.isInteger(ep.type)
      )
        throw new InputError('章节资料格式异常');
      db.prepare(
        `INSERT INTO episodes VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(bangumi_id) DO UPDATE SET sort=excluded.sort,type=excluded.type,name=excluded.name,name_cn=excluded.name_cn,air_date=excluded.air_date,payload=excluded.payload`,
      ).run(
        `bgm-episode-${ep.id}`,
        id,
        ep.id,
        ep.sort,
        ep.type,
        text(ep.name),
        text(ep.name_cn),
        day(ep.airdate),
        '{}',
      );
    }
    if (
      (!sections || sections.includes('characters')) &&
      (!preserveEmptyRelations || bundle.characters.length)
    ) {
      db.prepare('DELETE FROM subject_characters WHERE subject_id=?').run(id);
      db.prepare('DELETE FROM character_voices WHERE subject_id=?').run(id);
    }
    const staff = (sections && !sections.includes('staff') ? [] : bundle.persons).filter((person) =>
      keyStaff.has(person.relation),
    );
    if ((!sections || sections.includes('staff')) && (!preserveEmptyRelations || staff.length))
      db.prepare('DELETE FROM subject_staff WHERE subject_id=?').run(id);
    const putPerson = (p) => {
      const pid = `bgm-person-${p.id}`;
      db.prepare(
        'INSERT INTO persons VALUES(?,?,?,?) ON CONFLICT(bangumi_id) DO UPDATE SET name=excluded.name,payload=excluded.payload',
      ).run(pid, p.id, p.name, '{}');
      return pid;
    };
    for (const c of sections && !sections.includes('characters') ? [] : bundle.characters) {
      const cid = `bgm-character-${c.id}`;
      db.prepare(
        'INSERT INTO characters VALUES(?,?,?,?) ON CONFLICT(bangumi_id) DO UPDATE SET name=excluded.name,payload=excluded.payload',
      ).run(cid, c.id, c.name, JSON.stringify(compactCharacter(c)));
      db.prepare('INSERT OR IGNORE INTO subject_characters VALUES(?,?,?)').run(
        id,
        cid,
        c.relation || '',
      );
      for (const actor of c.actors || [])
        db.prepare('INSERT OR IGNORE INTO character_voices VALUES(?,?,?)').run(
          id,
          cid,
          putPerson(actor),
        );
    }
    for (const p of staff)
      db.prepare('INSERT OR IGNORE INTO subject_staff VALUES(?,?,?)').run(
        id,
        putPerson(p),
        p.relation || '',
      );
    return id;
  });
}

export function rebuildSubjectIndex(db, id) {
  return transaction(db, () => writeSubjectIndex(db, id));
}

function writeSubjectIndex(db, id) {
  const subject = db
    .prepare('SELECT rowid,bangumi_id,name,name_cn FROM subjects WHERE id=?')
    .get(id);
  if (!subject) throw new Error('Unknown subject');
  const tags = [
    ...new Set(
      db
        .prepare('SELECT tags FROM subject_tag_sets WHERE subject_id=?')
        .all(id)
        .flatMap((row) => JSON.parse(row.tags))
        .map((value) => normalize(value).trim())
        .filter(Boolean),
    ),
  ];
  db.prepare('DELETE FROM subject_tags WHERE subject_id=?').run(id);
  const insert = db.prepare('INSERT INTO subject_tags VALUES(?,?)');
  for (const tag of tags) insert.run(id, tag);
  const aliases = db
    .prepare('SELECT name FROM subject_aliases WHERE subject_id=?')
    .all(id)
    .map((row) => row.name);
  replaceTitleKeys(db, id, subject.bangumi_id, subject.name, subject.name_cn, aliases);
  const value = normalize([subject.name, subject.name_cn, ...aliases, ...tags].join(' '));
  db.prepare('UPDATE subjects SET search_text=? WHERE id=?').run(value, id);
  db.prepare('DELETE FROM subject_search WHERE rowid=?').run(subject.rowid);
  db.prepare('INSERT INTO subject_search(rowid,subject_id,text) VALUES(?,?,?)').run(
    subject.rowid,
    id,
    value,
  );
}

export function storeTagSnapshot(db, id, source, tags, fetchedAt = new Date().toISOString()) {
  const values = [...new Set(tags.map((value) => normalize(value).trim()).filter(Boolean))];
  return transaction(db, () => {
    db.prepare(
      'INSERT INTO subject_tag_sets VALUES(?,?,?,?) ON CONFLICT(subject_id,source) DO UPDATE SET tags=excluded.tags,fetched_at=excluded.fetched_at',
    ).run(id, source, JSON.stringify(values), fetchedAt);
    writeSubjectIndex(db, id);
  });
}

export class InputError extends Error {
  status = 400;
}
// Only public catalog pages enter this cache. PRAGMA detects commits from other
// connections; total_changes also catches writes on this connection.
const catalogCaches = new WeakMap();
/** `placed: false` keeps curated matches but ignores their manual positions. */
export function searchCatalog(db, params, { placed = true } = {}) {
  if (db.isTransaction) return queryCatalog(db, params, { placed });
  let cache = catalogCaches.get(db);
  if (!cache) {
    cache = {
      pages: new Map(),
      stamp: db.prepare(
        'SELECT total_changes() local, data_version external FROM pragma_data_version',
      ),
    };
    catalogCaches.set(db, cache);
  }
  const stamp = cache.stamp.get();
  if (stamp.local !== cache.local || stamp.external !== cache.external) {
    cache.pages.clear();
    Object.assign(cache, stamp);
  }
  const key = (placed ? '' : '!') + params.toString();
  const hit = cache.pages.get(key);
  if (hit !== undefined) return JSON.parse(hit);
  db.exec('BEGIN');
  let page;
  try {
    page = queryCatalog(db, params, { placed });
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  const encoded = JSON.stringify(page);
  if (key.length <= 2048 && encoded.length <= 131072) {
    if (cache.pages.size >= 64) cache.pages.delete(cache.pages.keys().next().value);
    cache.pages.set(key, encoded);
  }
  return page;
}
/** Works curated for exactly this query, in their manual order. */
export function curatedWorks(db, q) {
  const key = normalizeTitle(q);
  return key
    ? db
        .prepare(
          `SELECT s.id,w.position FROM search_terms t JOIN search_term_works w ON w.term_id=t.id
           JOIN subjects s ON s.bangumi_id=w.bgm WHERE t.key=? AND t.enabled=1`,
        )
        .all(key)
    : [];
}

/**
 * One page of keyword results in site order. Works with a position take that absolute rank and the
 * rest keep their relevance order around them. A position past the end lands at the end.
 */
export function rankedRows(
  db,
  { q, where, args, order, orderArgs = [], linked, placed, limit, offset },
) {
  const matching = titleMatches(
    db,
    q,
    // Without manual positions, a work placed by hand must not jump ahead of natural hits.
    linked.map(({ id, position }) => ({ id, last: !placed && position > 1 })),
  );
  const from = `FROM (${matching.sql}) m JOIN subjects s ON s.id=m.subject_id WHERE ${where}`;
  const bindings = [...matching.args, ...args];
  const wanted = placed ? linked.filter(({ position }) => position) : [];
  const visible = db.prepare(
    `SELECT s.rowid AS subject_rowid FROM subjects s WHERE ${where} AND s.id=?`,
  );
  const pins = wanted
    .map(({ id, position }) => ({ id, position, row: visible.get(...args, id) }))
    .filter(({ row }) => row)
    .sort((a, b) => a.position - b.position);
  const count = () => db.prepare(`SELECT count(*) AS total ${from}`).get(...bindings).total;
  if (!pins.length) {
    const rows = db
      .prepare(
        `SELECT s.rowid AS subject_rowid,count(*) OVER () AS search_total ${from} ORDER BY ${order} LIMIT ? OFFSET ?`,
      )
      .all(...bindings, ...orderArgs, limit, offset);
    // A page beyond the end has no row carrying the window count.
    return { rows, total: rows[0]?.search_total ?? (offset || !limit ? count() : 0) };
  }
  const total = count();
  const others = total - pins.length;
  const slots = new Map(
    pins.map(({ position, row }, i) => [Math.min(position, others + i + 1) - 1, row]),
  );
  const before = [...slots.keys()].filter((slot) => slot < offset).length;
  const size = Math.max(0, Math.min(limit, total - offset));
  const inside = [...slots.keys()].filter((slot) => slot >= offset && slot < offset + size).length;
  const rest = db
    .prepare(
      `SELECT s.rowid AS subject_rowid ${from} AND s.id NOT IN (SELECT value FROM json_each(?)) ORDER BY ${order} LIMIT ? OFFSET ?`,
    )
    .all(
      ...bindings,
      JSON.stringify(pins.map(({ id }) => id)),
      size - inside,
      Math.max(0, offset - before),
    );
  const rows = Array.from({ length: size }, (_, i) => slots.get(offset + i) ?? rest.shift());
  return { rows, total };
}

const byVotes = 's.rating_count DESC,s.bangumi_id';
/** The default first pages of a keyword search with `linked` as if it had been saved. */
export function previewKeyword(db, q, linked, limit) {
  return rankedRows(db, {
    q: normalize(q).trim(),
    where: 's.nsfw=0 AND (s.rating_count>=100 OR s.id IN (SELECT value FROM json_each(?)))',
    args: [JSON.stringify(linked.map(({ id }) => id))],
    order: 'm.match_rank,' + byVotes,
    linked,
    placed: true,
    limit,
    offset: 0,
  });
}

function queryCatalog(db, params, { placed }) {
  const q = normalize(params.get('q') || '').trim();
  const voice = (params.get('voice') || '').trim();
  if (q.length > 100) throw new InputError('搜索词最多 100 字');
  if (voice.length > 100) throw new InputError('声优检索词最多 100 字');
  const number = (key, min, max, fallback) => {
    const raw = params.get(key);
    if (raw === null) return fallback;
    const n = Number(raw);
    if (!raw.trim() || !Number.isFinite(n) || n < min || n > max)
      throw new InputError(`无效参数：${key}`);
    return n;
  };
  const year = number('year', 1900, 2200, null),
    minScore = number('minScore', 0, 10, null),
    maxScore = number('maxScore', 0, 10, null),
    minVotes = number('minVotes', 0, 1e9, voice && !q ? null : 100);
  const page = number('page', 1, 100000, 1),
    limit = number('limit', 1, 100, 20);
  if ([year, page, limit, minVotes].some((n) => n !== null && !Number.isInteger(n)))
    throw new InputError('年份、页码、数量必须为整数');
  const requestedQuarters = params.getAll('quarter');
  if (requestedQuarters.length > 4 || requestedQuarters.some((value) => !/^[1-4]$/.test(value)))
    throw new InputError('无效参数：quarter');
  const quarters = [...new Set(requestedQuarters.map(Number))];
  if (quarters.length && !year) throw new InputError('季度筛选需要同时提供年份');
  const category = params.has('category') ? animeCategory(params.get('category')) : null;
  if (params.has('category') && !category) throw new InputError('无效动画细分类');
  for (const key of ['minScore', 'maxScore']) {
    if (params.has(key) && !/^\d{1,2}(?:\.\d)?$/.test(params.get(key).trim()))
      throw new InputError('评分须为0至10的整数或一位小数');
  }
  if (minScore !== null && maxScore !== null && minScore > maxScore)
    throw new InputError('最低评分不能大于最高评分');
  const tags = params
    .getAll('tag')
    .map((value) => normalize(value).trim())
    .filter(Boolean);
  if (tags.length > 10 || tags.some((t) => t.length > 50))
    throw new InputError('标签最多 10 个，每个最多 50 字');
  const clauses = ['s.nsfw=0'],
    args = [];
  if (category) {
    clauses.push('s.platform=?');
    args.push(category.name);
  }
  if (voice) {
    clauses.push(`EXISTS (SELECT 1 FROM character_voices v JOIN persons p ON p.id=v.person_id
      WHERE v.subject_id=s.id AND p.name LIKE ? ESCAPE '\\')`);
    args.push(`%${voice.replace(/[\\%_]/g, '\\$&')}%`);
  }
  if (year) {
    if (!quarters.length || quarters.length === 4) {
      clauses.push('s.air_date>=? AND s.air_date<?');
      args.push(`${year}-01-01`, `${year + 1}-01-01`);
    } else {
      const date = (month) =>
        month === 13 ? `${year + 1}-01-01` : `${year}-${String(month).padStart(2, '0')}-01`;
      clauses.push(`(${quarters.map(() => '(s.air_date>=? AND s.air_date<?)').join(' OR ')})`);
      for (const quarter of quarters) args.push(date(quarter * 3 - 2), date(quarter * 3 + 1));
    }
  }
  if (minScore !== null) {
    clauses.push('s.score>=?');
    args.push(minScore);
  }
  if (maxScore !== null) {
    clauses.push('s.score<=?');
    args.push(maxScore);
  }
  const linked = q ? curatedWorks(db, q) : [];
  if (minVotes > 0) {
    // The default threshold hides obscure titles. A curated link is a deliberate exception.
    const exempt = linked.length && !params.has('minVotes');
    clauses.push(
      exempt
        ? '(s.rating_count>=? OR s.id IN (SELECT value FROM json_each(?)))'
        : 's.rating_count>=?',
    );
    args.push(minVotes, ...(exempt ? [JSON.stringify(linked.map(({ id }) => id))] : []));
  }
  for (const tag of tags) {
    clauses.push('EXISTS (SELECT 1 FROM subject_tags t WHERE t.subject_id=s.id AND t.tag=?)');
    args.push(tag);
  }
  const sorts = {
    date: 's.air_date DESC,s.bangumi_id DESC',
    score:
      'COALESCE((SELECT 1.0*r.sum/NULLIF(r.total,0) FROM subject_ratings r WHERE r.subject_id=s.id),s.score) DESC,s.rating_count DESC,s.bangumi_id',
    votes: byVotes,
    name: 's.name_cn,s.name,s.bangumi_id',
  };
  const sort = params.get('sort') || '';
  if (sort && !Object.hasOwn(sorts, sort)) throw new InputError('无效排序方式');
  const where = clauses.join(' AND ');
  const offset = (page - 1) * limit;
  const response = { page, limit, scope: 'local-catalog', query: q };
  const hydrate = db.prepare('SELECT * FROM subjects WHERE rowid=?');
  if (q) {
    const { rows, total } = rankedRows(db, {
      q,
      where,
      args,
      order: sort ? sorts[sort] : `m.match_rank,${sorts.votes}`,
      linked,
      placed: placed && !sort,
      limit,
      offset,
    });
    const items = rows.map((row) => serialize(db, hydrate.get(row.subject_rowid)));
    return { items, total, ...response };
  }
  const total = db
    .prepare(`SELECT count(*) AS total FROM subjects s WHERE ${where}`)
    .get(...args).total;
  const ranked =
    (!sort || sort === 'score') &&
    !year &&
    !voice &&
    !category &&
    !tags.length &&
    minScore === null &&
    maxScore === null;
  // Scan the exact rating index in page order. Visibility is still checked on the
  // original subject; the projection contains no user-specific information.
  const pageSql = ranked
    ? `SELECT s.rowid AS subject_rowid FROM catalog_score_order o CROSS JOIN subjects s ON s.id=o.id
       WHERE s.nsfw=0 ${minVotes > 0 ? 'AND o.votes>=?' : ''} ORDER BY o.score DESC,o.votes DESC,o.bangumi_id`
    : `SELECT s.rowid AS subject_rowid FROM subjects s WHERE ${where} ORDER BY ${sorts[sort || 'score']}`;
  const items = db
    .prepare(pageSql + ' LIMIT ? OFFSET ?')
    .all(...args, limit, offset)
    .map((row) => serialize(db, hydrate.get(row.subject_rowid)));
  return { items, total, ...response };
}

export function searchCompanionCatalog(db, params) {
  const exact = searchCatalog(
    db,
    new URLSearchParams({ q: params.get('q') || '', limit: '10', minVotes: '0' }),
    { placed: false },
  );
  if (exact.items.length || [...exact.query].length < 8) return exact;
  const trigrams = (value) => {
    const terms = normalize(value).match(/[\p{L}\p{N}]+/gu) || [];
    return new Set(
      terms.flatMap((term) => {
        const letters = [...term];
        return letters.slice(2).map((_, i) => letters.slice(i, i + 3).join(''));
      }),
    );
  };
  const wanted = [...trigrams(exact.query)];
  if (wanted.length < 5) return exact;
  const stride = Math.max(1, Math.ceil(wanted.length / 24));
  const query = wanted
    .filter((_, i) => i % stride === 0)
    .map((term) => '"' + term + '"')
    .join(' OR ');
  const rows = db
    .prepare(
      `SELECT s.* FROM subject_search JOIN subjects s ON s.rowid=subject_search.rowid
    WHERE subject_search MATCH ? AND s.nsfw=0 ORDER BY bm25(subject_search),s.bangumi_id LIMIT 100`,
    )
    .all(query);
  const aliases = db.prepare('SELECT name FROM subject_aliases WHERE subject_id=?');
  const scores = rows
    .map((subject) => {
      const score = Math.max(
        ...[subject.name, subject.name_cn, ...aliases.all(subject.id).map((r) => r.name)].map(
          (title) => {
            const tokens = trigrams(title);
            const hits = wanted.filter((term) => tokens.has(term)).length;
            return hits >= Math.max(3, Math.ceil(wanted.length * 0.17))
              ? hits / Math.sqrt(tokens.size * wanted.length)
              : 0;
          },
        ),
      );
      return { subject, score };
    })
    .filter((item) => item.score >= 0.15)
    .sort((a, b) => b.score - a.score);
  return {
    ...exact,
    items: scores.slice(0, 10).map(({ subject }) => serialize(db, subject)),
    total: scores.length,
  };
}

export function listCatalogTags(db, params) {
  const q = normalize(params.get('q') || '').trim();
  const limit = Number(params.get('limit') ?? 20);
  if (q.length > 50 || !Number.isInteger(limit) || limit < 1 || limit > 50)
    throw new InputError('标签检索词最多 50 字，返回数量须为 1 至 50');
  // For the unfiltered ranking, read the visible subjects once and join via
  // the subject/tag index. Selective queries benefit from filtering tags first.
  const items = q
    ? db
        .prepare(
          `SELECT t.tag, count(*) AS count
           FROM subject_tags t JOIN subjects s ON s.id=t.subject_id
          WHERE s.nsfw=0 AND instr(t.tag, ?) > 0
          GROUP BY t.tag ORDER BY count DESC, t.tag LIMIT ?`,
        )
        .all(q, limit)
    : db
        .prepare(
          `SELECT t.tag, count(*) AS count FROM subject_tags t
          WHERE t.subject_id IN (SELECT id FROM subjects WHERE nsfw=0)
          GROUP BY t.tag ORDER BY count DESC, t.tag LIMIT ?`,
        )
        .all(limit);
  return { items };
}
const subjectQueries = new WeakMap();
export function serialize(db, s) {
  const { search_text, ...subject } = s;
  let queries = subjectQueries.get(db);
  if (!queries) {
    queries = {
      rating: db.prepare('SELECT * FROM subject_ratings WHERE subject_id=?'),
      tags: db.prepare('SELECT tag FROM subject_tags WHERE subject_id=? ORDER BY tag'),
      aliases: db.prepare('SELECT name FROM subject_aliases WHERE subject_id=?'),
    };
    subjectQueries.set(db, queries);
  }
  const rating = queries.rating.get(s.id);
  return {
    ...subject,
    rating_distribution: rating
      ? Object.fromEntries(JSON.parse(rating.counts).map((n, i) => [i + 1, n]))
      : null,
    score_exact: rating?.total ? rating.sum / rating.total : null,
    rating_updated_at: rating?.fetched_at ?? null,
    category: animeCategory(s.platform),
    tags: queries.tags.all(s.id).map((t) => t.tag),
    aliases: queries.aliases.all(s.id).map((t) => t.name),
  };
}
export function declaredEpisodeCount(...infoboxes) {
  for (const fields of infoboxes) {
    if (!Array.isArray(fields)) continue;
    for (const { key, value } of fields) {
      if (!['话数', '集数', '总集数'].includes(key) || typeof value !== 'string') continue;
      const match = /^(\d+)\s*(?:话|集)?$/.exec(value.normalize('NFKC').trim());
      const count = Number(match?.[1]);
      if (Number.isSafeInteger(count) && count > 0) return count;
    }
  }
  return null;
}

export function getSubject(db, id) {
  const s = db.prepare('SELECT * FROM subjects WHERE id=?').get(id);
  if (!s) return null;
  if (s.nsfw) return { id: s.id, bangumi_id: s.bangumi_id, restricted: true };
  const cache = db
    .prepare('SELECT fetched_at,detail_complete,payload FROM source_records WHERE subject_id=?')
    .get(id);
  const archivedFields = db
    .prepare('SELECT fields FROM archive_infoboxes WHERE subject_id=?')
    .get(id);
  const infobox = cache ? JSON.parse(cache.payload).infobox : null;
  const archivedInfobox = archivedFields ? JSON.parse(archivedFields.fields) : [];
  return {
    ...serialize(db, s),
    source: {
      name: 'bangumi',
      url: `https://bgm.tv/subject/${s.bangumi_id}`,
      fetchedAt: cache?.fetched_at,
      detailComplete: !!cache?.detail_complete,
    },
    infobox: infobox?.length ? infobox : archivedInfobox,
    totalEpisodes: declaredEpisodeCount(infobox, archivedInfobox),
    episodes: db
      .prepare('SELECT * FROM episodes WHERE subject_id=? ORDER BY type,sort,bangumi_id')
      .all(id)
      .map((e) => ({ ...e, payload: JSON.parse(e.payload) })),
    characters: db
      .prepare(
        'SELECT c.*,sc.relation FROM characters c JOIN subject_characters sc ON sc.character_id=c.id WHERE sc.subject_id=?',
      )
      .all(id)
      .map((c) => ({
        ...c,
        payload: JSON.parse(c.payload),
        actors: db
          .prepare(
            'SELECT p.id,p.name FROM persons p JOIN character_voices v ON v.person_id=p.id WHERE v.subject_id=? AND v.character_id=?',
          )
          .all(id, c.id),
      })),
    persons: db
      .prepare(
        'SELECT p.*,s.relation FROM persons p JOIN subject_staff s ON s.person_id=p.id WHERE s.subject_id=?',
      )
      .all(id)
      .map((p) => ({ ...p, payload: JSON.parse(p.payload) })),
  };
}
