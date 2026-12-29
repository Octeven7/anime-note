// A stateful stand-in for the 1.1.2 watchlist endpoints. Synthetic data, tests only.
// It checks requests as strictly as the contract does, but it is not the real service.
const root = '/api/me/watchlists';
const STATUS = ['wish', 'doing', 'done', 'hold', 'dropped', 'unmarked'];
const words = ['日常', '治愈', '冒险', '科幻', '音乐', '校园', '悬疑', '奇幻', '热血', '美食'];

export function makeSubjects(n) {
  return Array.from({ length: n }, (_, i) => ({
    id: 'sub_' + (i + 1),
    restricted: false,
    bangumi_id: 9000 + i,
    name: 'Sample ' + (i + 1),
    name_cn: '样片' + String(i + 1).padStart(3, '0'),
    image_url: null,
    air_date: `${2010 + (i % 12)}-04-01`,
    platform: i % 5 === 4 ? '剧场版' : 'TV',
    score: i % 7 === 6 ? null : 6 + (i % 30) / 10,
    status: STATUS[i % 6],
    totalEpisodes: [12, 24, 50, null][i % 4],
    tags: [words[i % 10], words[(i * 3 + 1) % 10]],
  }));
}

export function fakeWatchlists({ subjects = makeSubjects(40), mode = 'enabled', lists = [] } = {}) {
  const calls = [];
  const state = {
    mode,
    subjects,
    hidden: new Set(),
    lists: [],
    receipts: new Map(),
    caps: { maxListsPerUser: 100, maxSubjects: 100, maxLists: 20 },
    undoSeconds: 10,
    // One-shot faults, consumed by the next write: { commit, status?, code?, details?, abort? }
    faults: [],
    receiptFaults: 0,
  };
  let serial = 0;
  const find = (id) => state.lists.find((l) => l.id === id && !l.deleted);
  const tile = (id) => {
    const s = state.subjects.find((x) => x.id === id);
    return state.hidden.has(id) ? { id, restricted: true } : s;
  };
  const visible = (l) => l.items.map(tile).filter((t) => t && !t.restricted);
  const view = (l) => {
    const seen = visible(l);
    return {
      id: l.id,
      name: l.name,
      description: l.description,
      mascot: l.mascot,
      pinned: l.pinned,
      version: l.version,
      updatedAt: new Date(l.time).toISOString(),
      total: l.items.length,
      wish: seen.filter((s) => s.status === 'wish').length,
      done: seen.filter((s) => s.status === 'done').length,
      covers: seen.slice(0, 3).map(({ id, bangumi_id, name, name_cn, image_url }) => ({
        id,
        bangumi_id,
        name,
        name_cn,
        image_url,
        restricted: false,
      })),
    };
  };
  const brief = ({ id, name, mascot, pinned, version, items }) => ({
    id,
    name,
    mascot,
    pinned,
    version,
    total: items.length,
  });
  const add = (l) => {
    const list = {
      id: 'wl_' + ++serial,
      name: '',
      description: '',
      mascot: 'soda',
      pinned: false,
      version: 1,
      time: Date.now() + serial,
      items: [],
      ...l,
    };
    state.lists.push(list);
    return list;
  };
  lists.forEach(add);
  class Refusal extends Error {
    constructor(status, code, details) {
      super('测试服务拒绝');
      Object.assign(this, { status, code, details });
    }
  }
  const need = (ok, status = 400, code = 'VALIDATION_ERROR', details) => {
    if (!ok) throw new Refusal(status, code, details);
  };
  const paged = (rows, { page = 1, limit = 24 }) => {
    need(
      Number.isInteger(page) && page > 0 && Number.isInteger(limit) && limit > 0 && limit <= 100,
    );
    return { page, limit, total: rows.length, items: rows.slice((page - 1) * limit, page * limit) };
  };
  const only = (body, keys) => need(Object.keys(body).every((k) => keys.includes(k)));
  const FILTER = ['q', 'status', 'category', 'year', 'episodes', 'tags'];
  function matches(s, f) {
    const text = [s.name, s.name_cn, ...s.tags].join(' ').toLowerCase();
    const [low, high] =
      { '1-12': [1, 12], '13-24': [13, 24], '25+': [25, Infinity] }[f.episodes] ?? [];
    return (
      (!f.q || text.includes(f.q.toLowerCase())) &&
      (!f.status || s.status === f.status) &&
      (!f.category || s.platform === f.category) &&
      (!f.year || Number(s.air_date.slice(0, 4)) === f.year) &&
      (!f.episodes ||
        (s.platform !== '剧场版' && s.totalEpisodes >= low && s.totalEpisodes <= high)) &&
      (f.tags ?? []).every((t) => s.tags.includes(t))
    );
  }
  function filtered(l, f) {
    const any = FILTER.some((k) => (Array.isArray(f[k]) ? f[k].length : f[k]));
    return l.items.map(tile).filter((t) => (t.restricted ? !any : matches(t, f)));
  }
  function write(op, body, work) {
    need(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f-]{17}$/.test(body.requestId ?? ''));
    const print = JSON.stringify([op, body]);
    const old = state.receipts.get(body.requestId);
    if (old) {
      need(old.print === print, 409, 'WL_REQUEST_REUSED');
      return { ...old.result, replayed: true };
    }
    need(state.mode === 'enabled', 403, 'WL_READ_ONLY');
    const backup = structuredClone(state.lists);
    try {
      const { affected, undo } = work();
      const result = {
        requestId: body.requestId,
        replayed: false,
        affected,
        undoUntil: undo ? new Date(Date.now() + state.undoSeconds * 1000).toISOString() : null,
        undoSecondsLeft: undo ? state.undoSeconds : 0,
      };
      state.receipts.set(body.requestId, { print, result, undo, at: Date.now() });
      return result;
    } catch (e) {
      state.lists = backup;
      throw e;
    }
  }
  const row = (l, more = {}) => ({
    listId: l.id,
    version: l.version,
    deleted: false,
    added: 0,
    removed: 0,
    skipped: 0,
    ...more,
  });
  const taken = (name, but) =>
    state.lists.some((l) => !l.deleted && l !== but && l.name.toLowerCase() === name.toLowerCase());
  const current = (id, version) => {
    const l = find(id);
    need(l, 404, 'NOT_FOUND');
    need(l.version === version, 409, 'WL_STALE', { listIds: [id] });
    return l;
  };
  const touch = (l) => {
    l.version++;
    l.time = Date.now() + ++serial;
  };
  const usable = (ids) => {
    const bad = ids.filter((id) => !tile(id) || tile(id).restricted);
    need(!bad.length, 409, 'WL_SUBJECT_UNAVAILABLE', { subjectIds: bad });
  };
  function answer(method, path, body) {
    const parts = path.slice(root.length).split('/').filter(Boolean);
    const [first, second] = parts;
    if (first === 'capabilities')
      return {
        contract: 1,
        revision: '1.1.2',
        mode: state.mode,
        canExport: true,
        canRestore: state.mode === 'enabled',
        maxMembersPerUser: 20000,
        maxArchiveBytes: 16777216,
        undoSeconds: state.undoSeconds,
        receiptHours: 24,
        ...state.caps,
      };
    if (first === 'receipts') {
      const r = state.receipts.get(body.requestId);
      need(r, 404, 'WL_RECEIPT_UNKNOWN');
      const left = r.undo
        ? Math.max(0, Math.floor(state.undoSeconds - (Date.now() - r.at) / 1000))
        : 0;
      return { ...r.result, replayed: true, undoSecondsLeft: left };
    }
    need(state.mode !== 'off', 403, 'FEATURE_DISABLED');
    if (first === 'query') {
      only(body, ['q', 'sort', 'page', 'limit']);
      const rows = state.lists
        .filter((l) => !l.deleted && (l.name + ' ' + l.description).includes(body.q ?? ''))
        .sort(
          (a, b) =>
            b.pinned - a.pinned ||
            (body.sort === 'size'
              ? b.items.length - a.items.length
              : body.sort === 'name'
                ? a.name.localeCompare(b.name, 'zh')
                : b.time - a.time),
        );
      return paged(rows.map(view), body);
    }
    if (first === 'memberships') {
      only(body, ['subjectIds', 'q', 'page', 'limit']);
      need(body.subjectIds.length > 0 && body.subjectIds.length <= state.caps.maxSubjects);
      const rows = state.lists
        .filter((l) => !l.deleted)
        .map((l) => ({
          list: brief(l),
          included: body.subjectIds.filter((id) => l.items.includes(id)),
        }));
      return paged(rows, body);
    }
    if (!first)
      return write('create', body, () => {
        only(body, ['requestId', 'name', 'description', 'mascot', 'pinned', 'subjectIds']);
        need(body.name.trim() && [...body.name].length <= 24);
        need(!taken(body.name), 409, 'WL_NAME_EXISTS');
        const live = state.lists.filter((l) => !l.deleted).length,
          limit = state.caps.maxListsPerUser;
        need(live < limit, 409, 'WL_LIMIT_REACHED', { kind: 'lists', limit });
        const { requestId: _, subjectIds = [], ...rest } = body;
        usable(subjectIds);
        const l = add({ ...rest, items: subjectIds });
        return { affected: [row(l, { added: subjectIds.length })] };
      });
    if (first === 'changes')
      return write('changes', body, () => {
        need(body.changes.length > 0 && body.changes.length <= state.caps.maxLists);
        const affected = body.changes.map((c) => {
          only(c, ['listId', 'expectedVersion', 'add', 'remove']);
          const l = current(c.listId, c.expectedVersion);
          const plus = c.add ?? [],
            minus = c.remove ?? [];
          need(plus.length + minus.length > 0 && !plus.some((id) => minus.includes(id)));
          usable(plus);
          const fresh = plus.filter((id) => !l.items.includes(id)),
            gone = minus.filter((id) => l.items.includes(id));
          const before = l.items;
          l.items = [...fresh, ...l.items.filter((id) => !gone.includes(id))];
          if (fresh.length || gone.length) touch(l);
          return {
            before,
            version: l.version,
            row: row(l, {
              added: fresh.length,
              removed: gone.length,
              skipped: plus.length + minus.length - fresh.length - gone.length,
            }),
          };
        });
        return { affected: affected.map((a) => a.row), undo: affected };
      });
    if (first === 'undo')
      return write('undo', body, () => {
        const r = state.receipts.get(body.originalRequestId);
        need(r?.undo && Date.now() - r.at < state.undoSeconds * 1000, 410, 'WL_UNDO_EXPIRED');
        const affected = r.undo.map(({ before, version, row: { listId } }) => {
          const l = state.lists.find((x) => x.id === listId);
          need(l.version === version, 409, 'WL_STALE');
          if (l.deleted) need(!taken(l.name, l), 409, 'WL_NAME_EXISTS');
          l.deleted = false;
          l.items = before;
          touch(l);
          return row(l);
        });
        r.undo = null;
        return { affected };
      });
    if (method === 'PATCH')
      return write('edit' + first, body, () => {
        only(body.patch, ['name', 'description', 'mascot', 'pinned']);
        need(Object.keys(body.patch).length);
        const l = current(first, body.expectedVersion);
        if (body.patch.name) need(!taken(body.patch.name, l), 409, 'WL_NAME_EXISTS');
        Object.assign(l, body.patch);
        touch(l);
        return { affected: [row(l)] };
      });
    if (method === 'DELETE')
      return write('delete' + first, body, () => {
        const l = current(first, body.expectedVersion);
        l.deleted = true;
        touch(l);
        const undo = [{ before: l.items, version: l.version, row: { listId: l.id } }];
        return { affected: [row(l, { deleted: true })], undo };
      });
    const l = find(first);
    need(l, 404, 'NOT_FOUND');
    if (!second) return view(l);
    if (second === 'items') {
      only(body, [...FILTER, 'sort', 'page', 'limit']);
      const rows = filtered(l, body);
      if (body.sort === 'score') rows.sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
      if (body.sort === 'date')
        rows.sort((a, b) => (b.air_date ?? '').localeCompare(a.air_date ?? ''));
      if (body.sort === 'name')
        rows.sort((a, b) => (a.name_cn ?? '').localeCompare(b.name_cn ?? ''));
      const seen = visible(l);
      const count = new Map();
      seen.forEach((s) => s.tags.forEach((t) => count.set(t, (count.get(t) ?? 0) + 1)));
      return {
        ...paged(rows, body),
        list: view(l),
        statusCounts: Object.fromEntries(
          STATUS.map((k) => [k, seen.filter((s) => s.status === k).length]),
        ),
        facets: {
          categories: [...new Set(seen.map((s) => s.platform))],
          years: [...new Set(seen.map((s) => Number(s.air_date.slice(0, 4))))],
          tags: [...count].sort((a, b) => b[1] - a[1]).map(([tag, n]) => ({ tag, count: n })),
        },
      };
    }
    if (second === 'pick') {
      only(body, FILTER);
      const rows = filtered(l, body).filter((t) => !t.restricted);
      return { item: rows.at(-1) ?? null, eligible: rows.length, version: l.version };
    }
    if (second === 'candidates') {
      only(body, ['q', 'status', 'page', 'limit']);
      const rows = state.subjects
        .filter((s) => !state.hidden.has(s.id) && matches(s, body))
        .map((item) => ({ item, inList: l.items.includes(item.id) }))
        .sort((a, b) => a.inList - b.inList);
      return { ...paged(rows, body), version: l.version };
    }
    throw new Refusal(404, 'NOT_FOUND');
  }
  /** Install on a Playwright context. Everything else continues to the real test server. */
  async function install(context, { expectUser } = {}) {
    await context.route(
      (url) => url.pathname === root || url.pathname.startsWith(root + '/'),
      async (route) => {
        const req = route.request(),
          method = req.method(),
          path = new URL(req.url()).pathname,
          body = req.postData() ? req.postDataJSON() : {};
        const user = req.headers()['x-expected-user-id'] ?? null;
        calls.push({ method, path: path.slice(root.length), body, user });
        const reply = (status, data) =>
          route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
        const isWrite =
          ['PATCH', 'DELETE'].includes(method) ||
          /^\/?(changes|undo)?$/.test(path.slice(root.length));
        try {
          if (expectUser !== undefined && user !== expectUser())
            throw new Refusal(409, 'ACCOUNT_CHANGED');
          if (path.endsWith('/receipts') && state.receiptFaults > 0) {
            state.receiptFaults--;
            return await route.abort('connectionreset');
          }
          const fault = isWrite && state.faults.length ? state.faults.shift() : null;
          if (fault?.wait) await fault.wait;
          if (fault && !fault.commit && fault.code)
            throw new Refusal(fault.status, fault.code, fault.details);
          if (fault && !fault.commit && fault.abort) return await route.abort('connectionreset');
          const data = answer(method, path, body);
          if (fault?.abort) return await route.abort('connectionreset');
          return await reply(path === root ? 201 : 200, data);
        } catch (e) {
          if (!(e instanceof Refusal)) throw e;
          return reply(e.status, {
            error: e.message,
            code: e.code,
            ...(e.details ? { details: e.details } : {}),
          });
        }
      },
    );
  }
  const list = (name) => state.lists.find((l) => l.name === name && !l.deleted);
  const sent = (suffix) => calls.filter((c) => c.path === suffix);
  return { state, calls, install, add, list, sent, touch };
}
