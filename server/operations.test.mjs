import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from './database.mjs';
import { storeBundle } from './catalog.mjs';
import { createNote, publishNote, saveDraft, getNote } from './personal.mjs';
import { addReply, impressionReplies } from './community.mjs';
import { readFileSync, readdirSync } from 'node:fs';
import { monitor, restrict, routeTemplates } from './operations.mjs';
import { crashReport, operationCodes } from './operation-codes.mjs';
import { isExplained, operations } from '../src/lib/adminFailures.ts';
import { BangumiClient } from './bangumi.mjs';
import { createApp } from './app.mjs';
import { createAdminAccount } from './auth.mjs';
import { loadRuntimeConfig } from './config.mjs';

test('目录失败优先显示长期重试，后台不暴露上游错误原文', (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const add = db.prepare('INSERT INTO detail_failures VALUES(?,?,?,?)');
  for (let i = 1; i <= 6; i++) add.run(i, i, 'private detail', i === 6 ? 100 : 1);
  const errors = monitor(db).dashboard(0, 0).catalogErrors;
  assert.deepEqual(
    errors.map((x) => x.subject),
    [6, 1, 2, 3, 4],
  );
  assert.doesNotMatch(JSON.stringify(errors), /private detail/);
});

test('审核只读当前公开版本，撤回不改私密草稿，旧版本不能重复处理', (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const user = 'author';
  db.prepare('INSERT INTO users(id,display_name,created_at) VALUES(?,?,?)').run(
    user,
    '作者',
    new Date().toISOString(),
  );
  const subjectId = storeBundle(db, {
    subject: { id: 1, type: 2, name: '测试' },
    episodes: [],
    characters: [],
    persons: [],
  });
  const panel = monitor(db);
  const make = (visibility, body) => {
    const n = createNote(db, user, { subjectId, scope: 'overall', visibility, body });
    return publishNote(
      db,
      user,
      n.id,
      { expectedVersion: n.version, spoiler: false, score: 8 },
      { allowFollowers: true },
    );
  };
  make('private', '绝密内容');
  make('followers', '仅限关注者');
  const note = make('public', '公开总评');
  saveDraft(db, user, note.id, {
    expectedVersion: note.version,
    visibility: 'private',
    body: '个人草稿',
  });
  addReply(db, user, note.id, { body: '公开评论' });
  const snapshot = panel.dashboard(0, 0);
  assert.doesNotMatch(JSON.stringify(snapshot), /绝密内容|仅限关注者|个人草稿/);
  assert.equal(snapshot.list.length, 2);
  const reply = snapshot.list.find((x) => x.kind === '评论');
  assert.ok(restrict(db, reply));
  assert.doesNotMatch(
    JSON.stringify(impressionReplies(db, user, note.id, new URLSearchParams())),
    /公开评论/,
  );
  const item = snapshot.list.find((x) => x.kind === '笔记');
  assert.equal(item.body, '公开总评');
  assert.ok(restrict(db, item));
  assert.equal(restrict(db, item), false);
  assert.equal(panel.dashboard(0, 0).list.length, 0);
  assert.equal(getNote(db, user, note.id).draft.body, '个人草稿');
});

test('周期刷新仅对连接故障重试一次，遵守上游限流', async () => {
  let calls = 0;
  const client = new BangumiClient({
    intervalMs: 0,
    retryCatalogReads: true,
    fetchImpl: async () => {
      if (++calls <= 2) throw new TypeError('sensitive', { cause: { code: 'ECONNRESET' } });
      return new Response(null, { status: 429, headers: { 'retry-after': '30' } });
    },
  });
  await assert.rejects(client.calendar(), /ECONNRESET/);
  assert.equal(calls, 2);
  await assert.rejects(
    client.calendar(),
    (e) => e.upstreamStatus === 429 && e.retryAt > Date.now(),
  );
  assert.equal(calls, 3);
});

test('草稿仅同账号、同集、北京时间同日合并，失败单列，旧异常不混入今天', (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  for (const name of ['a', 'b'])
    db.prepare('INSERT INTO users(id,display_name,created_at) VALUES(?,?,?)').run(
      name,
      name,
      '2026-12-16',
    );
  t.mock.method(Date, 'now', () => Date.parse('2026-12-16T15:59:59Z'));
  const ops = monitor(db);
  function save(actor, ep, statusCode = 200) {
    let finish;
    const res = {
      statusCode,
      once: (_, cb) => {
        finish = cb;
      },
    };
    ops.observe(
      { method: 'PUT' },
      res,
      '/api/me/notes/private-note/draft',
    )(actor, ['episode', 'private-subject', ep]);
    finish();
  }
  save('a', 1);
  save('a', 1);
  save('b', 1);
  save('a', 2);
  save('a', 1, 409);
  ops.onWatched(false);
  ops.onWatched(true);
  for (const path of ['/api/health', '/api/me/admin/dashboard', '/api/catalog', '/api/unknown']) {
    ops.observe(
      { method: 'GET' },
      { statusCode: path === '/api/unknown' ? 404 : 200, once: (_, cb) => cb() },
      path,
    );
  }
  const snapshot = ops.dashboard(0, 0);
  assert.equal(snapshot.errors.length, 2);
  assert.deepEqual(snapshot.rates, {
    since: Date.now(),
    read: { ok: 1, total: 2 },
    write: { ok: 4, total: 5 },
    watched: { ok: 1, total: 2 },
    collection: { ok: 0, total: 0 },
    rating: { ok: 0, total: 0 },
    review: { ok: 0, total: 0 },
  });
  Date.now.mock.mockImplementation(() => Date.parse('2026-12-16T16:00:01Z'));
  save('a', 1);
  const data = ops.dashboard(0, 0);
  assert.deepEqual(
    data.logs.map((x) => x.times),
    [1, 1, 1, 2],
  );
  assert.equal(data.errors.length, 0);
  assert.equal(data.failuresToday, 0);
  assert.deepEqual(data.rates.write, { ok: 1, total: 1 });
  assert.equal(data.rates.watched.total, 0);
  ops.onDelivery('review', false, 400);
  ops.onDelivery('review', true);
  assert.deepEqual(ops.dashboard(0, 0).rates.review, {
    ok: 1,
    total: 2,
    lastFailure: { at: Date.now(), status: 400 },
  });
  assert.equal(data.rates.since, Date.parse('2026-12-16T16:00:00Z'));
  assert.doesNotMatch(JSON.stringify(data), /private-note|private-subject|edit_key/);
});

const hour = 3600000;
function board(t) {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  for (const id of ['account-a', 'account-b'])
    db.prepare('INSERT INTO users(id,display_name,created_at) VALUES(?,?,?)').run(
      id,
      '私密昵称',
      '2026-12-16',
    );
  const ops = monitor(db);
  const respond = (method, path, statusCode, { actor, ...extra } = {}) => {
    let finish;
    const res = { statusCode, once: (_, cb) => (finish = cb), ...extra };
    const identify = ops.observe({ method }, res, path);
    if (actor) identify(actor);
    finish();
  };
  return { db, ops, respond, read: () => ops.dashboard(0, 0) };
}

test('后台日志不收提示原文，真实接口的搜索词和数据库报错都不留痕', async (t) => {
  const origin = 'https://notes.example.com';
  const password = 'correct horse battery staple';
  const db = openDatabase(':memory:');
  await createAdminAccount(db, { username: 'log_admin', displayName: '私密昵称', password });
  storeBundle(db, {
    subject: { id: 1, type: 2, name: '测试' },
    episodes: [],
    characters: [],
    persons: [],
  });
  const app = createApp({
    db,
    client: {},
    config: loadRuntimeConfig({
      APP_MODE: 'invite',
      APP_ORIGIN: origin,
      AUTH_ALLOW_INSECURE_LOOPBACK: 'true',
    }),
  });
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    app.closeAllConnections();
    app.close();
    db.close();
  });
  const printed = [];
  t.mock.method(console, 'error', (...args) => printed.push(args));
  let session = {};
  const call = async (path, method = 'GET', body) => {
    const res = await fetch(`http://127.0.0.1:${app.address().port}/api/${path}`, {
      method,
      headers: { Origin: origin, 'Content-Type': 'application/json', ...session },
      body: body && JSON.stringify(body),
    });
    return { status: res.status, headers: res.headers, body: await res.json() };
  };
  const login = await call('auth/login', 'POST', { username: 'log_admin', password });
  session = {
    Cookie: login.headers.get('set-cookie').split(';')[0],
    'X-Expected-User-Id': login.body.user.id,
  };
  const save = (term) =>
    call('me/admin/search-terms', 'PUT', {
      id: null,
      revision: null,
      term,
      note: '',
      enabled: true,
      works: [{ bgm: 1, position: null }],
    });
  const term = '前半」私密词乙';
  assert.equal((await save(term)).status, 200);
  const conflict = await save(term);
  assert.equal(conflict.status, 409);
  assert.match(conflict.body.error, /私密词乙/); // The user still sees the full message.
  db.exec(
    "CREATE TEMP TRIGGER boom BEFORE INSERT ON search_terms BEGIN SELECT RAISE(ABORT,'私密报错正文'); END",
  );
  assert.equal((await save('私密词丙')).status, 500);
  assert.equal((await call('私密地址?q=私密参数')).status, 404);

  const stored = db.prepare('SELECT * FROM operations').all();
  assert.doesNotMatch(JSON.stringify(stored), /私密|%E7/);
  assert.deepEqual(
    stored.filter((row) => row.status >= 400).map((row) => [row.status, row.code]),
    [
      [409, 'CONFLICT'],
      [500, 'INTERNAL_DB'],
      [404, 'ROUTE_NOT_FOUND'],
    ],
  );
  const { body } = await call('me/admin/dashboard');
  assert.equal(body.failures.total, 3);
  assert.equal(body.failures.crashed, 1);
  assert.doesNotMatch(JSON.stringify(body), /私密|%E7/);
  // The server log points at our code without the message.
  assert.equal(printed.length, 1);
  assert.equal(printed[0][1].code, 'INTERNAL_DB');
  assert.match(printed[0][1].at, /^search-terms\.mjs:\d+/);
  assert.doesNotMatch(JSON.stringify(printed), /私密/);
});

test('未登记的编号写不进日志，旧版留下的未知值不会显示', (t) => {
  const { db, respond, read } = board(t);
  respond('POST', '/api/me/feedback', 400, {
    operationCode: '私密编号',
    operationUpstream: '私密',
  });
  respond('私密方法', '/api/私密地址', 404);
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM operations').all()), /私密/);
  const add = db.prepare(
    'INSERT INTO operations(actor,action,status,at,method,route,code,upstream) VALUES(?,?,?,?,?,?,?,?)',
  );
  for (const status of [200, 303, 409])
    add.run(
      'account-a',
      '私密动作',
      status,
      Date.now(),
      '私密方法',
      status === 303 ? '/api/integrations/bangumi/oauth/callback' : '/api/私密地址',
      'CONFLICT|私密提示',
      '私密上游',
    );
  const data = read();
  assert.doesNotMatch(JSON.stringify(data), /私密/);
  const row = data.failures.groups.find((x) => x.status === 409);
  assert.deepEqual(
    [row.action, row.method, row.route, row.code, row.upstream],
    ['其他操作', 'OTHER', '其他接口', 'OTHER_CODE', null],
  );
  assert.equal(data.logs.length, 2);
  assert.deepEqual(data.bangumiOAuth.byCode, { OTHER_CODE: 1 });
  assert.equal(data.bangumiOAuth.failed, 1);
});

test('服务器日志只写固定编号和自家文件行号，伪装成调用栈的报错内容也不写', () => {
  const error = new TypeError('私密 body\n    at x (/server/app.mjs:4242:1)');
  const report = crashReport(error);
  assert.equal(report.code, 'INTERNAL_CODE');
  assert.equal(report.at, null);
  try {
    restrict(null, { kind: '头像', id: '私密', actor: '私密' });
    assert.fail();
  } catch (thrown) {
    assert.match(
      crashReport(thrown).at,
      /^(database|operations)\.mjs:\d+( < operations\.mjs:\d+)*$/,
    );
  }
  assert.deepEqual(crashReport('私密'), { code: 'INTERNAL_ERROR', at: null });
  const sqlite = (errcode) =>
    crashReport(Object.assign(Error('私密'), { code: 'ERR_SQLITE_ERROR', errcode })).code;
  assert.deepEqual([5, 262, 13, 1811].map(sqlite), [
    'INTERNAL_DB_BUSY',
    'INTERNAL_DB_BUSY',
    'INTERNAL_DB_FULL',
    'INTERNAL_DB',
  ]);
});

test('大量扫描请求挤不掉程序出错和用户的失败，零点后仍能看到前一晚的问题', (t) => {
  let now = Date.parse('2026-12-16T15:00:00Z'); // 23:00 in Beijing
  t.mock.method(Date, 'now', () => now);
  const { respond, read } = board(t);
  respond('POST', '/api/me/bangumi/connect', 500, { operationCode: 'INTERNAL_DB' });
  now += 1000;
  respond('POST', '/api/me/notes', 400, { actor: 'account-a', operationCode: 'VALIDATION_ERROR' });
  const last = now;
  for (const [i, route] of routeTemplates.entries()) {
    now = last + (i + 1) * 1000;
    respond('GET', route, 401, { operationCode: 'SESSION_MISSING' });
  }
  for (let i = 0; i < 30; i++) {
    now += 1000;
    respond('POST', '/api/auth/login', 401, {
      operationCode: 'INVALID_CREDENTIALS',
      operationUpstream: null,
    });
  }
  const latestLogin = now;
  now = Date.parse('2026-12-16T17:00:00Z'); // 01:00 the next day
  const { failures, failuresToday } = read();
  assert.equal(failuresToday, 0);
  assert.equal(failures.total, routeTemplates.length + 32);
  assert.equal(failures.crashed, 1);
  assert.equal(failures.crashedAt, last - 1000);
  assert.equal(failures.groups.length, 100);
  assert.deepEqual(
    failures.groups.slice(0, 2).map((x) => [x.status, x.actor]),
    [
      [500, null],
      [400, 'account-a'],
    ],
  );
  const login = failures.groups.find((x) => x.code === 'INVALID_CREDENTIALS');
  assert.deepEqual([login.times, login.at], [30, latestLogin]);
  now += 24 * hour;
  assert.deepEqual([read().failures.total, read().failures.crashedAt], [0, null]);
});

test('失败按账号、状态和编号分开计数，取每组最近一次的时间和耗时', (t) => {
  let now = Date.parse('2026-12-16T04:00:00Z');
  t.mock.method(Date, 'now', () => now);
  const { db, respond, read } = board(t);
  for (const [status, extra] of [
    [502, { operationCode: 'BGM_READ_NETWORK' }],
    [502, { operationCode: 'UPSTREAM_ERROR', operationUpstream: 503 }],
    [502, { operationCode: 'UPSTREAM_ERROR', operationUpstream: 500 }],
    [400, { operationCode: 'BGM_SOURCE_INVALID' }],
    [400, { operationCode: 'BGM_SOURCE_INVALID', actor: 'account-a' }],
    [400, { operationCode: 'BGM_SOURCE_INVALID', actor: 'account-b' }],
    [400, { operationCode: 'BGM_SOURCE_INVALID', actor: 'account-a' }],
  ]) {
    now += 1000;
    respond('POST', '/api/me/import/bangumi/preview', status, extra);
  }
  db.exec('UPDATE operations SET elapsed=id*10');
  const { groups } = read().failures;
  assert.deepEqual(
    groups.map((x) => [x.status, x.actor, x.times, x.elapsed]),
    [
      [502, null, 1, 30],
      [502, null, 1, 20],
      [502, null, 1, 10],
      [400, 'account-a', 2, 70],
      [400, 'account-b', 1, 60],
      [400, null, 1, 40],
    ],
  );
  assert.equal(groups[3].at, now);
});

test('授权的成功结果照常计数，不混进失败列表', (t) => {
  const { respond, read } = board(t);
  const callback = '/api/integrations/bangumi/oauth/callback';
  const actor = 'account-a';
  respond('POST', '/api/me/bangumi/connect', 200, { actor, operationCode: 'BGM_AUTH_STARTED' });
  respond('POST', '/api/me/bangumi/connect', 200, { actor, operationCode: 'BGM_AUTH_REUSED' });
  respond('GET', callback, 303, { actor, operationCode: 'BGM_AUTH_CONNECTED' });
  respond('GET', callback, 303, { operationCode: 'BGM_AUTH_DENIED' });
  const data = read();
  assert.deepEqual(data.bangumiOAuth, {
    starts: 1,
    reused: 1,
    callbacks: 2,
    connected: 1,
    failed: 1,
    byCode: { BGM_AUTH_CONNECTED: 1, BGM_AUTH_DENIED: 1 },
  });
  assert.equal(data.failures.total, 0);
  assert.equal(data.logs.length, 4);
});

test('已失效的条目排在后面，不会挤掉真正更新失败的番剧', (t) => {
  const { db, read } = board(t);
  const add = db.prepare(
    'INSERT INTO detail_failures(bangumi_id,retry_at,reason,attempts) VALUES(?,?,?,?)',
  );
  const gone = [
    'Bangumi 条目已重定向',
    'Bangumi 请求失败（404）',
    '只支持动画条目',
    '当前版本不导入 R18 详情',
  ];
  for (let i = 0; i < 8; i++) add.run(100 + i, 1, gone[i % 4], 900 + i);
  add.run(1, 1, '无法连接 Bangumi', 30);
  const data = read();
  assert.equal(data.catalogErrors[0].subject, 1);
  assert.equal(data.catalogErrors[0].parked, 0);
  assert.ok(data.catalogErrors.slice(1).every((x) => x.parked === 1));
  assert.deepEqual([data.failed, data.catalogParked], [9, 8]);
});

test('接口、错误编号与后台说明逐项对应，新增后漏登记会失败', () => {
  assert.deepEqual(
    routeTemplates.filter((route) => !operations[route]),
    [],
  );
  const matches = (path) =>
    routeTemplates.some((x) => new RegExp('^' + x.replace(/:\w+/g, '[^/]+') + '$').test(path));
  const source = readFileSync(new URL('app.mjs', import.meta.url), 'utf8');
  const paths = [...source.matchAll(/url\.pathname === '(\/api\/[^']+)'/g)].map((x) => x[1]);
  assert.ok(paths.length > 40);
  // /api/health is never recorded, and /api/me only guards the paths below it.
  assert.deepEqual(
    paths.filter((path) => !['/api/health', '/api/me'].includes(path) && !matches(path)),
    [],
  );
  assert.deepEqual(
    [...operationCodes].filter((code) => !isExplained(code)),
    [],
  );
  const used = new Set();
  for (const file of readdirSync(new URL('.', import.meta.url))) {
    if (!/(?<!\.test)\.mjs$/.test(file)) continue;
    const text = readFileSync(new URL(file, import.meta.url), 'utf8');
    for (const pattern of [
      /'((?:BGM|IMPORT|WL|EMAIL|INVALID)_[A-Z_]+)'/g,
      /(?:code: |operationCode = )'([A-Z_]+)'/g,
      /(?:ServiceError|InputError|WatchlistError)\([^;]*?'([A-Z]+(?:_[A-Z]+)*)',?\s*\)/g,
    ])
      for (const [, code] of text.matchAll(pattern)) used.add(code);
  }
  assert.ok(used.size > 40);
  assert.deepEqual(
    [...used].filter((code) => !operationCodes.has(code)),
    [],
  );
});
