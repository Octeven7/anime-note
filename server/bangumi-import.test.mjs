import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BangumiClient, UpstreamError } from './bangumi.mjs';
import { bangumiImportService } from './bangumi-import.mjs';
import { storeBundle } from './catalog.mjs';
import { openDatabase } from './database.mjs';
import { exportPersonal, restorePersonal } from './backup.mjs';
import {
  addRating,
  createNote,
  getNote,
  listNotes,
  LOCAL_USER_ID,
  noteHistory,
  progress,
  publishNote,
  ratingHistory,
  setCollection,
  setEpisode,
} from './personal.mjs';

const user = LOCAL_USER_ID;
const revalidate = () => {};
const authorized = { authorized: true, bindingVersion: 'test-binding' };
function assertBinding(userId, version) {
  assert.equal(userId, user);
  assert.equal(version, authorized.bindingVersion);
}
const bundle = (id, sorts = [1, 2]) => ({
  subject: { id, type: 2, name: `动画 ${id}` },
  episodes: sorts.map((sort, index) => ({ id: id * 100 + index, sort, type: 0 })),
  characters: [],
  persons: [],
});
const row = (id, extra = {}) => ({
  subject_id: id,
  subject_type: 2,
  type: 3,
  private: false,
  rate: 8,
  ep_status: 2,
  comment: 'Bangumi 短评',
  subject: { name: `动画 ${id}` },
  ...extra,
});
const options = (preview, more = {}) => ({
  token: preview.token,
  bindingVersion: preview.bindingVersion,
  overwrite: {},
  approximate: false,
  ...more,
});

test('公开收藏调用不携带服务器令牌，并按动画类型分页', async () => {
  const client = new BangumiClient({
    token: 'test-token',
    fetchImpl: async (url, { headers }) => {
      const parsed = new URL(url);
      assert.equal(parsed.pathname, '/v0/users/anime_user/collections');
      assert.equal(parsed.searchParams.get('subject_type'), '2');
      assert.equal(parsed.searchParams.get('offset'), '50');
      assert.equal(headers.Authorization, undefined);
      return Response.json({ total: 0, data: [] });
    },
  });
  assert.deepEqual(await client.publicAnimeCollections('anime_user', 50), { total: 0, data: [] });
});

test('预览不写库，默认只补空字段，缺失条目可补录，重试不重复写入', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const local = storeBundle(db, bundle(1));
  const gap = storeBundle(db, bundle(4, [12, 13]));
  setCollection(db, user, local, { status: 'hold' });
  addRating(db, user, local, { score: 9 });
  const existing = createNote(db, user, { subjectId: local, scope: 'overall', body: '本地独有' });
  setEpisode(db, user, local, 'bgm-episode-100', { watched: false });
  const rows = [
    row(1),
    row(2),
    row(3, { private: true }),
    row(4, { rate: 0, comment: '' }),
    row(5),
  ];
  const offsets = [];
  const service = bangumiImportService(db, {
    publicAnimeCollections: async (_, offset) => {
      offsets.push(offset);
      return { total: rows.length, data: rows.slice(offset, offset + 2) };
    },
    subjectBundle: async (id) => {
      if (id === 5) throw new UpstreamError('not found', 404);
      assert.equal(id, 2);
      return bundle(id);
    },
  });
  const preview = await service.preview(user, { username: 'sample' }, revalidate);
  assert.deepEqual(offsets, [0, 2, 4]);
  assert.equal(db.prepare('SELECT id FROM subjects WHERE bangumi_id=2').get(), undefined);
  assert.equal(preview.rows[0].fields.comment.state, 'conflict');
  assert.equal(preview.rows[0].progress, 'keep');
  assert.equal(preview.rows[1].availability, 'missing');
  assert.equal(preview.rows[2].availability, 'skipped');
  assert.equal(preview.rows[3].progress, 'unmatched');
  await assert.rejects(service.apply('other-user', options(preview), revalidate), {
    code: 'IMPORT_PREVIEW_STALE',
  });
  const applied = await service.apply(user, options(preview, { approximate: true }), revalidate);
  assert.equal(applied.changed, 2);
  assert.equal(applied.episodes, 2);
  assert.equal(applied.unmatchedProgress, 1);
  assert.deepEqual(
    applied.failed.map(({ bangumiId }) => bangumiId),
    [5],
  );
  assert.deepEqual(await service.apply(user, options(preview), revalidate), applied);
  assert.equal(getNote(db, user, existing.id).draft.body, '本地独有');
  assert.equal(ratingHistory(db, user, local).current.score, 9);
  assert.equal(progress(db, user, local).episodes[0].watched, false);
  assert.equal(progress(db, user, gap).episodes.length, 0);
  const imported = db.prepare('SELECT id FROM subjects WHERE bangumi_id=2').get().id;
  const importedProgress = progress(db, user, imported);
  assert.equal(importedProgress.episodes.length, 2);
  assert.equal(importedProgress.history.length, 0);
  const [note] = listNotes(db, user, new URLSearchParams({ subjectId: imported })).items;
  assert.equal(note.published.visibility, 'private');
  assert.match(note.draft.title, /@sample/);
  const again = await service.preview(user, { username: 'sample' }, revalidate);
  assert.equal(again.rows[1].fields.comment.state, 'same');
  const repeated = await service.apply(user, options(again), revalidate);
  assert.equal(repeated.changed, 0);
  assert.equal(ratingHistory(db, user, imported).items.length, 1);
});

test('导入前验证冲突快照，覆盖不会公开短评或改动原公开总评', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const id = storeBundle(db, bundle(1));
  const note = createNote(db, user, {
    scope: 'overall',
    subjectId: id,
    body: '公开总评',
    visibility: 'public',
  });
  publishNote(db, user, note.id, { expectedVersion: note.version, spoiler: true });
  const service = bangumiImportService(db, {
    publicAnimeCollections: async () => ({ total: 1, data: [row(1)] }),
  });
  const stale = await service.preview(user, { username: 'sample' }, revalidate);
  addRating(db, user, id, { score: 6 });
  await assert.rejects(service.apply(user, options(stale), revalidate), {
    code: 'IMPORT_PREVIEW_STALE',
  });
  assert.equal(progress(db, user, id).collection, null);
  const preview = await service.preview(user, { username: 'sample' }, revalidate);
  await service.apply(
    user,
    options(preview, { overwrite: { rating: true, comment: true } }),
    revalidate,
  );
  assert.equal(ratingHistory(db, user, id).current.score, 8);
  assert.equal(getNote(db, user, note.id).published.body, '公开总评');
  assert.equal(noteHistory(db, user, note.id).length, 1);
  const copied = listNotes(db, user, new URLSearchParams()).items.find(
    (entry) => entry.id !== note.id,
  );
  assert.equal(copied.published.visibility, 'private');
  assert.equal(progress(db, user, id).episodes.length, 0);
});

test('覆盖私密总评前会保留未发布的草稿和已有版本', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const id = storeBundle(db, bundle(1));
  const old = createNote(db, user, {
    subjectId: id,
    scope: 'overall',
    body: '还没发布的草稿',
    title: '原来的标题',
  });
  const service = bangumiImportService(db, {
    publicAnimeCollections: async () => ({ total: 1, data: [row(1)] }),
  });
  const preview = await service.preview(user, { username: 'sample' }, revalidate);
  await service.apply(user, options(preview, { overwrite: { comment: true } }), revalidate);
  const history = noteHistory(db, user, old.id);
  assert.deepEqual(
    history.map(({ state, body }) => [state, body]),
    [
      ['published', 'Bangumi 短评'],
      ['draft', '还没发布的草稿'],
    ],
  );
  assert.equal(history[1].title, '原来的标题');
  assert.equal(history[1].visibility, 'private');
});

test('授权导入私有短评与跳集进度，默认保留本地冲突', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const id = storeBundle(db, bundle(1, [1, 2, 3]));
  setEpisode(db, user, id, 'bgm-episode-102', { watched: false });
  const paths = [];
  const account = {
    userId: 42,
    username: 'bound_user',
    current() {},
    async request(path) {
      paths.push(path);
      if (path.startsWith('/v0/users/bound_user/'))
        return { total: 1, data: [row(1, { private: true, ep_status: 1 })] };
      const offset = Number(new URL(path, 'https://api.bgm.tv').searchParams.get('offset'));
      return {
        total: 2,
        data: offset ? [{ episode: { id: 100 }, type: 0 }] : [{ episode: { id: 102 }, type: 2 }],
      };
    },
  };
  const service = bangumiImportService(
    db,
    {},
    { assertBinding, linkedAccount: async () => account },
  );
  const preview = await service.preview(
    user,
    { ...authorized, username: 'somebody_else' },
    revalidate,
  );
  assert.equal(preview.username, 'bound_user');
  assert.equal(preview.rows[0].private, true);
  const preserved = await service.apply(user, options(preview, { exact: true }), revalidate);
  assert.equal(preserved.exactPreserved, 1);
  assert.equal(db.prepare('SELECT subject_id FROM bangumi_private_subjects').get().subject_id, id);
  const restored = openDatabase(':memory:');
  try {
    restorePersonal(restored, exportPersonal(db, user));
    assert.equal(
      restored.prepare('SELECT COUNT(*) AS count FROM bangumi_private_subjects').get().count,
      1,
    );
  } finally {
    restored.close();
  }
  assert.equal(listNotes(db, user, new URLSearchParams()).items[0].published.visibility, 'private');
  const next = await service.preview(user, authorized, revalidate);
  const updated = await service.apply(
    user,
    options(next, { exact: true, overwriteProgress: true }),
    revalidate,
  );
  assert.equal(updated.exactChanged, 1);
  assert.deepEqual(
    progress(db, user, id).episodes.map(({ episode_id, watched }) => [episode_id, watched]),
    [['bgm-episode-102', true]],
  );
  assert.ok(paths.some((path) => path.endsWith('offset=1')));
});

test('分页不完整时不返回可应用的预览', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const service = bangumiImportService(db, {
    publicAnimeCollections: async (_, offset) => ({ total: 2, data: offset ? [] : [row(1)] }),
  });
  await assert.rejects(service.preview(user, { username: 'sample' }, revalidate), { status: 409 });
});

test('identical previews and applies share one job; distinguish missing users, capacity and upstream throttling', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  storeBundle(db, bundle(1));
  let calls = 0;
  const service = bangumiImportService(db, {
    async publicAnimeCollections(name) {
      calls++;
      if (name === 'missing') throw new UpstreamError('gone', 404);
      if (name === 'slow') throw new UpstreamError('limited', 429);
      if (calls === 1) throw new UpstreamError('temporary', 503);
      assert.equal(name, 'sample');
      return { total: 1, data: [row(1)] };
    },
  });
  const read = (username) => service.preview(user, { username }, revalidate);
  const first = read('https://bgm.tv/user/sample?x=1');
  const second = read('@sample');
  await assert.rejects(read('other'), { code: 'IMPORT_BUSY' });
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.token, b.token);
  assert.equal(calls, 2);
  const results = await Promise.all([a, b].map((p) => service.apply(user, options(p), revalidate)));
  assert.deepEqual(results[0], results[1]);
  assert.equal(db.prepare('SELECT count(*) n FROM overall_ratings').get().n, 1);
  await assert.rejects(read('missing'), { code: 'BGM_USER_MISSING', upstreamStatus: 404 });
  await assert.rejects(read('slow'), { code: 'BGM_THROTTLED', upstreamStatus: 429 });
  const queued = ['a', 'b', 'c'].map((id) =>
    service.preview(id, { username: 'sample' }, revalidate),
  );
  await assert.rejects(service.preview('d', { username: 'sample' }, revalidate), {
    code: 'IMPORT_CAPACITY',
    retryAfter: 15,
  });
  await Promise.all(queued);
});
test('authorized import retries a stale username with the ID from the same binding', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  let n = 0;
  const service = bangumiImportService(
    db,
    {},
    {
      assertBinding,
      linkedAccount: async () => ({
        username: 'old',
        userId: 123,
        current() {},
        async request(path) {
          n++;
          if (path.includes('/old/')) throw Object.assign(new Error(), { status: 404 });
          assert.match(path, /users\/123\//);
          return { total: 0, data: [] };
        },
      }),
    },
  );
  assert.equal((await service.preview(user, authorized, revalidate)).rows.length, 0);
  assert.equal(n, 2);
});

test('收藏预览两次超时后只重读失败页，完整成功之前不落库', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const offsets = [];
  const client = new BangumiClient({
    intervalMs: 0,
    fetchImpl: async (url) => {
      const offset = Number(new URL(url).searchParams.get('offset'));
      offsets.push(offset);
      if (offset && offsets.length <= 3) throw new DOMException('timeout', 'TimeoutError');
      return Response.json({ total: 2, data: [row(offset + 1)] });
    },
  });
  const service = bangumiImportService(db, client);
  const result = await service.preview(user, { username: 'sample' }, revalidate);
  assert.deepEqual(offsets, [0, 1, 1, 1]);
  assert.equal(result.rows.length, 2);
  assert.equal(db.prepare('SELECT count(*) n FROM collections').get().n, 0);
});

test('收藏预览耗尽重试给出固定错误码，可重新预览，不重试格式错误', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  let mode = 'timeout',
    count = 0;
  const service = bangumiImportService(
    db,
    new BangumiClient({
      intervalMs: 0,
      fetchImpl: async () => {
        count++;
        if (mode === 'timeout') throw new DOMException('private', 'TimeoutError');
        if (mode === 'broken') return new Response('{');
        return Response.json({ total: 0, data: [] });
      },
    }),
  );
  const run = () => service.preview(user, { username: 'sample' }, revalidate);
  await assert.rejects(run(), { status: 504, code: 'BGM_READ_TIMEOUT' });
  assert.equal(count, 3);
  mode = 'broken';
  await assert.rejects(run(), { status: 502, code: 'BGM_READ_INVALID' });
  assert.equal(count, 4);
  mode = 'ok';
  assert.equal((await run()).rows.length, 0);
});

test('收藏预览排队超过总时限释放名额，旧响应不得替换新预览', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const stuck = Promise.withResolvers();
  const controller = new AbortController();
  const original = AbortSignal.timeout.bind(AbortSignal);
  let first = true;
  t.mock.method(AbortSignal, 'timeout', (ms) => {
    if (ms === 65000 && first) {
      first = false;
      return controller.signal;
    }
    return original(ms);
  });
  const s = bangumiImportService(db, {
    publicAnimeCollections: async (name) =>
      name === 'slow' ? stuck.promise : { total: 0, data: [] },
  });
  const previous = s.preview(user, { username: 'slow' }, revalidate);
  await new Promise((resolve) => setImmediate(resolve));
  controller.abort();
  await assert.rejects(previous, { code: 'BGM_READ_TIMEOUT' });
  const result = await s.preview(user, { username: 'ready' }, revalidate);
  stuck.resolve({ total: 1, data: [row(1)] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await s.apply(user, options(result), revalidate)).changed, 0);
});

test('收藏预览重试前账号失效，停止后续读取，私有预览不退到公开路径', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  let n = 0;
  const service = bangumiImportService(
    db,
    {},
    {
      assertBinding,
      linkedAccount: async () => ({
        username: 'sample',
        current() {},
        async request() {
          n++;
          throw new DOMException('delay', 'TimeoutError');
        },
      }),
    },
  );
  await assert.rejects(
    service.preview(user, authorized, () => {
      throw Object.assign(Error('expired'), { status: 401 });
    }),
    { status: 401 },
  );
  assert.equal(n, 1);
  assert.equal(db.prepare('SELECT count(*) n FROM collections').get().n, 0);
});
