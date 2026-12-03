import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bangumiCallbackPath, bangumiConnectionService } from './bangumi-connection.mjs';
import { storeBundle } from './catalog.mjs';
import { openDatabase } from './database.mjs';
import {
  LOCAL_USER_ID as user,
  addRating,
  createNote,
  publishNote,
  setEpisode,
} from './personal.mjs';

test('OAuth callback is bound to the initiating session, credentials are sealed, and sync is opt-in', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const requests = [];
  let syncStatus = 204;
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
  assert.equal((await restarted.syncEpisodes(user, sid, { episodeId: eid })).ok, true);
  assert.equal(requests.at(-1).url, 'https://api.bgm.tv/v0/users/-/collections/1/episodes');
  assert.equal(requests.at(-1).options.method, 'PATCH');
  assert.deepEqual(JSON.parse(requests.at(-1).options.body), { episode_id: [70], type: 2 });
  db.exec('UPDATE bangumi_connections SET expires_at=0');
  syncStatus = 404;
  const failed = await restarted.syncEpisodes(user, sid, { episodeId: eid });
  assert.match(failed.message, /同步未完成/);
  assert.equal(requests.at(-1).options.headers.Authorization, 'Bearer refreshed-access');
  assert.equal(db.prepare('SELECT watched FROM episode_progress').get().watched, 1);
  assert.equal(restarted.unlink(user).connection, null);
  assert.equal(await restarted.syncEpisodes(user, sid, { episodeId: eid }), null);
});

test('rating sync sends only rate, and review sync guards privacy and stale previews', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  let remote = { private: false, comment: '原短评' };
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
      if (options.method === 'PATCH') {
        patches.push(JSON.parse(options.body));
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
});
