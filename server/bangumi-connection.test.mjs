import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bangumiCallbackPath, bangumiConnectionService } from './bangumi-connection.mjs';
import { storeBundle } from './catalog.mjs';
import { openDatabase } from './database.mjs';
import {
  LOCAL_USER_ID as user,
  addRating,
  setCollection,
  createNote,
  publishNote,
  setEpisode,
} from './personal.mjs';

test('OAuth callback is bound to the initiating session, credentials are sealed, and sync is opt-in', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const requests = [];
  let syncStatus = 204;
  let readbackType = 2;
  const config = {
    origin: 'https://notes.example.com',
    clientId: 'test-client',
    clientSecret: 'test-secret',
    encryptionKey: 'ad'.repeat(32),
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      if (url.endsWith('/oauth/access_token')) {
        assert.equal(
          options.body.get('redirect_uri'),
          'https://notes.example.com' + bangumiCallbackPath,
        );
        assert.equal(options.body.get('client_secret'), 'test-secret');
        const refresh = options.body.get('grant_type') === 'refresh_token';
        if (refresh) assert.equal(options.body.get('refresh_token'), 'test-refresh');
        return Response.json({
          access_token: refresh ? 'refreshed-access' : 'test-access',
          refresh_token: 'test-refresh',
          expires_in: 3600,
        });
      }
      if (url.endsWith('/v0/me')) return Response.json({ id: 42, username: 'bgm-user' });
      if (url.includes('episodes?') && syncStatus < 300)
        return Response.json({ total: 1, data: [{ episode: { id: 70 }, type: readbackType }] });
      return new Response(null, { status: syncStatus });
    },
  };
  const service = bangumiConnectionService(db, config);
  const { url } = service.start(user, 'session-a');
  const authorization = new URL(url);
  assert.equal(authorization.origin, 'https://bgm.tv');
  assert.equal(authorization.searchParams.get('scope'), 'write:collection');
  const params = new URLSearchParams({
    state: authorization.searchParams.get('state'),
    code: 'test-code',
  });
  await assert.rejects(
    service.callback(user, 'session-b', params, () => {}),
    { status: 400 },
  );
  assert.equal(requests.length, 0);
  await service.callback(user, 'session-a', params, () => {});
  await assert.rejects(
    service.callback(user, 'session-a', params, () => {}),
    { status: 400 },
  );
  assert.deepEqual(service.status(user).connection, {
    username: 'bgm-user',
    bangumiId: 42,
    syncWatched: false,
    syncCollection: false,
    syncRating: false,
  });
  assert.doesNotMatch(
    db.prepare('SELECT credentials FROM bangumi_connections').get().credentials,
    /test-access|test-refresh/,
  );
  const sid = storeBundle(db, {
    subject: { id: 1, name: '测试', type: 2 },
    episodes: [{ id: 70, type: 0, sort: 1 }],
    characters: [],
    persons: [],
  });
  const eid = 'bgm-episode-70';
  setEpisode(db, user, sid, eid, { watched: true });
  const restarted = bangumiConnectionService(db, config);
  assert.equal(await restarted.syncEpisodes(user, sid, { episodeId: eid }), null);
  restarted.setPreferences(user, { syncWatched: true });
  assert.equal(restarted.syncRestored, undefined);
  assert.equal((await restarted.syncEpisodes(user, sid, { episodeId: eid })).ok, true);
  readbackType = 1;
  assert.equal((await restarted.syncEpisodes(user, sid, { episodeId: eid })).ok, false);
  readbackType = 2;
  assert.equal((await restarted.syncEpisodes(user, sid, { episodeId: eid })).ok, true);
  assert.equal(requests.at(-2).url, 'https://api.bgm.tv/v0/users/-/collections/1/episodes');
  assert.equal(requests.at(-2).options.method, 'PATCH');
  assert.deepEqual(JSON.parse(requests.at(-2).options.body), { episode_id: [70], type: 2 });
  db.exec('UPDATE bangumi_connections SET expires_at=0');
  syncStatus = 404;
  const failed = await restarted.syncEpisodes(user, sid, { episodeId: eid });
  assert.match(failed.message, /同步未完成/);
  assert.equal(requests.at(-1).options.headers.Authorization, 'Bearer refreshed-access');
  assert.equal(db.prepare('SELECT watched FROM episode_progress').get().watched, 1);
  syncStatus = 503;
  await restarted.syncEpisodes(user, sid, { episodeId: eid });
  assert.equal(restarted.pendingWatched(user, eid), true);
  syncStatus = 200; // A successful PATCH can have an empty body.
  db.exec('UPDATE bangumi_watched_retries SET retry_at=0');
  const recovered = bangumiConnectionService(db, config);
  await recovered.retryDueWatched();
  assert.equal(recovered.pendingWatched(user, eid), false);
  readbackType = 1;
  assert.equal((await recovered.syncEpisodes(user, sid, { episodeId: eid })).ok, false);
  assert.equal(recovered.pendingWatched(user, eid), true);
  recovered.setPreferences(user, { syncWatched: false });
  assert.equal(recovered.pendingWatched(user, eid), false);
  assert.equal(restarted.unlink(user).connection, null);
  assert.equal(await restarted.syncEpisodes(user, sid, { episodeId: eid }), null);
});

test('进度回写在未收藏时仅按开关补私密收藏，分批回写并验证，授权与错误不虚报', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const ids = Array.from({ length: 121 }, (_, i) => 1000 + i);
  const sid = storeBundle(db, {
    subject: { id: 89, name: '回写', type: 2 },
    episodes: ids.map((id, i) => ({ id, sort: i + 1, type: 0 })),
    characters: [],
    persons: [],
  });
  const ep = 'bgm-episode-1120';
  setEpisode(db, user, sid, ep, { watched: true });
  setCollection(db, user, sid, { status: 'doing' });
  let remote = null,
    delayed = false,
    reject = false,
    cancelOnRead = false,
    creations = 0,
    attempts = 0;
  const seen = new Set(),
    sizes = [],
    results = [];
  const service = bangumiConnectionService(db, {
    origin: 'https://test.example.com',
    clientId: 'test',
    clientSecret: 'test',
    encryptionKey: 'ab'.repeat(32),
    onWatched: (ok) => results.push(ok),
    fetchImpl: async (url, options) => {
      if (url.endsWith('/access_token'))
        return Response.json({ access_token: 'test', expires_in: 3600 });
      if (url.endsWith('/v0/me')) return Response.json({ id: 42, username: 'test' });
      if (url.endsWith('/collections/89')) {
        if (cancelOnRead) service.setPreferences(user, { syncWatched: false });
        if (options.method === 'POST') {
          creations++;
          remote = JSON.parse(options.body);
          assert.deepEqual(remote, { private: true, type: 3 });
          return new Response(null, { status: 204 });
        }
        return remote ? Response.json(remote) : new Response(null, { status: 404 });
      }
      if (options.method === 'PATCH') {
        attempts++;
        if (reject) return new Response(null, { status: 403 });
        if (!remote) return new Response(null, { status: 400 });
        const { episode_id } = JSON.parse(options.body);
        sizes.push(episode_id.length);
        if (episode_id.length > 50) return new Response(null, { status: 400 });
        for (const id of episode_id) seen.add(id);
        return new Response(null, { status: 204 });
      }
      if (delayed) {
        delayed = false;
        return Response.json({ total: 0, data: [] });
      }
      return Response.json({
        total: seen.size,
        data: [...seen].map((id) => ({ type: 2, episode: { id } })),
      });
    },
  });
  const auth = new URL(service.start(user, 'session').url);
  await service.callback(
    user,
    'session',
    new URLSearchParams({ state: auth.searchParams.get('state'), code: 'code' }),
    () => {},
  );
  service.setPreferences(user, { syncWatched: true });
  const send = () => service.syncEpisodes(user, sid, { episodeId: ep, includeEarlier: true });
  const uncollected = await send();
  assert.equal(uncollected.ok, false);
  assert.match(uncollected.message, /收藏.*章节/);
  assert.equal(creations, 0);
  service.setPreferences(user, { syncCollection: true });
  delayed = true;
  await service.retryDueWatched();
  assert.deepEqual(results, [false, true]);
  assert.equal(creations, 1);
  assert.equal(seen.size, 121);
  assert.deepEqual(sizes, [50, 50, 21]);
  assert.equal(service.pendingWatched(user, ep), false);
  remote = null;
  assert.equal((await service.syncEpisodes(user, sid, { episodeId: ep })).ok, true);
  assert.equal(creations, 2);
  let confirmed = 0;
  for (const id of ids.slice(0, 100)) {
    if (id < 1020) remote = null;
    if (id === 1040) delayed = true;
    seen.delete(id);
    const result = await service.syncEpisodes(user, sid, { episodeId: 'bgm-episode-' + id });
    if (result?.ok && seen.has(id)) confirmed++;
  }
  t.diagnostic('simulated watched confirmations: ' + confirmed + '/100');
  assert.equal(confirmed, 100);
  assert.equal(creations, 22);
  reject = true;
  const previous = attempts;
  assert.equal((await send()).ok, false);
  assert.equal(attempts, previous + 1);
  assert.equal(service.pendingWatched(user, ep), true);
  assert.equal(results.at(-1), false);
  reject = false;
  await service.retryDueWatched();
  assert.equal(attempts, previous + 1);
  service.queueCollection(user, sid);
  await service.deliverCollections();
  await service.retryDueWatched();
  assert.equal(service.pendingWatched(user, ep), false);
  assert.equal(results.at(-1), true);
  remote = null;
  cancelOnRead = true;
  assert.equal((await send()).ok, false);
  assert.equal(service.pendingWatched(user, ep), false);
  assert.equal(creations, 22);
});

test('rating sync sends only rate, and review sync guards privacy and stale previews', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  let remote = { private: false, comment: '原短评' };
  let unavailable = false;
  let discardPatch = false;
  let rejectComment = false,
    staleComment = false;
  let delayedRead = false;
  const patches = [];
  const service = bangumiConnectionService(db, {
    origin: 'https://notes.example.com',
    clientId: 'test',
    clientSecret: 'test',
    encryptionKey: 'ad'.repeat(32),
    fetchImpl: async (url, options) => {
      if (url.endsWith('/access_token'))
        return Response.json({ access_token: 'access', expires_in: 3600 });
      if (url.endsWith('/v0/me')) return Response.json({ id: 42, username: 'bgm-user' });
      if (options.method === 'POST') {
        remote = JSON.parse(options.body);
        return new Response(null, { status: 200 });
      }
      if (!remote) return new Response(null, { status: 404 });
      if (delayedRead && !options.method) {
        delayedRead = false;
        return new Response(null, { status: 404 });
      }
      if (options.method === 'PATCH') {
        if (unavailable) return new Response(null, { status: 503 });
        patches.push(JSON.parse(options.body));
        if (rejectComment && patches.at(-1).comment) return new Response(null, { status: 400 });
        if (staleComment && patches.at(-1).comment) delayedRead = true;
        if (!discardPatch) Object.assign(remote, patches.at(-1));
        return new Response(null, { status: 204 });
      }
      return Response.json(remote);
    },
  });
  const auth = new URL(service.start(user, 'session').url);
  await service.callback(
    user,
    'session',
    new URLSearchParams({ state: auth.searchParams.get('state'), code: 'code' }),
    () => {},
  );
  const id = storeBundle(db, {
    subject: { id: 1, type: 2, name: '测试' },
    episodes: [],
    characters: [],
    persons: [],
  });
  const rating = addRating(db, user, id, { score: 9 }).current;
  assert.equal(await service.syncRating(user, id, rating.id), null);
  service.setPreferences(user, { syncRating: true });
  assert.equal((await service.syncRating(user, id, rating.id)).ok, true);
  const draft = createNote(db, user, {
    subjectId: id,
    scope: 'overall',
    body: '私密总评',
    visibility: 'private',
  });
  publishNote(db, user, draft.id, { expectedVersion: draft.version });
  const publicPreview = await service.previewReview(user, draft.id);
  assert.equal(publicPreview.allowed, false);
  await assert.rejects(
    service.syncReview(user, draft.id, { publishedRevisionId: 'stale' }, () => {}),
    { status: 409 },
  );
  await service.syncReview(
    user,
    draft.id,
    {
      publishedRevisionId: db
        .prepare('SELECT published_revision_id FROM notes WHERE id=?')
        .get(draft.id).published_revision_id,
    },
    () => {},
  );
  await assert.rejects(
    service.syncReview(user, draft.id, { token: publicPreview.token }, () => {}),
    { status: 409 },
  );
  remote = { ...remote, private: true };
  const oldPreview = await service.previewReview(user, draft.id);
  remote = { ...remote, comment: '其他客户端已更改' };
  await assert.rejects(
    service.syncReview(user, draft.id, { token: oldPreview.token }, () => {}),
    { status: 409 },
  );
  const updatedPreview = await service.previewReview(user, draft.id);
  assert.equal(updatedPreview.allowed, true);
  await service.syncReview(user, draft.id, { token: updatedPreview.token }, () => {});
  assert.deepEqual(patches, [
    { rate: 9 },
    { comment: '私密总评' },
    { comment: '私密总评', private: true },
  ]);
  remote.comment = '等待更新';
  rejectComment = true;
  const beforeReject = patches.length;
  const beforeToken = (await service.previewReview(user, draft.id)).token;
  await assert.rejects(
    service.syncReview(user, draft.id, { token: beforeToken }, () => {}),
    { status: 400 },
  );
  assert.equal(patches.length, beforeReject + 1);
  assert.equal(remote.comment, '等待更新');
  rejectComment = false;
  staleComment = true;
  assert.equal(
    (await service.syncReview(user, draft.id, { token: beforeToken }, () => {})).ok,
    true,
  );
  assert.equal(patches.length, beforeReject + 2);
  staleComment = false;
  const pendingRating = () =>
    db.prepare('SELECT rating_id FROM bangumi_rating_retries').get()?.rating_id;
  unavailable = true;
  assert.equal((await service.syncRating(user, id, rating.id)).ok, false);
  const newer = addRating(db, user, id, { score: 8 }).current;
  assert.equal((await service.syncRating(user, id, newer.id)).ok, false);
  assert.equal(await service.syncRating(user, id, rating.id), null);
  assert.equal(pendingRating(), newer.id);
  db.exec('UPDATE bangumi_rating_retries SET retry_at=0');
  unavailable = false;
  await service.retryDueRating();
  assert.deepEqual(patches.at(-1), { rate: 8 });
  assert.equal(pendingRating(), undefined);
  discardPatch = true;
  remote.rate = 1;
  assert.equal((await service.syncRating(user, id, newer.id)).ok, false);
  assert.equal(pendingRating(), newer.id);
  db.exec('UPDATE subjects SET nsfw=1; UPDATE bangumi_rating_retries SET retry_at=0');
  const previousWrites = patches.length;
  await service.retryDueRating();
  assert.equal(patches.length, previousWrites);
  assert.equal(pendingRating(), undefined);
  db.exec('UPDATE subjects SET nsfw=0');
  remote.comment = '旧短评';
  const preview = await service.previewReview(user, draft.id);
  await assert.rejects(
    service.syncReview(user, draft.id, { token: preview.token }, () => {}),
    { status: 502 },
  );
  discardPatch = false;
  remote = null;
  assert.equal((await service.syncRating(user, id, newer.id)).ok, false);
  assert.equal(remote, null);
  service.setPreferences(user, { syncCollection: true });
  const missing = await service.previewReview(user, draft.id);
  assert.equal(missing.missing, true);
  assert.equal(remote, null);
  await service.syncReview(user, draft.id, { token: missing.token }, () => {});
  assert.deepEqual(remote, { type: 3, private: true, comment: '私密总评' });
  remote = null;
  const beforeDirect = patches.length;
  delayedRead = true;
  assert.equal((await service.syncRating(user, id, newer.id)).ok, true);
  assert.deepEqual(remote, { type: 3, private: true, rate: 8 });
  assert.equal(patches.length, beforeDirect);
  remote = null;
  setCollection(db, user, id, { status: 'done' });
  assert.equal((await service.syncRating(user, id, newer.id)).ok, true);
  assert.deepEqual(remote, { type: 2, private: true, rate: 8 });
  remote.private = false;
  remote.comment = '保留';
  setCollection(db, user, id, { status: 'hold' });
  assert.equal(service.queueCollection(user, id).pending, true);
  unavailable = true;
  await service.deliverCollections();
  assert.equal(db.prepare('SELECT attempts FROM bangumi_collection_jobs').get().attempts, 1);
  unavailable = false;
  service.queueCollection(user, id);
  await service.deliverCollections();
  assert.equal(db.prepare('SELECT count(*) AS n FROM bangumi_collection_jobs').get().n, 0);
  assert.deepEqual(remote, { type: 4, private: false, rate: 8, comment: '保留' });
  remote.type = 3;
  remote.rate = 2;
  service.queueCollection(user, id);
  await service.deliverCollections();
  assert.equal((await service.syncRating(user, id, newer.id)).ok, true);
  assert.deepEqual(remote, { type: 4, private: false, rate: 8, comment: '保留' });
  discardPatch = true;
  remote.type = 3;
  const unconfirmed = service.queueCollection(user, id);
  await service.deliverCollections();
  assert.equal(service.collectionResult(user, id, unconfirmed.requestId).state, 'pending');
  discardPatch = false;
  const obsolete = service.queueCollection(user, id);
  const current = service.queueCollection(user, id);
  unavailable = true;
  remote.type = 3;
  db.exec('UPDATE bangumi_collection_jobs SET attempts=6');
  await service.deliverCollections();
  assert.equal(service.collectionResult(user, id, obsolete.requestId).state, 'unknown');
  assert.equal(service.collectionResult(user, id, current.requestId).state, 'failed');
  assert.equal(service.collectionResult('other', id, current.requestId).state, 'unknown');
});

test('重复授权不废弃首个页面，交换期间拒绝重入，解绑阻止迟到回写', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  let calls = 0;
  const gate = Promise.withResolvers();
  const service = bangumiConnectionService(db, {
    origin: 'https://notes.example.com',
    clientId: 'client',
    clientSecret: 'test',
    encryptionKey: 'bc'.repeat(32),
    fetchImpl: async (url) => {
      calls++;
      if (url.endsWith('/v0/me')) return Response.json({ id: 3, username: 'example' });
      await gate.promise;
      return Response.json({ access_token: 'sample', expires_in: 3600 });
    },
  });
  const start = (s = 'a') => new URL(service.start(user, s).url).searchParams.get('state');
  const finish = (state, s = 'a') =>
    service.callback(user, s, new URLSearchParams({ state, code: 'sample' }), () => {});
  const state = start();
  assert.equal(start(), state);
  await assert.rejects(finish(state, 'other'), { status: 400 });
  const job = finish(state);
  assert.throws(() => start(), { code: 'BGM_AUTH_BUSY' });
  await assert.rejects(finish(state), { status: 400 });
  assert.equal(calls, 1);
  service.unlink(user);
  gate.resolve();
  await assert.rejects(job, { status: 409 });
  assert.equal(service.status(user).connection, null);
  const stale = start();
  const newer = start('b');
  assert.notEqual(stale, newer);
  await assert.rejects(finish(stale), { status: 400 });
  await finish(newer, 'b');
  await assert.rejects(finish(newer, 'b'), { status: 400 });
  assert.equal(service.status(user).connection.username, 'example');
});

test('重复启动不延长授权期限，过期回调不交换凭据', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  let now = Date.now(),
    calls = 0;
  t.mock.method(Date, 'now', () => now);
  const service = bangumiConnectionService(db, {
    origin: 'https://notes.example.com',
    clientId: 'client',
    clientSecret: 'test',
    encryptionKey: 'ab'.repeat(32),
    fetchImpl: async () => {
      calls++;
      throw Error('unexpected');
    },
  });
  const start = () => new URL(service.start(user, 'a').url).searchParams.get('state');
  const state = start();
  now += 599999;
  assert.equal(start(), state);
  now++;
  let reason;
  await assert.rejects(
    service.callback(
      user,
      'a',
      new URLSearchParams({ state, code: 'test' }),
      () => {},
      (s) => {
        reason = s;
      },
    ),
    { status: 400 },
  );
  assert.equal(reason, 'BGM_AUTH_EXPIRED');
  assert.equal(calls, 0);
  assert.notEqual(start(), state);
});
