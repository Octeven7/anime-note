import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from './database.mjs';
import { searchCatalog, searchCompanionCatalog, upsertSubject } from './catalog.mjs';
import { createApp } from './app.mjs';
import { createAuthService, issueInvite } from './auth.mjs';
import { loadRuntimeConfig } from './config.mjs';
import { brokenTerms, deleteTerm, listTerms, previewTerm, saveTerm } from './search-terms.mjs';

const put = (db, id, name, total = 500, extra = {}) =>
  upsertSubject(db, {
    id,
    type: 2,
    name,
    date: '2020-01-01',
    rating: { score: 7, total },
    ...extra,
  });
const find = (db, q, extra = {}) => searchCatalog(db, new URLSearchParams({ q, ...extra }));
const ids = (page) => page.items.map((x) => x.bangumi_id ?? x.bgm);
const draft = (term, works, extra = {}) => ({
  id: null,
  revision: null,
  term,
  note: '',
  enabled: true,
  works: works.map(([bgm, position = null]) => ({ bgm, position })),
  ...extra,
});

test('关联词立即可搜，固定名次跨页准确，不重复不遗漏', (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  for (let i = 1; i <= 80; i++) put(db, i, '少年第' + i + '部', 1000 - i);
  put(db, 622288, 'FX戦士くるみちゃん', 2606, { name_cn: 'FX战士久留美' });
  put(db, 900, '冷门作品', 3);
  assert.equal(find(db, '火力少年王').total, 0);

  saveTerm(db, draft('火力少年王', [[622288]]));
  assert.deepEqual(ids(find(db, '火力少年王')), [622288]);
  assert.deepEqual(ids(find(db, '火力少年')), [622288]);
  assert.deepEqual(
    ids(searchCompanionCatalog(db, new URLSearchParams({ q: '火力少年王' }))),
    [622288],
  );

  // 大众词：放到第 31 位，同时把原本就在结果里的第 5 部移到第 2 位。
  const natural = [1, 2, 3, 4].flatMap((page) =>
    ids(find(db, '少年', { limit: '25', page: String(page) })),
  );
  const id = saveTerm(
    db,
    draft('少年', [
      [622288, 31],
      [5, 2],
      [900, 500],
    ]),
  ).id;
  const pages = [1, 2, 3, 4].map((page) => find(db, '少年', { limit: '25', page: String(page) }));
  const all = pages.flatMap(ids);
  assert.equal(new Set(all).size, all.length);
  assert.ok(pages.every((page) => page.total === all.length));
  assert.equal(all[1], 5);
  assert.equal(all[30], 622288);
  assert.equal(all.at(-1), 900, '超出末尾时排在最后，且不受默认 100 人限制');
  assert.deepEqual(
    all.filter((x) => ![622288, 5, 900].includes(x)),
    natural.filter((x) => ![622288, 5].includes(x)),
  );
  assert.deepEqual(ids(find(db, '少年', { limit: '25', page: '9' })), []);

  // 预览与正式结果一致。
  const works = '622288:31,5:2,900:500';
  const preview = previewTerm(db, new URLSearchParams({ q: '少年', works, limit: '200' }));
  assert.deepEqual(ids(preview), all);
  assert.deepEqual(preview.natural, []);

  // 用户选择排序或筛选时尊重用户。
  assert.equal(ids(find(db, '少年', { sort: 'votes' }))[0], 622288);
  assert.ok(!ids(find(db, '少年', { minVotes: '100', limit: '100' })).includes(900));
  assert.equal(find(db, '少年', { year: '1999' }).total, 0);
  assert.deepEqual(
    ids(searchCompanionCatalog(db, new URLSearchParams({ q: '少年' }))),
    natural.slice(0, 10),
    '陪看沿用自动排序',
  );

  // 停用与删除立即还原。
  const row = listTerms(db).items.find((x) => x.id === id);
  saveTerm(db, { ...draft('少年', [[622288, 31]]), id, revision: row.revision, enabled: false });
  assert.deepEqual(ids(find(db, '少年', { limit: '100' })), natural);
  deleteTerm(db, id, { revision: row.revision + 1 });
  assert.ok(!listTerms(db).items.some((x) => x.id === id));
});

test('未固定位置的预览也与正式结果一致', (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  put(db, 1, '火力少年王');
  put(db, 2, '火力少年王2');
  put(db, 3, 'FX战士久留美');
  const preview = ids(previewTerm(db, new URLSearchParams({ q: '火力少年王', works: '3' })));
  assert.deepEqual(ids(previewTerm(db, new URLSearchParams({ q: '火力少年王' }))), [1, 2]);
  assert.equal(find(db, '火力少年王').total, 2, '预览不写入');
  saveTerm(db, draft('火力少年王', [[3]]));
  assert.deepEqual(ids(find(db, '火力少年王')), preview);
  assert.deepEqual(ids(previewTerm(db, new URLSearchParams({ q: '火力少年王' }))), [1, 2]);
});

test('重复、冲突和无效输入被拒绝，问题关联会标出', (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  put(db, 1, '甲作品');
  put(db, 2, '乙作品');
  const { id } = saveTerm(db, draft('Ｆｘ大战', [[1, 1]]));
  assert.throws(() => saveTerm(db, draft('fx 大戰', [[2]])), { status: 409, message: /Ｆｘ大战/ });
  assert.throws(
    () =>
      saveTerm(
        db,
        draft('词', [
          [1, 3],
          [2, 3],
        ]),
      ),
    { status: 400 },
  );
  assert.throws(() => saveTerm(db, draft('词', [[1], [1]])), { status: 400 });
  assert.throws(() => saveTerm(db, draft('词', [[1, 0]])), { status: 400 });
  assert.throws(() => saveTerm(db, draft('词', [[404]])), { status: 400 });
  assert.throws(() => saveTerm(db, draft('！！', [[1]])), { status: 400 });
  assert.throws(() => saveTerm(db, draft('词', [])), { status: 400 });
  assert.throws(() => saveTerm(db, { ...draft('改', [[1]]), id, revision: 9 }), { status: 409 });
  assert.throws(() => deleteTerm(db, id, { revision: 9 }), { status: 409 });
  // 迁入的两条在空目录里没有对应作品。
  assert.equal(brokenTerms(db), 2);
  const seeded = listTerms(db).items.filter((x) => ['骨王', '京紫'].includes(x.term));
  assert.deepEqual(
    seeded.map((x) => x.works[0].issue),
    ['missing', 'missing'],
  );
  saveTerm(db, { ...draft('骨王', [[112146], [1]], { note: '保留' }), id: 1, revision: 1 });
  put(db, 112146, 'OVERLORD');
  assert.deepEqual(ids(find(db, '骨王')), [1, 112146]);
  assert.equal(brokenTerms(db), 1);
  put(db, 1, '甲作品', 500, { nsfw: true });
  assert.equal(brokenTerms(db), 3);
  saveTerm(db, draft('乙作品', [[2]]));
  assert.equal(listTerms(db).items.find((x) => x.term === '乙作品').works[0].issue, 'redundant');
});

test('重启和资料更新后词仍保留，v34 旧库可升级', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dango-terms-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'a.sqlite');
  let db = openDatabase(file);
  put(db, 112146, 'OVERLORD');
  put(db, 7, '某作品');
  db.exec(
    'DROP TABLE IF EXISTS feedback_reports; DROP TABLE search_term_works; DROP TABLE search_terms; DELETE FROM schema_migrations WHERE version>=35',
  );
  db.close();
  db = openDatabase(file);
  assert.deepEqual(ids(find(db, '骨王')), [112146]);
  saveTerm(db, draft('外号', [[7, 1]]));
  put(db, 7, '某作品改名');
  assert.deepEqual(ids(find(db, '外号')), [7]);
  db.close();
  db = openDatabase(file);
  assert.deepEqual(ids(find(db, '外号')), [7]);
  db.close();
});

test('仅管理员可用', async (t) => {
  const db = openDatabase(':memory:');
  put(db, 1, '甲作品');
  const origin = 'http://127.0.0.1:5173';
  const config = loadRuntimeConfig({
    APP_MODE: 'invite',
    APP_ORIGIN: origin,
    AUTH_ALLOW_INSECURE_LOOPBACK: 'true',
  });
  const auth = createAuthService(db, { config });
  const password = 'a-long-test-password-1';
  const join = async (username) => {
    await auth.redeem({
      username,
      displayName: username,
      password,
      confirmPassword: password,
      inviteCode: issueInvite(db).code,
    });
  };
  await join('member_1');
  await join('admin_1');
  db.exec("UPDATE users SET role='admin' WHERE display_name='admin_1'");
  const app = createApp({ db, client: {}, config });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => {
    app.closeAllConnections();
    app.close();
    db.close();
  });
  const base = `http://127.0.0.1:${app.address().port}`;
  const call = async (method, path, body, session) => {
    const res = await fetch(base + path, {
      method,
      headers: {
        Origin: origin,
        ...(body && { 'Content-Type': 'application/json' }),
        ...(session && { Cookie: session.cookie, 'X-Expected-User-Id': session.user }),
      },
      body: body && JSON.stringify(body),
    });
    return { status: res.status, body: await res.json(), cookie: res.headers.get('set-cookie') };
  };
  const login = async (username) => {
    const r = await call('POST', '/api/auth/login', { username, password });
    assert.equal(r.status, 200);
    return { cookie: r.cookie.split(';')[0], user: r.body.user.id };
  };
  const path = '/api/me/admin/search-terms';
  const member = await login('member_1'),
    admin = await login('admin_1');
  assert.equal((await call('GET', path)).status, 401);
  assert.equal((await call('GET', path, undefined, member)).status, 403);
  assert.equal((await call('GET', path + '/preview?q=x', undefined, member)).status, 403);
  assert.equal((await call('PUT', path, draft('外号', [[1]]), member)).status, 403);
  const saved = await call('PUT', path, draft('外号', [[1]]), admin);
  assert.equal(saved.status, 200);
  assert.equal(
    (await call('DELETE', `${path}/${saved.body.id}`, { revision: 1 }, member)).status,
    403,
  );
  assert.equal((await call('GET', '/api/catalog?q=' + encodeURIComponent('外号'))).body.total, 1);
  assert.equal(
    (await call('DELETE', `${path}/${saved.body.id}`, { revision: 1 }, admin)).status,
    200,
  );
  assert.equal((await call('GET', '/api/catalog?q=' + encodeURIComponent('外号'))).body.total, 0);
  assert.equal(
    (await call('GET', '/api/me/admin/dashboard', undefined, admin)).body.brokenTerms,
    2,
  );
});
