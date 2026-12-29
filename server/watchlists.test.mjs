import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUIDv7 as randomUUID } from 'node:crypto';
import { openDatabase, migrateWatchlists } from './database.mjs';
import { storeBundle } from './catalog.mjs';
import { watchlistService, watchlistRoute } from './watchlists.mjs';
import { createApp } from './app.mjs';
import { createAdminAccount } from './auth.mjs';
import { deleteAccount } from './community.mjs';
import { exportPersonal } from './backup.mjs';
import { listenLoopback } from '../tests/loopback.mjs';

const root = '/api/me/watchlists',
  file = '/api/me/backup/watchlists';
const policy = { perMinute: 200, globalPerMinute: 1000, maxBytes: 128 * 1024 * 1024 };
const options = { mode: 'enabled', policy };
const owner = 'local-user';
const newList = (name, subjectIds = []) => ({
  requestId: randomUUID(),
  name,
  subjectIds,
  mascot: 'soda',
});
function work(db, id) {
  return storeBundle(db, {
    subject: {
      id,
      type: 2,
      name: '动画' + id,
      date: '2020-01-01',
      platform: 'TV',
      tags: ['日常'],
      rating: { score: 7, total: 5 },
    },
    episodes: [{ id: id + 10000, type: 0, sort: 1 }],
    persons: [],
    characters: [],
  });
}
function fixture(t) {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const a = work(db, 303),
    b = work(db, 304),
    c = work(db, 305);
  db.exec("INSERT INTO users(id,display_name,created_at) VALUES('other','other','now')");
  migrateWatchlists(db);
  let time = Date.now();
  const now = () => time;
  const service = watchlistService(db, { ...options, now });
  const as =
    (userId, instance = service, sessionId = 'session') =>
    (method, path, body) =>
      instance.handle({ userId, sessionId }, watchlistRoute(method, path), body);
  const call = as(owner);
  const add = (name, subjects) => call('POST', root, newList(name, subjects)).affected[0].listId;
  const view = (id) => call('POST', root + '/' + id + '/items', {}).items.map((r) => r.id);
  const undo = (req) =>
    call('POST', root + '/undo', { requestId: randomUUID(), originalRequestId: req.requestId });
  return {
    db,
    a,
    b,
    c,
    service,
    as,
    call,
    add,
    view,
    undo,
    now,
    tick: (n) => {
      time += n;
    },
  };
}
test('默认关闭且启动不升级 v36，缺预算、关停和隐私封锁均拒绝新写', (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  for (const config of [undefined, options]) {
    const s = watchlistService(db, config);
    assert.equal(
      s.handle({ userId: owner }, watchlistRoute('GET', root + '/capabilities')).mode,
      'off',
    );
  }
  assert.equal(db.prepare('select max(version) v from schema_migrations').get().v, 36);
  migrateWatchlists(db);
  for (const config of [{ mode: 'enabled' }, { ...options, sealed: true }, { mode: 'readOnly' }]) {
    const service = watchlistService(db, config);
    assert.throws(
      () => service.handle({ userId: owner }, watchlistRoute('POST', root), newList('test')),
      (e) => [403, 409].includes(e.status),
    );
  }
  assert.equal(db.prepare('SELECT count(*) n FROM watchlists').get().n, 0);
});
test('同名与归属隔离，跨账号混批失败无部分写入，不改变追番及旧个人记录', (t) => {
  const { db, a, b, as, add, call, view } = fixture(t);
  const old = exportPersonal(db, owner).data;
  const id = add(' Ａ ', [a]);
  assert.throws(() => add('a'), { code: 'WL_NAME_EXISTS' });
  const other = as('other')('POST', root, newList('a', [a])).affected[0].listId;
  assert.throws(() => call('GET', root + '/' + other), { status: 404 });
  const requestId = randomUUID();
  assert.throws(
    () =>
      call('POST', root + '/changes', {
        requestId,
        changes: [
          { listId: id, expectedVersion: 1, add: [b] },
          { listId: other, expectedVersion: 1, remove: [a] },
        ],
      }),
    { status: 404 },
  );
  assert.deepEqual(view(id), [a]);
  assert.equal(call('GET', root + '/' + id).version, 1);
  assert.throws(() => call('POST', root + '/receipts', { requestId }), {
    code: 'WL_RECEIPT_UNKNOWN',
  });
  assert.deepEqual(exportPersonal(db, owner).data, old);
});
test('多单回执重放、顺序恢复、版本保护及撤销不能重复消费', (t) => {
  const { a, b, c, call, as, add, view, tick, undo } = fixture(t);
  const x = add('单一', [a, b]),
    y = add('单二', [b]);
  const body = {
    requestId: randomUUID(),
    changes: [
      { listId: x, add: [c, b], remove: [a], expectedVersion: 1 },
      { listId: y, add: [a, c], expectedVersion: 1 },
    ],
  };
  const first = call('POST', root + '/changes', body);
  assert.equal(first.affected[0].skipped, 1);
  assert.deepEqual(view(x), [c, b]);
  assert.deepEqual(view(y), [a, c, b]);
  tick(3000);
  const again = call('POST', root + '/changes', {
    changes: body.changes,
    requestId: body.requestId,
  });
  assert.equal(again.replayed, true);
  assert.equal(again.undoSecondsLeft, 7);
  assert.throws(
    () => call('POST', root + '/changes', { ...body, changes: body.changes.slice(1) }),
    { code: 'WL_REQUEST_REUSED' },
  );
  assert.throws(() => as('other')('POST', root + '/receipts', { requestId: first.requestId }), {
    status: 404,
  });
  undo(first);
  assert.deepEqual(view(x), [a, b]);
  assert.deepEqual(view(y), [b]);
  assert.throws(() => undo(first), { code: 'WL_UNDO_EXPIRED' });
  assert.equal(call('POST', root + '/receipts', { requestId: first.requestId }).undoSecondsLeft, 0);
  const next = call('POST', root + '/changes', {
    requestId: randomUUID(),
    changes: [{ listId: x, remove: [a], expectedVersion: 3 }],
  });
  call('PATCH', root + '/' + x, {
    requestId: randomUUID(),
    expectedVersion: 4,
    patch: { pinned: true },
  });
  assert.throws(() => undo(next), { code: 'WL_STALE' });
  assert.deepEqual(view(x), [b]);
});
test('删单同名冲突可在期限内重试，过期精确失效，清理不删除新关联', (t) => {
  const { a, db, call, add, tick, undo, service } = fixture(t);
  const x = add('原名', [a]);
  const drop = () =>
    call('DELETE', root + '/' + x, { requestId: randomUUID(), expectedVersion: 1 });
  const first = drop(),
    other = add('原名', [a]);
  assert.throws(() => undo(first), { code: 'WL_NAME_EXISTS' });
  call('PATCH', root + '/' + other, {
    requestId: randomUUID(),
    expectedVersion: 1,
    patch: { name: '新名' },
  });
  tick(9999);
  undo(first);
  const del = call('DELETE', root + '/' + x, { requestId: randomUUID(), expectedVersion: 3 });
  tick(10000);
  assert.throws(() => undo(del), { code: 'WL_UNDO_EXPIRED' });
  service.cleanup();
  assert.equal(db.prepare('select count(*) n from watchlist_items').get().n, 1);
  assert.equal(call('GET', root + '/' + other).total, 1);
  tick(86400000);
  assert.throws(() => call('POST', root + '/receipts', { requestId: first.requestId }), {
    code: 'WL_RECEIPT_UNKNOWN',
  });
  service.cleanup();
  assert.equal(db.prepare('select count(*) n from watchlist_requests').get().n, 0);
});
test('失效回执不能被当作新建，重启或只读仍可核对已提交的结果', (t) => {
  const { as, db, call, tick, now, service } = fixture(t);
  const body = newList('old'),
    first = call('POST', root, body);
  const readonly = as(owner, watchlistService(db, { mode: 'readOnly', now }));
  assert.equal(readonly('POST', root, body).replayed, true);
  const off = as(owner, watchlistService(db, { now }));
  assert.equal(off('POST', root + '/receipts', { requestId: body.requestId }).replayed, true);
  assert.throws(() => off('POST', root, newList('new')), { code: 'WL_READ_ONLY' });
  const id = first.affected[0].listId;
  call('PATCH', root + '/' + id, {
    requestId: randomUUID(),
    expectedVersion: 1,
    patch: { name: 'new' },
  });
  tick(3600000);
  assert.equal(call('POST', root, body).replayed, true);
  assert.throws(() => call('POST', root, newList('超时请求')), { code: 'WL_RECEIPT_UNKNOWN' });
  tick(82800000);
  assert.throws(() => call('POST', root, body), { code: 'WL_RECEIPT_UNKNOWN' });
  service.cleanup();
  assert.equal(db.prepare('select count(*) n from watchlist_requests').get().n, 0);
  assert.throws(() => call('POST', root, body), { code: 'WL_RECEIPT_UNKNOWN' });
  assert.equal(call('POST', root + '/query', {}).total, 1);
});
test('同版本第二次写失败，重复成员不改版本，按账号限流时仍能查本人回执', (t) => {
  const { a, db, call, as, add, now } = fixture(t);
  const x = add('并发', [a]);
  const d = call('POST', root + '/changes', {
    requestId: randomUUID(),
    changes: [{ listId: x, add: [a], expectedVersion: 1 }],
  });
  assert.equal(d.affected[0].version, 1);
  assert.equal(d.undoUntil, null);
  call('PATCH', root + '/' + x, {
    requestId: randomUUID(),
    expectedVersion: 1,
    patch: { name: '新名' },
  });
  assert.throws(
    () => call('DELETE', root + '/' + x, { requestId: randomUUID(), expectedVersion: 1 }),
    { code: 'WL_STALE' },
  );
  const limited = as(
    owner,
    watchlistService(db, { ...options, now, policy: { ...policy, perMinute: 1 } }),
  );
  assert.throws(() => limited('POST', root, newList('a')), { status: 429 });
  assert.equal(limited('POST', root + '/receipts', { requestId: d.requestId }).replayed, true);
  const full = as(
    owner,
    watchlistService(db, { ...options, now, policy: { ...policy, maxBytes: 1 } }),
  );
  assert.throws(() => full('POST', root, newList('a')), { code: 'WL_STORAGE_UNAVAILABLE' });
});
test('候选同词只查一次标题，重复翻页不重排，权限、账号、版本与书架变化仍实时生效', (t) => {
  const { a, b, c, db, service, as, call, add } = fixture(t);
  const id = add('候选', [b]);
  const other = add('另一张', [a, c]);
  const path = (list) => root + '/' + list + '/candidates';
  const search = (params = {}, list = id) => call('POST', path(list), { q: '动画', ...params });
  const prepare = db.prepare.bind(db);
  let ranks = 0;
  t.mock.method(db, 'prepare', (sql) => {
    if (sql.includes('catalog_title_score(')) ranks++;
    return prepare(sql);
  });
  const page = search({ limit: 2 });
  assert.equal(page.total, 3);
  assert.ok(page.items.every((r) => !r.inList));
  assert.equal(ranks, 1);
  const second = search({ limit: 2, page: 2 });
  assert.deepEqual(second.items.map((r) => [r.item.id, r.inList]), [[b, true]]);
  assert.equal(ranks, 2);
  page.items.length = 0;
  assert.equal(search({ limit: 2 }).items.length, 2);
  assert.equal(ranks, 2);
  assert.throws(() => as('other')('POST', path(id), { q: '动画', limit: 2 }), { code: 'NOT_FOUND' });
  let checked = false;
  assert.throws(() =>
    service.handle(
      { userId: owner },
      watchlistRoute('POST', path(id)),
      { q: '动画', limit: 2 },
      () => {
        checked = true;
        throw new Error('session expired');
      },
    ),
  );
  assert.equal(checked, true);
  assert.equal(search({}, other).items[0].item.id, b);
  assert.equal(search({ q: '动画303' }).items[0].item.id, a);
  assert.equal(search({ page: 10 }).total, 3);
  assert.equal(search({ status: 'wish' }).total, 0);
  db.prepare("INSERT INTO collections VALUES(?,?,'wish','2026-01-01')").run(owner, a);
  assert.equal(search({ status: 'wish' }).items[0].item.id, a);
  assert.equal(search({ status: 'unmarked' }).total, 2);
  assert.equal(search({ q: '', status: 'wish' }).items[0].item.id, a);
  assert.equal(search({ q: '' }).total, 0);
  call('POST', root + '/changes', {
    requestId: randomUUID(),
    changes: [{ listId: id, expectedVersion: 1, add: [a] }],
  });
  const updated = search({ limit: 2 });
  assert.equal(updated.version, 2);
  assert.equal(updated.items[0].item.id, c);
  assert.ok(updated.items[1].inList);
  db.prepare('UPDATE subjects SET nsfw=1 WHERE id=?').run(c);
  assert.equal(search({ limit: 2 }).total, 2);
});

test('候选翻页缓存在其他连接提交后失效', (t) => {
  const { a, b, db, add } = fixture(t);
  const id = add('跨连接', [a]);
  const dir = mkdtempSync(join(tmpdir(), 'wl-page-'));
  const file = join(dir, 'test.sqlite');
  db.prepare('VACUUM INTO ?').run(file);
  const reader = openDatabase(file, { allowWatchlists: true });
  t.after(() => reader.close());
  const writer = new DatabaseSync(file);
  t.after(() => writer.close());
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const service = watchlistService(reader, { mode: 'readOnly' });
  const route = watchlistRoute('POST', root + '/' + id + '/candidates');
  const read = () => service.handle({ userId: owner }, route, { q: '动画' });
  assert.equal(read().total, 3);
  writer.exec('BEGIN');
  writer.prepare('UPDATE subjects SET nsfw=1 WHERE id=?').run(b);
  assert.equal(read().total, 3);
  writer.exec('COMMIT');
  assert.equal(read().total, 2);
  assert.ok(read().items.every((r) => r.item.id !== b));
});

test('过滤、随机、分页、候选优先未收录，受限作品不出现在封面与条件中', (t) => {
  const { a, b, c, db, call, add } = fixture(t);
  const x = add('筛选', [a, b]);
  db.prepare("INSERT INTO collections VALUES(?,?,'wish','2026-01-01')").run(owner, a);
  db.prepare("INSERT INTO collections VALUES(?,?,'wish','2025-01-01')").run(owner, c);
  const url = root + '/' + x;
  const filter = {
    year: 2020,
    category: 'TV',
    episodes: '1-12',
    tags: ['日常'],
    status: 'wish',
    q: '动画',
  };
  const result = call('POST', url + '/items', filter);
  assert.equal(result.total, 1);
  assert.equal(result.items[0].id, a);
  assert.equal(call('POST', url + '/pick', filter).item.id, a);
  assert.equal(call('POST', url + '/pick', { year: 1999 }).item, null);
  const candidates = call('POST', url + '/candidates', { q: '动画', status: 'wish', limit: 1 });
  assert.equal(candidates.items[0].item.id, c);
  assert.equal(candidates.total, 2);
  assert.equal(
    call('POST', url + '/candidates', { q: '动画', status: 'wish', limit: 1, page: 2 }).items[0]
      .item.id,
    a,
  );
  assert.deepEqual(call('POST', root + '/memberships', { subjectIds: [a, c] }).items[0].included, [
    a,
  ]);
  db.prepare('UPDATE subjects SET nsfw=1 WHERE id=?').run(b);
  assert.deepEqual(call('POST', url + '/items', {}).items[1], { id: b, restricted: true });
  assert.equal(call('POST', url + '/pick', {}).eligible, 1);
  assert.equal(call('GET', url).covers.length, 1);
  assert.throws(() => add('受限', [b]), { code: 'WL_SUBJECT_UNAVAILABLE' });
});
test('写回执时遇到 SQLite 满盘，两个片单和原有回执都回滚到写前状态', (t) => {
  const { db, call, add, view, a, b } = fixture(t);
  const x = add('甲', [a]),
    y = add('乙', [b]);
  db.exec(`CREATE TABLE probe(body BLOB);
 CREATE TRIGGER fill BEFORE INSERT ON watchlist_requests BEGIN
 INSERT INTO probe VALUES(zeroblob(1048576)); END;`);
  db.exec('PRAGMA max_page_count=' + (db.prepare('PRAGMA page_count').get().page_count + 8));
  const req = {
    requestId: randomUUID(),
    changes: [
      { listId: x, expectedVersion: 1, remove: [a] },
      { listId: y, expectedVersion: 1, add: [a] },
    ],
  };
  const before = db.prepare('SELECT * FROM watchlist_requests').all();
  assert.throws(() => call('POST', root + '/changes', req), {
    code: 'WL_STORAGE_UNAVAILABLE',
    status: 503,
  });
  assert.equal(db.isTransaction, false);
  assert.deepEqual(db.prepare('SELECT * FROM watchlist_requests').all(), before);
  assert.deepEqual(view(x), [a]);
  assert.deepEqual(view(y), [b]);
  for (const id of [x, y]) assert.equal(call('GET', root + '/' + id).version, 1);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});
test('撤销删单重新校验成员权限，拒绝后保留原撤销窗口', (t) => {
  const { db, add, call, a, undo } = fixture(t);
  const id = add('权限', [a]);
  const drop = call('DELETE', root + '/' + id, { requestId: randomUUID(), expectedVersion: 1 });
  db.prepare('UPDATE subjects SET nsfw=1 WHERE id=?').run(a);
  assert.throws(() => undo(drop), { code: 'WL_SUBJECT_UNAVAILABLE' });
  assert.throws(() => call('GET', root + '/' + id), { status: 404 });
  db.prepare('UPDATE subjects SET nsfw=0 WHERE id=?').run(a);
  undo(drop);
  assert.equal(call('GET', root + '/' + id).total, 1);
});
test('独立库恢复仅按外站编号重映射，既有同步队列逐行不变', (t) => {
  const { call, add, a, b } = fixture(t);
  add('换库', [b, a]);
  const backup = call('GET', file);
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  db.exec(`INSERT INTO subjects(id,bangumi_id,name,search_text,updated_at) VALUES
 ('first',303,'同名','x','now'),('second',304,'同名','x','now'),('third',305,'同名','x','now');
 INSERT INTO bangumi_connections(user_id,bangumi_id,username,credentials,expires_at) VALUES ('local-user',1,'sample','dummy',0);
 INSERT INTO restore_sync(user_id,subject_id,batch,target,payload,result) VALUES
 ('local-user','first','a',1,'{}',NULL),('local-user','second','b',2,'{}','failed'),('local-user','third','c',3,'{}','ok');`);
  const queue = () => db.prepare('SELECT * FROM restore_sync ORDER BY subject_id').all();
  const before = queue();
  migrateWatchlists(db);
  const service = watchlistService(db, options);
  const run = (path, data) => service.handle({ userId: owner }, watchlistRoute('POST', path), data);
  const preview = run(file + '/preview', { dryRun: true, scope: 'watchlists', backup });
  const result = run(file + '/confirm', {
    dryRun: false,
    scope: 'watchlists',
    backup,
    token: preview.token,
    requestId: randomUUID(),
    choices: [],
  });
  assert.equal(result.created, 1);
  const id = run(root + '/query', {}).items[0].id;
  assert.deepEqual(
    run(root + '/' + id + '/items', {}).items.map((s) => s.id),
    ['second', 'first'],
  );
  assert.deepEqual(queue(), before);
});
test('仅片单跨账号恢复，缺失须重新预检，禁止跨会话替换，确认重试不外发', (t) => {
  const { a, b, db, call, add, as } = fixture(t);
  const id = add('跨库', [a, b]);
  add('空单');
  const backup = call('GET', file);
  assert.equal(backup.data.subjects.length, 2);
  const original = exportPersonal(db, 'other').data;
  const target = as('other');
  const run = (payload, method = target) =>
    method('POST', file + (payload.dryRun ? '/preview' : '/confirm'), payload);
  const plan = { dryRun: true, scope: 'watchlists', backup };
  const first = run(plan);
  assert.equal(first.ownerDiffers, true);
  const body = { ...plan, dryRun: false, requestId: randomUUID(), choices: [], token: first.token };
  assert.throws(() => run(body, as('other', undefined, 'different')), { code: 'WL_PLAN_STALE' });
  const result = run(body);
  assert.equal(result.created, 2);
  assert.equal(result.membersAdded, 2);
  assert.equal(result.pending, 0);
  assert.equal(run(body).replayed, true);
  assert.equal(run(plan).unchanged, 2);
  assert.deepEqual(exportPersonal(db, 'other').data, original);
  assert.equal(db.prepare('SELECT count(*) n FROM restore_sync').get().n, 0);
  const changed = structuredClone(backup);
  changed.data.subjects[0].bangumi_id = 999;
  const missing = run({ ...plan, backup: changed });
  assert.equal(missing.token, null);
  assert.equal(missing.canConfirm, false);
  assert.throws(() => run({ ...plan, backup: changed, skipMissing: [888] }), {
    code: 'WL_PLAN_STALE',
  });
  const skipped = run({ ...plan, backup: changed, skipMissing: [999] });
  assert.equal(skipped.canConfirm, true);
  const save = {
    ...body,
    requestId: randomUUID(),
    backup: changed,
    token: skipped.token,
    skipMissing: [999],
    choices: [{ sourceId: id, action: 'copy', name: '副本' }],
  };
  assert.throws(() => run({ ...save, skipMissing: [] }), { code: 'WL_PLAN_STALE' });
  const summary = run(save);
  assert.equal(summary.copied, 1);
  assert.equal(summary.membersSkipped, 1);
  assert.equal(target('POST', root + '/query', {}).total, 3);
});
test('导入严格拒绝混入个人数据、断链、预检后并发变化和超时', (t) => {
  const { a, add, call, tick } = fixture(t);
  add('测试', [a]);
  const backup = call('GET', file);
  const preview = { backup, scope: 'watchlists', dryRun: true };
  const plan = call('POST', file + '/preview', preview);
  const confirm = {
    ...preview,
    dryRun: false,
    choices: [],
    token: plan.token,
    requestId: randomUUID(),
  };
  for (const data of [
    { ...backup.data, notes: [] },
    { ...backup.data, subjects: [] },
  ]) {
    assert.throws(() =>
      call('POST', file + '/preview', { ...preview, backup: { ...backup, data } }),
    );
  }
  add('后来创建');
  assert.throws(() => call('POST', file + '/confirm', confirm), { code: 'WL_PLAN_STALE' });
  const fresh = call('POST', file + '/preview', preview);
  tick(900000);
  assert.throws(() => call('POST', file + '/confirm', { ...confirm, token: fresh.token }), {
    code: 'WL_PLAN_STALE',
  });
});
test('真实 HTTP 按当前会话和预期账号隔离，即使管理员也不能访问其他片单', async (t) => {
  const db = openDatabase(':memory:');
  migrateWatchlists(db);
  const kdfOptions = { N: 1024, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
  const password = 'test-only-password-1234';
  const server = await listenLoopback((port) =>
    createApp({
      db,
      client: {},
      releaseNotes: [],
      watchlistOptions: options,
      authOptions: { kdfOptions },
      config: {
        mode: 'invite',
        appOrigin: 'http://127.0.0.1:' + port,
        allowInsecureLoopback: true,
      },
    }),
  );
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    db.close();
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function request(path, method = 'GET', data, actor = {}, expected = actor.id) {
    const res = await fetch(origin + path, {
      method,
      headers: {
        Origin: origin,
        'Content-Type': 'application/json',
        ...(actor.cookie ? { Cookie: actor.cookie } : {}),
        ...(expected ? { 'X-Expected-User-Id': expected } : {}),
      },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    return {
      status: res.status,
      body: await res.json(),
      cookie: res.headers.get('set-cookie')?.split(';')[0],
      cache: res.headers.get('cache-control'),
    };
  }
  async function login(username) {
    await createAdminAccount(db, { username, displayName: username, password, kdfOptions });
    const r = await request('/api/auth/login', 'POST', { username, password });
    assert.equal(r.status, 200);
    return { id: r.body.user.id, cookie: r.cookie };
  }
  const a = await login('owner_alpha'),
    b = await login('owner_beta');
  assert.equal((await request(root + '/capabilities')).status, 401);
  assert.equal((await request(root + '/capabilities', 'GET', undefined, a, null)).status, 400);
  assert.equal((await request(root + '/capabilities', 'GET', undefined, a)).body.mode, 'enabled');
  assert.equal(
    (await request(root, 'POST', newList('错号'), a, b.id)).body.code,
    'ACCOUNT_CHANGED',
  );
  const payload = newList('private-list-title');
  const saved = await request(root, 'POST', payload, a);
  assert.equal(saved.status, 201);
  assert.equal(saved.cache, 'no-store');
  const url = root + '/' + saved.body.affected[0].listId;
  assert.equal((await request(url, 'GET', undefined, b)).status, 404);
  assert.equal(
    (await request(root + '/receipts', 'POST', { requestId: payload.requestId }, b)).status,
    404,
  );
  assert.equal(
    (await request(url, 'DELETE', { requestId: randomUUID(), expectedVersion: 1 }, b)).status,
    404,
  );
  assert.equal(
    (await request(root + '/query', 'POST', { q: 'private-list-title' }, a)).body.total,
    1,
  );
  assert.equal((await request(root + '/query', 'POST', {}, b)).body.total, 0);
  assert.equal(
    (await request(root, 'POST', newList('private-list-title'), a)).body.code,
    'WL_NAME_EXISTS',
  );
  assert.equal((await request(root, 'POST', newList('private-list-title'), b)).status, 201);
  assert.equal(
    JSON.stringify(db.prepare('SELECT * FROM operations').all()).includes('private-list-title'),
    false,
  );
  deleteAccount(db, a.id);
  assert.equal(
    db.prepare('SELECT count(*) n FROM watchlist_requests WHERE user_id=?').get(a.id).n,
    0,
  );
  assert.equal((await request(root + '/query', 'POST', {}, b)).body.total, 1);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});
