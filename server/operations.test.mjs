import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from './database.mjs';
import { storeBundle } from './catalog.mjs';
import { createNote, publishNote, saveDraft, getNote } from './personal.mjs';
import { addReply, impressionReplies } from './community.mjs';
import { monitor, restrict } from './operations.mjs';
import { BangumiClient } from './bangumi.mjs';

test('目录失败优先显示长期重试，后台不暴露上游错误原文', (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const add = db.prepare('INSERT INTO detail_failures VALUES(?,?,?,?)');
  for (let i = 1; i <= 6; i++) add.run(i, i, 'private detail', i === 6 ? 100 : 1);
  const errors = monitor(db).dashboard(0, 0).catalogErrors;
  assert.deepEqual(errors.map((x) => x.subject), [6, 1, 2, 3, 4]);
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
