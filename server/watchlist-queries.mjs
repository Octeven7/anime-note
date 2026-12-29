import { randomInt } from 'node:crypto';
import { curatedWorks, declaredEpisodeCount, normalize, rankedRows } from './catalog.mjs';
import { object } from './personal.mjs';
import { active, check, fail, ids, iso, number, text } from './watchlist-common.mjs';

const statuses = ['wish', 'doing', 'done', 'hold', 'dropped', 'unmarked'];
const filters = ['q', 'status', 'category', 'year', 'episodes', 'tags'];
function page(body) {
  const index = number(body.page === undefined ? 1 : body.page),
    limit = number(body.limit === undefined ? 24 : body.limit, 100);
  return { page: index, limit, offset: (index - 1) * limit };
}
function search(body) {
  return normalize(text(body.q === undefined ? '' : body.q, 100, true)).trim();
}
function slice(rows, body) {
  const { page: index, limit, offset } = page(body);
  return { page: index, limit, total: rows.length, items: rows.slice(offset, offset + limit) };
}
function cover(row) {
  return {
    id: row.id,
    name: row.name,
    name_cn: row.name_cn,
    bangumi_id: row.bangumi_id,
    image_url: row.image_url,
    restricted: false,
  };
}
function summarize(db, row, compact = false) {
  const { total, wish, done } = db
    .prepare(
      `SELECT count(*) total,count(*) FILTER(WHERE s.nsfw=0 AND c.status='wish') wish,
 count(*) FILTER(WHERE s.nsfw=0 AND c.status='done') done
 FROM watchlist_items i JOIN subjects s ON s.id=i.subject_id
 LEFT JOIN collections c ON c.user_id=i.user_id AND c.subject_id=i.subject_id
 WHERE i.user_id=? AND i.list_id=? AND i.removed_at IS NULL`,
    )
    .get(row.user_id, row.id);
  const base = {
    id: row.id,
    name: row.name,
    mascot: row.mascot,
    pinned: !!row.pinned,
    version: row.version,
    total,
  };
  if (compact) return base;
  const covers = db
    .prepare(
      `SELECT s.id,s.name,s.name_cn,s.bangumi_id,s.image_url FROM watchlist_items i JOIN subjects s ON s.id=i.subject_id
 WHERE i.user_id=? AND i.list_id=? AND i.removed_at IS NULL AND s.nsfw=0 ORDER BY i.position,s.id LIMIT 3`,
    )
    .all(row.user_id, row.id)
    .map(cover);
  return {
    ...base,
    description: row.description,
    updatedAt: iso(row.updated_at),
    wish,
    done,
    covers,
  };
}
function overview(db, user, body, membership) {
  object(body, ['page', 'limit', 'q', membership ? 'subjectIds' : 'sort']);
  const q = search(body),
    sort = body.sort === undefined ? 'updated' : body.sort;
  check(['updated', 'name', 'size'].includes(sort));
  if (membership) ids(body.subjectIds);
  const rows = db
    .prepare('SELECT * FROM watchlists WHERE user_id=? AND deleted_at IS NULL')
    .all(user)
    .filter((r) => normalize(r.name + ' ' + r.description).includes(q))
    .map((r) => summarize(db, r, membership));
  rows.sort(
    (a, b) =>
      Number(b.pinned) - Number(a.pinned) ||
      (sort === 'name'
        ? a.name.localeCompare(b.name, 'zh-CN')
        : sort === 'size'
          ? b.total - a.total
          : 0) ||
      (membership ? 0 : b.updatedAt.localeCompare(a.updatedAt)) ||
      a.id.localeCompare(b.id),
  );
  const result = slice(rows, body);
  if (membership) {
    const included = db.prepare(
      `SELECT subject_id FROM watchlist_items WHERE user_id=? AND list_id=? AND removed_at IS NULL AND subject_id IN (SELECT value FROM json_each(?))`,
    );
    const json = JSON.stringify(body.subjectIds);
    result.items = result.items.map((list) => {
      const found = new Set(included.all(user, list.id, json).map((r) => r.subject_id));
      return { list, included: body.subjectIds.filter((s) => found.has(s)) };
    });
  }
  return result;
}

function hydrate(db) {
  const tags = db.prepare('SELECT tag FROM subject_tags WHERE subject_id=? ORDER BY tag');
  const info =
    db.prepare(`SELECT r.payload,a.fields,(SELECT count(*) FROM episodes e WHERE e.subject_id=s.id AND type=0) n
 FROM subjects s LEFT JOIN source_records r ON r.subject_id=s.id LEFT JOIN archive_infoboxes a ON a.subject_id=s.id WHERE s.id=?`);
  return (row) => {
    if (row.nsfw) return { id: row.id, restricted: true };
    let { totalEpisodes } = row;
    if (totalEpisodes === undefined) {
      const { payload, fields, n } = info.get(row.id);
      totalEpisodes =
        declaredEpisodeCount(JSON.parse(payload)?.infobox, JSON.parse(fields)) ?? (n || null);
    }
    return {
      ...cover(row),
      platform: row.platform,
      score: row.score,
      air_date: row.air_date,
      status: row.status ?? 'unmarked',
      totalEpisodes,
      tags: row.tags ?? tags.all(row.id).map((r) => r.tag),
    };
  };
}
const columns =
  's.id,s.bangumi_id,s.name,s.name_cn,s.image_url,s.air_date,s.platform,s.score,s.nsfw,s.search_text,c.status';
function items(db, user, listId, body, pick) {
  object(body, pick ? filters : [...filters, 'page', 'limit', 'sort']);
  const q = search(body);
  const { status, year, category, episodes, sort = 'added', tags = [] } = body;
  check(status === undefined || statuses.includes(status));
  if (year !== undefined) number(year, 9999);
  if (category !== undefined) text(category, 32);
  check(episodes === undefined || ['1-12', '13-24', '25+'].includes(episodes));
  check(Array.isArray(tags) && tags.length <= 10 && new Set(tags).size === tags.length);
  const wanted = tags.map((t) => normalize(text(t, 50)));
  check(['added', 'score', 'date', 'name'].includes(sort));
  const row = active(db, user, listId);
  const counts = Object.fromEntries(statuses.map((k) => [k, 0]));
  const categories = new Set(),
    years = new Set(),
    freq = new Map(),
    matches = [];
  const tile = hydrate(db);
  const restrictedAllowed =
    !pick && !q && !status && !category && !year && !episodes && !wanted.length && sort === 'added';
  // Parse source metadata only for rows on the requested page or episode matches.
  const tagColumn =
    !pick || wanted.length
      ? ',(SELECT json_group_array(tag ORDER BY tag) FROM subject_tags WHERE subject_id=s.id) tags_json'
      : '';
  for (const s of db
    .prepare(
      `SELECT ${columns}${tagColumn} FROM watchlist_items i JOIN subjects s ON s.id=i.subject_id
 LEFT JOIN collections c ON c.subject_id=s.id AND c.user_id=i.user_id
 WHERE i.user_id=? AND i.list_id=? AND i.removed_at IS NULL ORDER BY i.position,s.id`,
    )
    .iterate(user, listId)) {
    if (s.nsfw) {
      if (restrictedAllowed) matches.push({ id: s.id, restricted: true });
      continue;
    }
    const statusKey = s.status ?? 'unmarked';
    if (tagColumn) s.tags = JSON.parse(s.tags_json);
    const y = Number(s.air_date?.slice(0, 4));
    if (!pick) {
      counts[statusKey]++;
      if (s.platform) categories.add(s.platform);
      if (y) years.add(y);
      for (const tag of s.tags) freq.set(tag, (freq.get(tag) ?? 0) + 1);
    }
    if (
      (status && status !== statusKey) ||
      (year && year !== y) ||
      (category && category !== s.platform) ||
      (q && !s.search_text.includes(q)) ||
      wanted.some((tag) => !s.tags.includes(tag))
    )
      continue;
    if (episodes) {
      const n = (s.totalEpisodes = tile(s).totalEpisodes);
      if (
        !n ||
        s.platform === '剧场版' ||
        episodes !== (n <= 12 ? '1-12' : n <= 24 ? '13-24' : '25+')
      )
        continue;
    }
    matches.push(s);
  }
  if (pick)
    return {
      item: matches.length ? tile(matches[randomInt(matches.length)]) : null,
      eligible: matches.length,
      version: row.version,
    };
  if (sort !== 'added')
    matches.sort(
      (a, b) =>
        (sort === 'score'
          ? (b.score ?? -1) - (a.score ?? -1)
          : sort === 'date'
            ? (b.air_date ?? '').localeCompare(a.air_date ?? '')
            : (a.name_cn || a.name).localeCompare(b.name_cn || b.name, 'zh-CN')) ||
        a.id.localeCompare(b.id),
    );
  const ranked = Array.from(freq, ([tag, count]) => ({ tag, count })).sort(
    (a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'zh-CN'),
  );
  const selected = ranked.filter((t) => wanted.includes(t.tag));
  const visible = new Set([...new Set([...selected, ...ranked])].slice(0, 100));
  const result = slice(matches, body);
  result.items = result.items.map((row) => (row.restricted ? row : tile(row)));
  return {
    ...result,
    list: summarize(db, row),
    statusCounts: counts,
    facets: {
      categories: [...categories].sort(),
      years: [...years].sort((a, b) => b - a),
      tags: ranked.filter((t) => visible.has(t)),
    },
  };
}

// Order by membership before slicing so a page can straddle both groups without
// running the title index twice. The remaining keys are the existing group order.
const membership = `EXISTS(SELECT 1 FROM watchlist_items i
 WHERE i.user_id=? AND i.list_id=? AND i.subject_id=s.id AND i.removed_at IS NULL)`;

function candidatePage(db, user, listId, q, status, limit, offset) {
  const args = [];
  let where = 's.nsfw=0';
  const personal = status && status !== 'unmarked';
  if (personal) {
    where += ' AND s.id IN (SELECT subject_id FROM collections WHERE user_id=? AND status=?)';
    args.push(user, status);
  } else if (status === 'unmarked') {
    where += ' AND NOT EXISTS(SELECT 1 FROM collections WHERE user_id=? AND subject_id=s.id)';
    args.push(user);
  } else if (!q) where += ' AND s.rating_count>=100';

  const orderArgs = [user, listId];
  let order = membership + ',';
  if (personal) {
    order += '(SELECT updated_at FROM collections WHERE user_id=? AND subject_id=s.id) DESC,s.id';
    orderArgs.push(user);
  } else {
    order += (q ? 'm.match_rank,' : '') + 's.rating_count DESC,s.id';
  }
  if (q) {
    return rankedRows(db, {
      q,
      linked: curatedWorks(db, q),
      where,
      args,
      placed: false,
      limit,
      offset,
      order,
      orderArgs,
    });
  }
  const from = 'FROM subjects s WHERE ' + where;
  return {
    total: db.prepare('SELECT count(*) total ' + from).get(...args).total,
    rows: db
      .prepare(`SELECT s.rowid subject_rowid ${from} ORDER BY ${order} LIMIT ? OFFSET ?`)
      .all(...args, ...orderArgs, limit, offset),
  };
}

// One bounded cache per service, used only inside its validated read transaction.
// Cache row numbers and counts, never hydrated tiles or the caller's response.
export function candidateCache(db) {
  const pages = new Map();
  const stamp = db.prepare(
    'SELECT total_changes() local, data_version external FROM pragma_data_version',
  );
  let previous;
  return (key, load) => {
    const current = stamp.get();
    if (current.local !== previous?.local || current.external !== previous?.external) {
      pages.clear();
      previous = current;
    }
    if (pages.has(key)) return pages.get(key);
    const page = load();
    if (pages.size >= 32) pages.delete(pages.keys().next().value);
    pages.set(key, page);
    return page;
  };
}

function candidates(db, user, listId, body, cached) {
  object(body, ['page', 'limit', 'q', 'status']);
  const { page: index, limit, offset } = page(body);
  const q = search(body),
    status = body.status;
  check(status === undefined || statuses.includes(status));
  const list = active(db, user, listId);
  const load = () => candidatePage(db, user, listId, q, status, limit, offset);
  const { rows, total } = cached
    ? cached(JSON.stringify([user, listId, list.version, q, status, index, limit]), load)
    : load();
  const tile = hydrate(db);
  const get = db.prepare(
    `SELECT ${columns},${membership} AS included FROM subjects s
      LEFT JOIN collections c ON c.subject_id=s.id AND c.user_id=? WHERE s.rowid=?`,
  );
  const items = rows.map(({ subject_rowid }) => {
    const row = get.get(user, listId, user, subject_rowid);
    return { item: tile(row), inList: !!row.included };
  });
  return { page: index, limit, items, total, version: list.version };
}

export function queryWatchlists(db, user, op, listId, body, cachedCandidates) {
  switch (op) {
    case 'query':
      return overview(db, user, body, false);
    case 'memberships':
      return overview(db, user, body, true);
    case 'detail':
      return summarize(db, active(db, user, listId));
    case 'items':
      return items(db, user, listId, body, false);
    case 'pick':
      return items(db, user, listId, body, true);
    case 'candidates':
      return candidates(db, user, listId, body, cachedCandidates);
    default:
      fail(404, 'NOT_FOUND', '片单不可用。');
  }
}
