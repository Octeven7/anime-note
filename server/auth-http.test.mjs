import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { listenLoopback } from '../tests/loopback.mjs';
import { openDatabase } from './database.mjs';
import { storeBundle } from './catalog.mjs';
import { createApp } from './app.mjs';
import { loadRuntimeConfig } from './config.mjs';
import { createAdminAccount, issueInvite } from './auth.mjs';

const PASSWORD = 'correct horse battery staple';
const FAST_KDF = { N: 1024, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const ADMIN_ORIGIN = 'https://notes.example.com';
const config = () =>
  loadRuntimeConfig({
    APP_MODE: 'invite',
    APP_ORIGIN: ADMIN_ORIGIN,
    AUTH_ALLOW_INSECURE_LOOPBACK: 'true',
  });

test('public email enrollment, existing-account binding, and password reset keep tokens and accounts isolated', async () => {
  let time = Date.now();
  const messages = [];
  const { db, request, cookie, close } = await setup({
    publicSignupEnabled: true,
    emailOptions: {
      apiKey: 'fake-resend-key',
      from: 'Test <accounts@mail.example.com>',
      now: () => time,
      fetchImpl: async (url, options) => {
        assert.equal(url, 'https://api.resend.com/emails');
        const body = JSON.parse(options.body);
        const link = new URL(body.text.split('\n\n')[1]);
        assert.equal(link.origin, ADMIN_ORIGIN);
        assert.equal(link.search, '');
        const params = new URLSearchParams(link.hash.split('?')[1]);
        messages.push({
          email: body.to[0],
          token: params.get('token'),
          intent: params.get('intent'),
        });
        return Response.json({ id: 'mock' });
      },
    },
  });
  const call = (path, body, session, origin = ADMIN_ORIGIN) =>
    request(path, {
      method: body === undefined ? 'GET' : 'POST',
      body,
      headers: {
        Origin: origin,
        ...(session ? { Cookie: cookie(session), 'X-Expected-User-Id': session.body.user.id } : {}),
      },
    });
  const registerPath = '/api/auth/register';
  const recoveryPath = '/api/auth/password-reset';
  const bindPath = '/api/me/account/email';
  const email = 'first@example.com';
  const fields = { username: 'first_user', password: PASSWORD, confirmPassword: PASSWORD };
  try {
    assert.deepEqual((await call('/api/auth/email/status')).body, {
      emailEnabled: true,
      publicRegistrationEnabled: true,
    });
    assert.equal(
      (await call(registerPath + '/request', { email }, null, 'https://elsewhere.example')).status,
      403,
    );
    assert.equal(
      (await call(registerPath + '/request', { email: 'FIRST@example.COM' })).status,
      202,
    );
    assert.equal((await call(registerPath + '/request', { email })).status, 202);
    assert.equal(messages.length, 1);
    const registration = messages[0];
    assert.equal(registration.email, email);
    assert.equal(registration.intent, 'register');
    assert.equal(db.prepare('SELECT count(*) n FROM account_credentials').get().n, 1);
    const tokenHash = db.prepare('SELECT token_hash FROM auth_email_challenges').get().token_hash;
    assert.match(tokenHash, /^[a-f0-9]{64}$/);
    assert.notEqual(tokenHash, registration.token);
    const registerBody = { ...fields, token: registration.token };
    assert.equal(
      (await call(registerPath + '/confirm', { ...registerBody, username: 'root_admin' })).body
        .code,
      'USERNAME_TAKEN',
    );
    assert.equal(
      (
        await call(recoveryPath + '/confirm', {
          token: registration.token,
          newPassword: PASSWORD,
          confirmNewPassword: PASSWORD,
        })
      ).body.code,
      'INVALID_EMAIL_TOKEN',
    );
    const registrations = await Promise.all([
      call(registerPath + '/confirm', registerBody),
      call(registerPath + '/confirm', { ...registerBody, username: 'second_user' }),
    ]);
    const created = registrations.find((response) => response.status === 201);
    assert.ok(created);
    assert.equal(created.body.user.role, 'member');
    assert.equal(registrations.find((r) => r.status !== 201).body.code, 'INVALID_EMAIL_TOKEN');
    assert.equal((await call(bindPath, undefined, created)).body.email, email);
    assert.equal(
      (await call(registerPath + '/confirm', registerBody)).body.code,
      'INVALID_EMAIL_TOKEN',
    );
    assert.equal(db.prepare('SELECT count(*) n FROM account_credentials').get().n, 2);

    const admin = await call('/api/auth/login', { username: 'root_admin', password: PASSWORD });
    assert.equal(admin.status, 200);
    assert.equal((await call(bindPath, undefined, admin)).body.email, null);
    const adminEmail = 'admin-test@example.com';
    assert.equal(
      (
        await call(
          bindPath + '/request',
          { email: adminEmail, password: 'incorrect password' },
          admin,
        )
      ).status,
      401,
    );
    assert.equal(messages.length, 1);
    assert.equal(
      (await call(bindPath + '/request', { email: adminEmail, password: PASSWORD }, admin)).status,
      202,
    );
    const binding = { token: messages.at(-1).token };
    assert.equal(
      (await call(bindPath + '/confirm', binding, created)).body.code,
      'EMAIL_BIND_ACCOUNT_MISMATCH',
    );
    assert.equal((await call(bindPath + '/confirm', binding, admin)).body.email, adminEmail);
    assert.equal(
      (await call(bindPath + '/confirm', binding, created)).body.code,
      'INVALID_EMAIL_TOKEN',
    );
    assert.equal(
      (
        await call(
          bindPath + '/request',
          { email: 'another@example.com', password: PASSWORD },
          admin,
        )
      ).body.code,
      'EMAIL_ALREADY_BOUND',
    );

    time += 61_000;
    const unknown = await call(recoveryPath + '/request', { email: 'unknown@example.com' });
    const known = await call(recoveryPath + '/request', { email });
    assert.equal(known.status, unknown.status);
    assert.deepEqual(known.body, unknown.body);
    assert.equal(messages.length, 3);
    const firstReset = messages.at(-1).token;
    time += 61_000;
    await call(recoveryPath + '/request', { email });
    const reset = {
      token: messages.at(-1).token,
      newPassword: 'a new private test password',
      confirmNewPassword: 'a new private test password',
    };
    const recovered = await call(recoveryPath + '/confirm', reset);
    assert.deepEqual(recovered.body, { changed: true, username: created.body.user.username });
    assert.equal(
      (await call(recoveryPath + '/confirm', { ...reset, token: firstReset })).body.code,
      'INVALID_EMAIL_TOKEN',
    );
    assert.equal((await call('/api/auth/session', undefined, created)).body.user, null);
    assert.equal(
      (await call('/api/auth/session', undefined, admin)).body.user.username,
      'root_admin',
    );
    assert.equal(
      (await call('/api/auth/login', { username: created.body.user.username, password: PASSWORD }))
        .status,
      401,
    );
    assert.equal(
      (
        await call('/api/auth/login', {
          username: created.body.user.username,
          password: reset.newPassword,
        })
      ).status,
      200,
    );

    await call(registerPath + '/request', { email: 'expires@example.com' });
    time += 31 * 60_000;
    assert.equal(
      (await call(registerPath + '/confirm', { ...fields, token: messages.at(-1).token })).body
        .code,
      'INVALID_EMAIL_TOKEN',
    );
  } finally {
    await close();
  }
});

test('public registration stays closed without delivery configuration', async () => {
  const { request, close } = await setup({
    publicSignupEnabled: true,
    emailOptions: { apiKey: '', from: '' },
  });
  try {
    assert.deepEqual((await request('/api/auth/email/status')).body, {
      emailEnabled: false,
      publicRegistrationEnabled: false,
    });
    const response = await request('/api/auth/register/request', {
      method: 'POST',
      headers: { Origin: ADMIN_ORIGIN },
      body: { email: 'test@example.com' },
    });
    assert.equal(response.status, 403);
  } finally {
    await close();
  }
});

test('note image preview returns only the owner’s current captured scenes', async () => {
  const { db, request, cookie, close, sid } = await setup();
  try {
    const register = async (name) => {
      const response = await request('/api/auth/redeem', {
        method: 'POST',
        headers: { Origin: ADMIN_ORIGIN },
        body: {
          inviteCode: issueInvite(db).code,
          username: name,
          displayName: name,
          password: PASSWORD,
          confirmPassword: PASSWORD,
        },
      });
      assert.equal(response.status, 201, JSON.stringify(response.body));
      const id = response.body.user.id;
      return {
        id,
        call: (path, method = 'GET', body) =>
          request(path, {
            method,
            body,
            headers: { Origin: ADMIN_ORIGIN, Cookie: cookie(response), 'X-Expected-User-Id': id },
          }),
      };
    };
    const a = await register('image_author');
    const b = await register('image_outsider');
    const image = 'data:image/jpeg;base64,/9j/2Q==';
    const secondImage = 'data:image/jpeg;base64,/9j/2g==';
    const batch = {
      id: crypto.randomUUID(),
      subjectId: sid,
      episodeId: 'bgm-episode-10',
      rows: [
        { seconds: 3, text: '' },
        { seconds: 3, text: '', image },
        { seconds: 3, text: '', image: secondImage },
      ],
    };
    const capture = await a.call('/api/me/companion', 'POST', batch);
    assert.equal(capture.status, 201);
    assert.equal((await a.call('/api/me/companion', 'POST', batch)).body.id, capture.body.id);
    const notePath = `/api/me/notes/${capture.body.id}`;
    const imagesPath = notePath + '/images';
    const [timeOnlyScene, firstScene, secondScene] = capture.body.draft.scenes;
    const ownedImages = await a.call(imagesPath);
    assert.equal(ownedImages.status, 200);
    assert.equal(ownedImages.headers['cache-control'], 'no-store');
    assert.deepEqual(ownedImages.body.items, [
      { time: '00:03', image, sceneId: firstScene.sceneId },
      { time: '00:03', image: secondImage, sceneId: secondScene.sceneId },
    ]);
    assert.equal((await b.call(imagesPath)).status, 404);
    assert.equal((await request(imagesPath)).status, 401);
    const publishedCapture = await a.call(notePath + '/publish', 'POST', {
      expectedVersion: capture.body.version,
    });
    assert.equal(publishedCapture.status, 200);
    assert.deepEqual((await a.call(imagesPath)).body, ownedImages.body);
    const modifiedCapture = await a.call(notePath + '/draft', 'PUT', {
      expectedVersion: publishedCapture.body.version,
      scenes: [{ ...firstScene, time: '00:04' }, timeOnlyScene],
    });
    assert.equal(modifiedCapture.status, 200);
    const index = await a.call('/api/me/notes?view=index');
    const summary = index.body.items.find(({ id }) => id === capture.body.id);
    assert.equal(summary.companion, true);
    assert.deepEqual(summary.draft.scenes, []);
    const full = await a.call(notePath);
    assert.deepEqual(full.body.draft.scenes, modifiedCapture.body.draft.scenes);
    assert.equal(full.body.draft.scenes[0].time, '00:04');
    assert.ok(!JSON.stringify(full.body).includes('data:image/'));
    assert.deepEqual((await a.call(imagesPath)).body.items, ownedImages.body.items.slice(0, 1));
    const editorImages = await a.call(`/api/me/companion/${capture.body.id}/images`);
    assert.deepEqual(editorImages.body, ownedImages.body.items);
    const timeOnly = await a.call(notePath + '/draft', 'PUT', {
      expectedVersion: modifiedCapture.body.version,
      scenes: [timeOnlyScene],
    });
    assert.equal(timeOnly.status, 200);
    const admin = await request('/api/auth/login', {
      method: 'POST',
      headers: { Origin: ADMIN_ORIGIN },
      body: { username: 'root_admin', password: PASSWORD },
    });
    const dashboard = '/api/me/admin/dashboard';
    assert.equal((await request(dashboard)).status, 401);
    assert.equal(
      (await request(dashboard, { headers: { Cookie: cookie(admin).split('=')[0] + '=invalid' } }))
        .status,
      401,
    );
    assert.equal((await request('/api/unknown-secret?code=secret')).status, 404);
    await request('/api/posters/secret?code=secret');
    const snapshot = await request(dashboard, {
      headers: { Cookie: cookie(admin), 'X-Expected-User-Id': admin.body.user.id },
    });
    assert.equal(snapshot.status, 200);
    assert.deepEqual(snapshot.body.companion, { today: 1, users: 1, records: 3, month: 1 });
    const edits = snapshot.body.logs.filter((x) => x.action === '编辑草稿');
    assert.equal(edits.length, 1);
    assert.equal(edits[0].times, 2);
    assert.ok(
      snapshot.body.errors.some((x) => x.route === dashboard && x.code === 'SESSION_INVALID'),
    );
    assert.ok(
      snapshot.body.errors.some((x) => x.route === '其他接口' && x.code === 'ROUTE_NOT_FOUND'),
    );
    const denied = snapshot.body.errors.find(
      (x) => x.route === dashboard && x.code === 'SESSION_MISSING',
    );
    assert.equal(denied.method, 'GET');
    assert.equal(denied.status, 401);
    assert.equal(denied.action, '查看管理后台');
    assert.ok(
      !snapshot.text.includes('secret') &&
        !snapshot.text.includes(capture.body.id) &&
        !snapshot.text.includes(image),
    );
    assert.deepEqual((await a.call(imagesPath)).body, { items: [] });
    assert.equal(
      (await a.call(notePath, 'DELETE', { expectedVersion: timeOnly.body.version })).status,
      200,
    );
    assert.equal((await a.call(imagesPath)).status, 404);
  } finally {
    await close();
  }
});

test('community audience, reactions, profiles and account deletion stay bound to the active account', async () => {
  const { db, request, cookie, close, sid } = await setup({ communityEnabled: true });
  try {
    const register = async (name) => {
      const response = await request('/api/auth/redeem', {
        method: 'POST',
        headers: { Origin: ADMIN_ORIGIN },
        body: {
          inviteCode: issueInvite(db).code,
          username: name,
          displayName: name,
          password: PASSWORD,
          confirmPassword: PASSWORD,
        },
      });
      assert.equal(response.status, 201, JSON.stringify(response.body));
      const id = response.body.user.id;
      return {
        id,
        call: (path, method = 'GET', body) =>
          request(path, {
            method,
            body,
            headers: { Origin: ADMIN_ORIGIN, Cookie: cookie(response), 'X-Expected-User-Id': id },
          }),
      };
    };
    const a = await register('author'),
      b = await register('follower'),
      c = await register('outsider');
    const d = await register('viewer_four'),
      e = await register('viewer_five');
    const ratingsPath = `/api/me/subjects/${sid}/ratings`;
    const aggregate = `/api/catalog/${sid}/community-rating`;
    for (const viewer of [a, b, c, d, e])
      assert.equal((await viewer.call(ratingsPath, 'POST', { score: 8 })).status, 201);
    await a.call(ratingsPath, 'POST', { score: 10 });
    for (const viewer of [a, b, c, d])
      await viewer.call('/api/me/preferences', 'PUT', { shareRatings: true });
    assert.deepEqual((await request(aggregate)).body, {
      available: false,
      count: null,
      score: null,
      minimum: 5,
    });
    await e.call('/api/me/preferences', 'PUT', { shareRatings: true });
    assert.deepEqual((await request(aggregate)).body, {
      available: true,
      count: 5,
      score: 8.4,
      minimum: 5,
    });
    const impressions = `/api/catalog/${sid}/impressions`;
    const profile = `/api/users/${a.id}`;
    assert.equal((await request(profile)).status, 404);
    assert.equal(
      (
        await a.call('/api/me/preferences', 'PUT', {
          publicProfile: true,
          defaultVisibility: 'followers',
        })
      ).status,
      200,
    );
    assert.equal(
      (await a.call(`/api/me/subjects/${sid}/collection`, 'PUT', { status: 'doing' })).status,
      200,
    );
    const shelf = (await a.call('/api/me/collections?status=wish')).body;
    assert.equal(shelf.total, 0);
    assert.equal(shelf.counts.doing, 1);
    assert.equal((await a.call('/api/me/collections')).body.items[0].nextEpisode.sort, 1);
    const note = (
      await a.call('/api/me/notes', 'POST', {
        scope: 'episode',
        subjectId: sid,
        episodeId: 'bgm-episode-10',
        feeling: 'masterpiece',
        body: '需要保护的剧透',
      })
    ).body;
    assert.equal(note.draft.visibility, 'followers');
    const published = await a.call(`/api/me/notes/${note.id}/publish`, 'POST', {
      expectedVersion: note.version,
      spoiler: true,
    });
    assert.equal(published.status, 200, JSON.stringify(published.body));
    assert.equal((await request(impressions)).body.total, 0);
    assert.equal((await c.call(impressions + '?includeSpoilers=true')).body.total, 0);
    assert.equal((await b.call(`/api/me/following/${a.id}`, 'PUT', {})).status, 200);
    const shown = (
      await b.call(impressions + '?following=true&scope=episode&episodeId=bgm-episode-10')
    ).body.items[0];
    assert.equal(shown.hidden, true);
    assert.equal(shown.body, undefined);
    assert.equal(
      (await b.call(impressions + '?includeSpoilers=true')).body.items[0].body,
      '需要保护的剧透',
    );
    const replyPath = `/api/me/impressions/${note.id}/replies`;
    const publicReplies = `/api/impressions/${note.id}/replies`;
    assert.equal((await c.call(replyPath, 'POST', { body: '看不到的笔记' })).status, 404);
    const postedReply = await b.call(replyPath, 'POST', { body: '跟帖' });
    assert.equal(postedReply.status, 201);
    const postedReplyPath = `${replyPath}/${postedReply.body.id}`;
    const likePath = `/api/me/impressions/${note.id}/like`;
    await b.call(likePath, 'PUT', {});
    assert.equal((await b.call(likePath, 'PUT', {})).body.count, 1);
    assert.equal((await b.call(publicReplies)).body.hidden, true);
    assert.equal(
      (await b.call(publicReplies + '?includeSpoilers=true')).body.items[0].body,
      '跟帖',
    );
    const notificationPath = '/api/me/notifications';
    const inboxA = (await a.call(notificationPath)).body;
    assert.equal(inboxA.items.length, 2);
    assert.equal(inboxA.total, 2);
    assert.equal(inboxA.unreadCount, 2);
    assert.equal((await a.call(notificationPath + '?page=0')).status, 400);
    const secondPage = (await a.call(notificationPath + '?page=2')).body;
    assert.equal(secondPage.page, 2);
    assert.deepEqual(secondPage.items, []);
    assert.equal(secondPage.unreadCount, 2);
    const notificationId = inboxA.items[0].id;
    assert.equal((await b.call(notificationPath + '/' + notificationId, 'PUT', {})).status, 404);
    assert.equal((await b.call(notificationPath + '/read-all', 'PUT', {})).body.markedCount, 0);
    assert.equal((await a.call(notificationPath + '/' + notificationId, 'PUT', {})).status, 200);
    assert.equal((await a.call(notificationPath)).body.unreadCount, 1);
    assert.equal((await a.call(notificationPath + '/read-all', 'PUT', {})).body.markedCount, 1);
    assert.equal((await a.call(notificationPath + '/read-all', 'PUT', {})).body.markedCount, 0);
    assert.equal((await a.call(notificationPath)).body.unreadCount, 0);
    assert.equal((await b.call(notificationPath)).body.items.length, 0);
    assert.equal((await c.call(postedReplyPath, 'DELETE', {})).status, 404);
    assert.equal((await b.call(postedReplyPath, 'DELETE', {})).status, 200);
    assert.deepEqual((await b.call(publicReplies + '?includeSpoilers=true')).body.items, []);
    const replacement = await b.call(replyPath, 'POST', { body: '再次回复' });
    assert.equal(replacement.status, 201);
    assert.equal((await a.call(`${replyPath}/${replacement.body.id}`, 'DELETE', {})).status, 200);
    assert.deepEqual((await b.call(publicReplies + '?includeSpoilers=true')).body.items, []);
    assert.equal((await a.call('/api/me/stats')).body.distribution.masterpiece, 1);
    assert.equal((await request(profile)).body.stats.total, 0);
    assert.equal((await request(profile)).body.shelf.length, 1);
    assert.equal(
      (
        await a.call(`/api/me/notes/${note.id}/unpublish`, 'POST', {
          expectedVersion: published.body.version,
        })
      ).status,
      200,
    );
    assert.equal((await b.call(publicReplies + '?includeSpoilers=true')).status, 404);
    assert.equal((await a.call('/api/me/notifications')).body.items.length, 0);

    const publicNote = await a.call('/api/me/notes', 'POST', {
      scope: 'overall',
      subjectId: sid,
      visibility: 'public',
      body: '公开感想',
    });
    assert.equal(publicNote.status, 201);
    const publicNoteId = publicNote.body.id;
    const publication = await a.call(`/api/me/notes/${publicNoteId}/publish`, 'POST', {
      expectedVersion: publicNote.body.version,
      spoiler: false,
    });
    assert.equal(publication.status, 200);
    const guestReadPath = `/api/impressions/${publicNoteId}/replies`;
    const memberReplyPath = `/api/me/impressions/${publicNoteId}/replies`;
    const publicReply = await b.call(memberReplyPath, 'POST', { body: '公开回复' });
    assert.equal(publicReply.status, 201);
    const guestRead = await request(guestReadPath);
    assert.equal(guestRead.status, 200);
    assert.deepEqual(
      guestRead.body.items.map((reply) => reply.body),
      ['公开回复'],
    );
    const guestPost = await request(memberReplyPath, {
      method: 'POST',
      headers: { Origin: ADMIN_ORIGIN },
      body: { body: '未登录的回复' },
    });
    assert.equal(guestPost.status, 401);
    assert.equal(
      (await c.call(`${memberReplyPath}/${publicReply.body.id}`, 'DELETE', {})).status,
      404,
    );
    assert.equal(
      (
        await a.call(`/api/me/notes/${publicNoteId}/unpublish`, 'POST', {
          expectedVersion: publication.body.version,
        })
      ).status,
      200,
    );
    assert.equal((await request(guestReadPath)).status, 404);

    assert.equal(
      (await a.call('/api/me/account/delete', 'POST', { password: 'wrong' })).status,
      401,
    );
    const removal = await a.call('/api/me/account/delete', 'POST', { password: PASSWORD });
    assert.equal(removal.status, 200, JSON.stringify(removal.body));
    assert.equal((await a.call('/api/me/notes')).status, 401);
    assert.equal((await request(profile)).status, 404);
    assert.equal((await request(aggregate)).body.available, false);
    assert.equal((await b.call('/api/me/following')).body.items.length, 0);
    assert.equal(db.prepare('SELECT 1 FROM users WHERE id=?').get(b.id)[1], 1);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    await close();
  }
});
async function setup({
  communityEnabled = false,
  clientOverrides = {},
  bangumiOptions,
  emailOptions,
  publicSignupEnabled = false,
} = {}) {
  const db = openDatabase(':memory:');
  const sid = storeBundle(db, {
    subject: { id: 1, type: 2, name: '测试动画', date: '2023-01-01' },
    episodes: [{ id: 10, sort: 1, type: 0, name: '第一集', airdate: '2023-01-01' }],
    characters: [],
    persons: [],
  });
  const admin = await createAdminAccount(db, {
    username: 'root_admin',
    displayName: '维护者',
    password: PASSWORD,
    kdfOptions: FAST_KDF,
  });
  const client = {
    calendar: async () => [{ weekday: { id: 1 }, items: [] }],
    subjectBundle: async () => ({
      subject: { id: 99, type: 2, name: '新导入' },
      episodes: [],
      characters: [],
      persons: [],
    }),
    request: async () => ({}),
    searchTag: async () => [],
    ...clientOverrides,
  };
  const app = createApp({
    db,
    client,
    config: { ...config(), communityEnabled, publicSignupEnabled },
    releaseNotes: { notes: [], appVersion: '0.3.7' },
    authOptions: { kdfOptions: FAST_KDF },
    bangumiOptions,
    emailOptions,
    posterOptions: {
      cacheDir: null,
      fetchImpl: async () => {
        throw new Error('offline');
      },
    },
  });
  await listenLoopback(app);
  const port = app.address().port;
  const request = (path, { method = 'GET', body, headers = {}, host = 'notes.example.com' } = {}) =>
    new Promise((resolve, reject) => {
      const data = body === undefined ? null : JSON.stringify(body);
      const byteLength = data === null ? 0 : Buffer.byteLength(data);
      const request = http.request(
        {
          host: '127.0.0.1',
          port,
          path,
          method,
          headers: {
            Host: host,
            ...(data === null
              ? {}
              : {
                  'Content-Type': 'application/json',
                  'Content-Length': String(byteLength),
                }),
            ...headers,
          },
        },
        (response) => {
          let text = '';
          response.setEncoding('utf8');
          response.on('data', (part) => (text += part));
          response.on('end', () => {
            let parsed;
            try {
              parsed = JSON.parse(text);
            } catch {
              parsed = text;
            }
            resolve({
              status: response.statusCode,
              headers: response.headers,
              body: parsed,
              text,
            });
          });
        },
      );
      request.on('error', reject);
      if (data !== null) request.write(data);
      request.end();
    });
  const cookie = (response) => response.headers['set-cookie']?.[0]?.split(';')[0] || '';
  const close = async () => {
    app.closeAllConnections();
    await new Promise((resolve) => app.close(resolve));
    db.close();
  };
  return {
    db,
    app,
    port,
    request,
    cookie,
    close,
    sid,
    admin,
    client,
  };
}

test('invite registration confirms passwords and accepts exactly eight Unicode code points', async () => {
  const { db, request, close } = await setup();
  try {
    const password = ' pass12🎬';
    const { code } = issueInvite(db);
    const body = { inviteCode: code, username: 'short_password', displayName: '新用户', password };
    const redeem = (body) =>
      request('/api/auth/redeem', { method: 'POST', body, headers: { Origin: ADMIN_ORIGIN } });

    assert.equal((await redeem(body)).body.code, 'VALIDATION_ERROR');
    const mismatch = await redeem({ ...body, confirmPassword: password.trim() });
    assert.equal(mismatch.status, 400);
    assert.equal(mismatch.body.code, 'PASSWORD_MISMATCH');
    const shortPassword = password.trim();
    assert.equal(
      (await redeem({ ...body, password: shortPassword, confirmPassword: shortPassword })).body
        .code,
      'VALIDATION_ERROR',
    );
    const registered = await redeem({ ...body, confirmPassword: password });
    assert.equal(registered.status, 201);
    assert.equal(registered.body.user.username, body.username);
  } finally {
    await close();
  }
});

test('password change requires the current session and password and rotates existing sessions', async () => {
  const { request, cookie, close } = await setup();
  try {
    const username = 'root_admin';
    const login = (password) =>
      request('/api/auth/login', {
        method: 'POST',
        body: { username, password },
        headers: { Origin: ADMIN_ORIGIN },
      });
    const current = await login(PASSWORD);
    const other = await login(PASSWORD);
    const user = current.body.user;
    const headers = { Cookie: cookie(current), 'X-Expected-User-Id': user.id };
    const newPassword = '新密码abc78';
    const body = { oldPassword: PASSWORD, newPassword, confirmNewPassword: newPassword };
    const change = (body, sessionHeaders = headers, origin = ADMIN_ORIGIN) =>
      request('/api/me/account/password', {
        method: 'POST',
        body,
        headers: { ...sessionHeaders, Origin: origin },
      });
    const readSession = (token) => request('/api/auth/session', { headers: { Cookie: token } });

    assert.equal((await change(body, {})).body.code, 'AUTH_REQUIRED');
    assert.equal(
      (await change(body, { Cookie: headers.Cookie })).body.code,
      'EXPECTED_USER_REQUIRED',
    );
    assert.equal(
      (await change(body, { ...headers, 'X-Expected-User-Id': 'another_user' })).body.code,
      'ACCOUNT_CHANGED',
    );
    assert.equal(
      (await change(body, headers, 'https://other.example')).body.code,
      'ORIGIN_FORBIDDEN',
    );
    assert.equal(
      (await change({ ...body, confirmNewPassword: undefined })).body.code,
      'VALIDATION_ERROR',
    );
    assert.equal(
      (await change({ ...body, confirmNewPassword: 'different' })).body.code,
      'PASSWORD_MISMATCH',
    );
    assert.equal(
      (await change({ ...body, newPassword: 'short77', confirmNewPassword: 'short77' })).body.code,
      'VALIDATION_ERROR',
    );
    const wrong = await change({ ...body, oldPassword: 'wrong' });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.body.code, 'INVALID_OLD_PASSWORD');
    assert.equal(wrong.headers['set-cookie'], undefined);
    assert.deepEqual((await readSession(cookie(current))).body.user, user);

    const attempts = await Promise.all([change(body), change(body)]);
    const changed = attempts.find((result) => result.status === 200);
    const rejected = attempts.find((result) => result.status === 401);
    assert.deepEqual(changed?.body, { changed: true });
    assert.equal(rejected?.body.code, 'AUTH_REQUIRED');
    assert.match(changed.headers['set-cookie'][0], /HttpOnly; SameSite=Lax/);
    assert.equal((await readSession(cookie(current))).body.user, null);
    assert.equal((await readSession(cookie(other))).body.user, null);
    assert.deepEqual((await readSession(cookie(changed))).body.user, user);
    assert.equal((await login(PASSWORD)).body.code, 'INVALID_CREDENTIALS');
    assert.deepEqual((await login(newPassword)).body.user, user);

    const wrongBody = { ...body, oldPassword: 'wrong' };
    const active = { ...headers, Cookie: cookie(changed) };
    for (let attempt = 0; attempt < 5; attempt++) {
      assert.equal((await change(wrongBody, active)).body.code, 'INVALID_OLD_PASSWORD');
    }
    const limited = await change(wrongBody, active);
    assert.equal(limited.status, 429);
    assert.equal(limited.body.code, 'RATE_LIMITED');
    assert.ok(Number(limited.headers['retry-after']) > 0);
  } finally {
    await close();
  }
});

test('ordinary members can preview and apply public Bangumi imports only to their own account', async () => {
  const { db, request, cookie, close, sid } = await setup({
    clientOverrides: {
      publicAnimeCollections: async () => ({
        total: 1,
        data: [
          { subject_id: 1, subject_type: 2, type: 3, rate: 8, comment: '收藏短评', private: false },
        ],
      }),
    },
  });
  try {
    const register = async (username) => {
      const response = await request('/api/auth/redeem', {
        method: 'POST',
        headers: { Origin: ADMIN_ORIGIN },
        body: {
          inviteCode: issueInvite(db).code,
          username,
          displayName: username,
          password: PASSWORD,
          confirmPassword: PASSWORD,
        },
      });
      assert.equal(response.status, 201);
      const id = response.body.user.id;
      return (path, method = 'GET', body) =>
        request(path, {
          method,
          body,
          headers: { Origin: ADMIN_ORIGIN, Cookie: cookie(response), 'X-Expected-User-Id': id },
        });
    };
    const owner = await register('import_owner');
    const other = await register('import_other');
    const base = '/api/me/import/bangumi';
    const guest = await request(`${base}/preview`, {
      method: 'POST',
      headers: { Origin: ADMIN_ORIGIN },
      body: { username: 'sample' },
    });
    assert.equal(guest.status, 401);
    const preview = await owner(`${base}/preview`, 'POST', { username: 'sample' });
    assert.equal(preview.status, 200);
    assert.equal((await owner('/api/me/collections')).body.total, 0);
    const options = { token: preview.body.token, overwrite: {}, approximate: false };
    assert.equal((await other(`${base}/apply`, 'POST', options)).status, 409);
    assert.equal((await owner(`${base}/apply`, 'POST', options)).body.changed, 1);
    assert.equal((await owner(`/api/me/subjects/${sid}/ratings`)).body.current.score, 8);
    assert.equal((await other('/api/me/collections')).body.total, 0);
    const notes = await owner('/api/me/notes');
    assert.equal(notes.body.items[0].published.visibility, 'private');
  } finally {
    await close();
  }
});

test('Bangumi OAuth sync covers manual progress, first impressions, and repair for the active account', async (t) => {
  const writes = [];
  let failNext = false;
  let slowCollection = false;
  const remote = { private: true, type: 3, comment: '', rate: 0 };
  let slowWrites = false;
  const { request, cookie, close, db } = await setup({
    bangumiOptions: {
      clientId: 'test-client',
      clientSecret: 'test-secret',
      encryptionKey: 'ab'.repeat(32),
      fetchImpl: async (url, options) => {
        if (url.endsWith('/oauth/access_token'))
          return Response.json({
            access_token: 'test-access',
            refresh_token: 'test-refresh',
            expires_in: 3600,
          });
        if (url.endsWith('/v0/me')) return Response.json({ id: 42, username: 'bgm-user' });
        if (slowCollection) {
          await new Promise((resolve) => setTimeout(resolve, 1000));
          return Response.json({ private: true, type: 3 });
        }
        if (slowWrites) {
          if (options.method === 'PATCH') {
            await new Promise((resolve) => setTimeout(resolve, 500));
            Object.assign(remote, JSON.parse(options.body));
            return new Response(null, { status: 204 });
          }
          return Response.json(remote);
        }
        if (options.method !== 'PATCH') {
          const ids = writes.at(-1)?.episode_id || [];
          return Response.json({
            total: ids.length,
            data: ids.map((id) => ({ episode: { id }, type: 2 })),
          });
        }
        if (failNext) {
          failNext = false;
          return new Response(null, { status: 503 });
        }
        writes.push(JSON.parse(options.body));
        return new Response(null, { status: 204 });
      },
    },
  });
  try {
    const sid = storeBundle(db, {
      subject: { id: 345, name: '同步测试', type: 2 },
      episodes: Array.from({ length: 12 }, (_, i) => ({ id: 100 + i, sort: i + 1, type: 0 })),
      characters: [],
      persons: [],
    });
    const login = await request('/api/auth/login', {
      method: 'POST',
      headers: { Origin: ADMIN_ORIGIN },
      body: { username: 'root_admin', password: PASSWORD },
    });
    assert.equal(login.status, 200);
    const headers = {
      Origin: ADMIN_ORIGIN,
      Cookie: cookie(login),
      'X-Expected-User-Id': login.body.user.id,
    };
    const start = await request('/api/me/bangumi/connect', { method: 'POST', headers, body: {} });
    const state = new URL(start.body.url).searchParams.get('state');
    const callback = '/api/integrations/bangumi/oauth/callback?code=test-code&state=' + state;
    const guest = await request(callback);
    assert.equal(guest.headers.location, '/#/settings?bangumi=failed');
    const connected = await request(callback, { headers: { Cookie: headers.Cookie } });
    assert.equal(connected.headers.location, '/#/settings?bangumi=connected');
    const status = await request('/api/me/bangumi/connection', { headers });
    const { bindingVersion } = status.body;
    assert.ok(bindingVersion);
    assert.deepEqual(status.body, {
      enabled: true,
      bindingVersion,
      connection: {
        username: 'bgm-user',
        bangumiId: 42,
        syncWatched: false,
        syncCollection: false,
        syncRating: false,
      },
    });
    const mark = (id, watched) =>
      request(`/api/me/subjects/${sid}/episodes/bgm-episode-${id}`, {
        method: 'PUT',
        headers,
        body: { watched },
      });
    assert.equal((await mark(100, true)).body.bangumiSync, undefined);
    await mark(102, false);
    db.prepare('INSERT INTO episode_progress VALUES(?,?,?,1,?)').run(
      login.body.user.id,
      sid,
      'bgm-episode-101',
      new Date().toISOString(),
    );
    await request('/api/me/bangumi/connection', {
      method: 'PUT',
      headers,
      body: { bindingVersion, syncWatched: true },
    });
    assert.equal((await mark(108, true)).body.bangumiSync.ok, true);
    const preceding = [100, 103, 104, 105, 106, 107, 108];
    assert.deepEqual(writes, [{ episode_id: preceding, type: 2 }]);
    const create = await request('/api/me/notes', {
      method: 'POST',
      headers,
      body: { subjectId: sid, episodeId: 'bgm-episode-109', scope: 'episode' },
    });
    assert.equal(create.body.bangumiSync, undefined);
    const draft = (expectedVersion, feeling) =>
      request(`/api/me/notes/${create.body.id}/draft`, {
        method: 'PUT',
        headers,
        body: { expectedVersion, feeling },
      });
    failNext = true;
    const failure = await draft(create.body.version, 'good');
    assert.equal(failure.body.bangumiSync.ok, false);
    const saved = await draft(failure.body.version, 'good');
    assert.equal(saved.body.bangumiSync.ok, true);
    assert.equal((await draft(saved.body.version, 'masterpiece')).body.bangumiSync, undefined);
    const quick = await request(`/api/me/subjects/${sid}/episodes/bgm-episode-110/quick-record`, {
      method: 'POST',
      headers,
      body: { feeling: 'good', idempotencyKey: 'oauth-quick' },
    });
    assert.equal(quick.body.bangumiSync.ok, true);
    const supplement = () =>
      request(`/api/me/subjects/${sid}/episodes/bgm-episode-110/quick-record`, {
        method: 'POST',
        headers,
        body: { feeling: 'good', idempotencyKey: 'oauth-supplement', allowWatched: true },
      });
    const extra = await supplement();
    assert.equal(extra.status, 201);
    assert.equal(extra.body.bangumiSync, undefined);
    assert.equal((await supplement()).status, 200);
    assert.equal((await mark(108, false)).body.bangumiSync, undefined);
    const repair = await request(`/api/me/bangumi/episodes/${sid}`, {
      method: 'POST',
      headers,
      body: {},
    });
    assert.equal(repair.body.ok, true);
    assert.deepEqual(writes, [
      { episode_id: preceding, type: 2 },
      { episode_id: [...preceding, 109], type: 2 },
      { episode_id: [110], type: 2 },
      { episode_id: [100, 103, 104, 105, 106, 107, 109, 110], type: 2 },
    ]);
    const titleOnly = await request('/api/me/notes', {
      method: 'POST',
      headers,
      body: { subjectId: sid, episodeId: 'bgm-episode-111', scope: 'episode', title: '第 12 集' },
    });
    assert.equal(titleOnly.body.bangumiSync, undefined);
    const published = await request(`/api/me/notes/${titleOnly.body.id}/publish`, {
      method: 'POST',
      headers,
      body: { expectedVersion: titleOnly.body.version },
    });
    assert.equal(published.body.bangumiSync?.ok, true, JSON.stringify(published.body));
    assert.deepEqual(writes.at(-1), {
      episode_id: [100, 103, 104, 105, 106, 107, 109, 110, 111],
      type: 2,
    });
    await request('/api/me/bangumi/connection', {
      method: 'PUT',
      headers,
      body: { bindingVersion, syncCollection: true },
    });
    slowCollection = true;
    const startTime = performance.now();
    const collectionResponse = await request(`/api/me/subjects/${sid}/collection`, {
      method: 'PUT',
      headers,
      body: { status: 'doing' },
    });
    const elapsed = performance.now() - startTime;
    t.diagnostic('collection API ms: ' + elapsed.toFixed(2));
    assert.equal(collectionResponse.body.bangumiSync.pending, true);
    assert.equal(collectionResponse.body.collection.status, 'doing');
    assert.ok(elapsed < 800);
    const resultUrl = `/api/me/subjects/${sid}/collection?requestId=${collectionResponse.body.bangumiSync.requestId}`;
    assert.equal((await request(resultUrl, { headers })).body.state, 'pending');
    await new Promise((resolve) => setTimeout(resolve, 1100));
    assert.equal((await request(resultUrl, { headers })).body.state, 'success');
    assert.equal((await request(resultUrl + 'x', { headers })).body.state, 'unknown');
    assert.equal(db.prepare('SELECT count(*) AS n FROM bangumi_collection_jobs').get().n, 0);
    slowCollection = false;
    slowWrites = true;
    await request('/api/me/bangumi/connection', {
      method: 'PUT',
      headers,
      body: { bindingVersion, syncRating: true },
    });
    const post = (path, body) => request(path, { method: 'POST', headers, body });
    const overall = await post('/api/me/notes', {
      subjectId: sid,
      scope: 'overall',
      body: '后台短评',
      visibility: 'private',
    });
    const started = performance.now();
    const scored = await post(`/api/me/subjects/${sid}/ratings`, { score: 9 });
    const scoreTime = performance.now();
    const review = await post(`/api/me/notes/${overall.body.id}/publish`, {
      expectedVersion: overall.body.version,
      syncReview: true,
    });
    t.diagnostic(
      `rating ${(scoreTime - started).toFixed(2)} ms, review ${(performance.now() - scoreTime).toFixed(2)} ms`,
    );
    const pending = [scored.body.bangumiSync, review.body.reviewSync];
    const jobState = async (job) =>
      (await request('/api/me/bangumi/writes/' + job.requestId, { headers })).body.state;
    for (const job of pending) assert.equal(await jobState(job), 'pending');
    assert.equal(remote.rate, 0);
    assert.equal(remote.comment, '');
    for (const job of pending) {
      for (let i = 0; i < 40 && (await jobState(job)) === 'pending'; i++)
        await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(await jobState(job), 'success');
    }
    assert.equal(remote.rate, 9);
    assert.equal(remote.comment, '后台短评');
  } finally {
    await close();
  }
});

test('invite management accepts administrators only and never lists plaintext codes', async () => {
  const { db, request, cookie, close } = await setup();
  const path = '/api/me/admin/invites';
  try {
    const requestFor = (session, path, method = 'GET', body) =>
      request(path, {
        method,
        body,
        headers: {
          Origin: ADMIN_ORIGIN,
          Cookie: cookie(session),
          'X-Expected-User-Id': session.body.user.id,
        },
      });
    assert.equal((await request(path)).status, 401);
    const member = await request('/api/auth/redeem', {
      method: 'POST',
      headers: { Origin: ADMIN_ORIGIN },
      body: {
        inviteCode: issueInvite(db).code,
        username: 'casual_member',
        displayName: '会员',
        password: PASSWORD,
        confirmPassword: PASSWORD,
      },
    });
    assert.equal((await requestFor(member, path)).status, 403);
    assert.equal((await requestFor(member, path, 'POST', { days: 7 })).status, 403);
    const admin = await request('/api/auth/login', {
      method: 'POST',
      headers: { Origin: ADMIN_ORIGIN },
      body: { username: 'root_admin', password: PASSWORD },
    });
    const panel = '/api/me/admin/dashboard';
    assert.equal((await request(panel)).status, 401);
    assert.equal((await requestFor(member, panel)).status, 403);
    assert.equal((await requestFor(member, panel, 'POST', {})).status, 403);
    assert.equal((await requestFor(member, '/api/me/avatar', 'POST', { rgb: 'bad' })).status, 400);
    assert.equal(
      (await requestFor(member, '/api/me/avatar', 'POST', { rgb: 'A'.repeat(65536) })).status,
      200,
    );
    const dash = await requestFor(admin, panel);
    assert.equal(dash.status, 200);
    assert.ok(dash.body.active >= 1);
    const { kind, id, actor } = dash.body.list.find((row) => row.kind === '头像');
    assert.equal((await requestFor(admin, panel, 'POST', { kind, id, actor })).status, 200);
    assert.equal((await requestFor(admin, panel, 'POST', { kind, id, actor })).status, 409);
    const issued = await requestFor(admin, path, 'POST', { days: 7 });
    assert.equal(issued.status, 201);
    assert.ok(issued.body.code);
    assert.equal(issued.headers['cache-control'], 'no-store');
    const list = await requestFor(admin, path);
    assert.equal(list.body.items[0].status, 'active');
    assert.equal(list.text.includes(issued.body.code), false);
    assert.equal(list.text.includes('code_hash'), false);
    const item = `${path}/${issued.body.id}`;
    assert.equal((await requestFor(admin, item, 'DELETE', {})).status, 200);
    assert.equal((await requestFor(admin, item, 'DELETE', {})).status, 409);
    assert.equal((await requestFor(admin, path)).body.items[0].status, 'revoked');
  } finally {
    await close();
  }
});

test('quick record writes one private note and one watched episode, and share cards are owner-only', async () => {
  const { db, request, cookie, close } = await setup();
  try {
    const sid = storeBundle(db, {
      subject: { id: 2, type: 2, name: '测试番剧' },
      episodes: [
        { id: 20, type: 0, sort: 1 },
        { id: 21, type: 0, sort: 2 },
      ],
      characters: [],
      persons: [],
    });
    const register = async (username) => {
      const session = await request('/api/auth/redeem', {
        method: 'POST',
        headers: { Origin: ADMIN_ORIGIN },
        body: {
          inviteCode: issueInvite(db).code,
          username,
          displayName: username,
          password: PASSWORD,
          confirmPassword: PASSWORD,
        },
      });
      assert.equal(session.status, 201);
      return (path, body) =>
        request(path, {
          method: 'POST',
          body,
          headers: {
            Origin: ADMIN_ORIGIN,
            Cookie: cookie(session),
            'X-Expected-User-Id': session.body.user.id,
          },
        });
    };
    const owner = await register('card_owner'),
      other = await register('card_other');
    const record = `/api/me/subjects/${sid}/episodes/bgm-episode-21/quick-record`;
    const payload = { feeling: 'good', body: '私密测试文字', idempotencyKey: 'quick-test' };
    const saved = await owner(record, payload);
    assert.equal(saved.status, 201);
    assert.equal(saved.body.note.draft.visibility, 'private');
    assert.equal(saved.body.note.published, null);
    assert.deepEqual(
      saved.body.progress.episodes.map(({ episode_id }) => episode_id),
      ['bgm-episode-21'],
    );
    assert.equal(saved.body.progress.history.length, 1);
    const repeated = await owner(record, payload);
    assert.equal(repeated.status, 200);
    assert.equal(repeated.body.note.id, saved.body.note.id);
    assert.equal(
      (await owner(record, { ...payload, idempotencyKey: 'new-key' })).body.code,
      'EPISODE_ALREADY_WATCHED',
    );
    const fill = { feeling: 'good', allowWatched: true, idempotencyKey: 'fill' };
    assert.equal((await owner(record, { ...fill, allowWatched: 'false' })).status, 400);
    const responses = await Promise.all([owner(record, fill), owner(record, fill)]);
    assert.deepEqual(responses.map((r) => r.status).sort(), [200, 201]);
    for (const response of responses) {
      assert.equal(response.body.note.id, responses[0].body.note.id);
      assert.equal(response.body.note.draft.visibility, 'private');
      assert.deepEqual(response.body.progress.episodes, saved.body.progress.episodes);
      assert.equal(response.body.progress.history.length, 1);
    }
    const share = '/api/me/share-card';
    const noteRequest = { kind: 'episode', noteId: saved.body.note.id };
    assert.equal((await other(share, noteRequest)).status, 404);
    assert.equal((await owner(share, { ...noteRequest, includeText: true })).body.body, undefined);
    assert.equal(
      (await owner(share, { ...noteRequest, includeText: true, includePotentialSpoilers: true }))
        .body.body,
      payload.body,
    );
    const curve = await owner(share, { kind: 'curve', subjectId: sid });
    assert.deepEqual(
      curve.body.points.map(({ feeling }) => feeling),
      [null, 'good'],
    );
  } finally {
    await close();
  }
});

test('invite HTTP contract, isolation, admin gates and closed features', async () => {
  const env = await setup();
  const { db, request, cookie, close, sid } = env;
  try {
    const guest = await request('/api/auth/session');
    assert.equal(guest.status, 200);
    assert.deepEqual(guest.body, { mode: 'invite', user: null });
    assert.equal(guest.headers['cache-control'], 'no-store');
    const anonymousPersonal = await request('/api/me/notes');
    assert.equal(anonymousPersonal.status, 401);
    assert.equal(anonymousPersonal.headers['set-cookie'], undefined);
    assert.equal((await request('/api/health', { host: 'evil.example' })).status, 403);
    assert.equal((await request('/api/health', { host: `127.0.0.1:${env.port}` })).status, 200);
    assert.equal((await request('/api/health', { host: '127.0.0.1:1' })).status, 403);
    const loginBody = { username: 'root_admin', password: PASSWORD };
    assert.equal(
      (await request('/api/auth/login', { method: 'POST', body: loginBody })).status,
      403,
    );
    assert.equal(
      (
        await request('/api/auth/login', {
          method: 'POST',
          body: loginBody,
          headers: { Origin: 'https://evil.example' },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await request('/api/auth/login', {
          method: 'POST',
          body: loginBody,
          headers: { Origin: 'null' },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await request('/api/auth/login', {
          method: 'POST',
          body: loginBody,
          headers: { Origin: ADMIN_ORIGIN, 'Content-Type': 'text/plain' },
        })
      ).status,
      400,
    );

    const retryInvite = issueInvite(db);
    db.exec(
      "CREATE TRIGGER fail_session BEFORE INSERT ON auth_sessions BEGIN SELECT RAISE(ABORT,'test failure'); END;",
    );
    const originalConsoleError = console.error;
    console.error = () => {};
    let failed;
    try {
      failed = await request('/api/auth/redeem', {
        method: 'POST',
        body: {
          inviteCode: retryInvite.code,
          username: 'retry_user',
          displayName: '重试',
          password: PASSWORD,
          confirmPassword: PASSWORD,
        },
        headers: { Origin: ADMIN_ORIGIN },
      });
    } finally {
      console.error = originalConsoleError;
    }
    assert.equal(failed.status, 500);
    db.exec('DROP TRIGGER fail_session');
    assert.equal(
      db.prepare('SELECT count(*) n FROM account_credentials WHERE username=?').get('retry_user').n,
      0,
    );
    assert.equal(
      db.prepare('SELECT used_at FROM invite_codes WHERE id=?').get(retryInvite.id).used_at,
      null,
    );
    const retried = await request('/api/auth/redeem', {
      method: 'POST',
      body: {
        inviteCode: retryInvite.code,
        username: 'retry_user',
        displayName: '重试',
        password: PASSWORD,
        confirmPassword: PASSWORD,
      },
      headers: { Origin: ADMIN_ORIGIN },
    });
    assert.equal(retried.status, 201);
    const retryCookie = cookie(retried);

    const invite = issueInvite(db);
    const redeemedA = await request('/api/auth/redeem', {
      method: 'POST',
      body: {
        inviteCode: invite.code,
        username: 'member_a',
        displayName: 'A',
        password: PASSWORD,
        confirmPassword: PASSWORD,
      },
      headers: { Origin: ADMIN_ORIGIN },
    });
    assert.equal(redeemedA.status, 201);
    assert.match(redeemedA.headers['set-cookie'][0], /^__Host-paper-screen-session=/);
    assert.match(redeemedA.headers['set-cookie'][0], /; Secure/);
    assert.match(redeemedA.headers['set-cookie'][0], /; HttpOnly/);
    assert.match(redeemedA.headers['set-cookie'][0], /; SameSite=Lax/);
    assert.match(redeemedA.headers['set-cookie'][0], /; Path=\//);
    assert.doesNotMatch(redeemedA.headers['set-cookie'][0], /Domain=/);
    const cookieA = cookie(redeemedA);
    const userA = redeemedA.body.user;

    const inviteB = issueInvite(db);
    const redeemedB = await request('/api/auth/redeem', {
      method: 'POST',
      body: {
        inviteCode: inviteB.code,
        username: 'member_b',
        displayName: 'B',
        password: PASSWORD,
        confirmPassword: PASSWORD,
      },
      headers: { Origin: ADMIN_ORIGIN },
    });
    assert.equal(redeemedB.status, 201);
    const cookieB = cookie(redeemedB);
    const userB = redeemedB.body.user;

    // Old cookie is revoked by a fresh login and the new one identifies the same user.
    const relogin = await request('/api/auth/login', {
      method: 'POST',
      body: { username: 'member_a', password: PASSWORD },
      headers: { Origin: ADMIN_ORIGIN, Cookie: cookieA },
    });
    assert.equal(relogin.status, 200);
    const freshA = cookie(relogin);
    assert.notEqual(freshA, cookieA);
    assert.equal(
      (await request('/api/auth/session', { headers: { Cookie: cookieA } })).body.user,
      null,
    );
    assert.equal(
      (await request('/api/auth/session', { headers: { Cookie: freshA } })).body.user.id,
      userA.id,
    );

    assert.equal((await request('/api/me/notes')).status, 401);
    const noExpected = await request('/api/me/notes', { headers: { Cookie: freshA } });
    assert.equal(noExpected.status, 400);
    assert.equal(noExpected.body.code, 'EXPECTED_USER_REQUIRED');
    const wrongExpected = await request('/api/me/notes', {
      headers: { Cookie: freshA, 'X-Expected-User-Id': userB.id },
    });
    assert.equal(wrongExpected.status, 409);
    assert.equal(wrongExpected.body.code, 'ACCOUNT_CHANGED');
    const me = { Cookie: freshA, 'X-Expected-User-Id': userA.id };
    const meB = { Cookie: cookieB, 'X-Expected-User-Id': userB.id };
    assert.equal((await request('/api/me/notes', { headers: me })).status, 200);
    const noOrigin = await request('/api/me/notes', {
      method: 'POST',
      headers: me,
      body: { subjectId: sid, scope: 'overall', body: 'x' },
    });
    assert.equal(noOrigin.status, 403);
    assert.equal(noOrigin.body.code, 'ORIGIN_FORBIDDEN');
    assert.equal(
      (
        await request('/api/me/notes', {
          method: 'POST',
          headers: { ...me, Origin: 'null' },
          body: { subjectId: sid, scope: 'overall', body: 'x' },
        })
      ).status,
      403,
    );

    const noteA = await request('/api/me/notes', {
      method: 'POST',
      headers: { ...me, Origin: ADMIN_ORIGIN },
      body: {
        subjectId: sid,
        episodeId: 'bgm-episode-10',
        scope: 'episode',
        body: 'A 的记录',
        feeling: 'good',
        idempotencyKey: 'same-key',
      },
    });
    assert.equal(noteA.status, 201);
    const noteB = await request('/api/me/notes', {
      method: 'POST',
      headers: { ...meB, Origin: ADMIN_ORIGIN },
      body: {
        subjectId: sid,
        scope: 'overall',
        body: 'B 的记录',
        idempotencyKey: 'same-key',
      },
    });
    assert.equal(noteB.status, 201);
    assert.notEqual(noteA.body.id, noteB.body.id);
    assert.equal((await request(`/api/me/notes/${noteA.body.id}`, { headers: meB })).status, 404);
    assert.equal(
      (
        await request(`/api/me/notes/${noteA.body.id}/draft`, {
          method: 'PUT',
          headers: { ...meB, Origin: ADMIN_ORIGIN },
          body: { expectedVersion: noteA.body.version, body: '入侵' },
        })
      ).status,
      404,
    );
    assert.equal(
      (await request(`/api/me/notes/${noteA.body.id}/history`, { headers: meB })).status,
      404,
    );
    const crossDelete = await request(`/api/me/notes/${noteA.body.id}`, {
      method: 'DELETE',
      headers: { ...meB, Origin: ADMIN_ORIGIN },
      body: { expectedVersion: noteA.body.version },
    });
    assert.equal(crossDelete.status, 404, JSON.stringify(crossDelete.body));
    assert.equal(
      (await request(`/api/me/notes/${noteA.body.id}`, { headers: me })).body.draft.body,
      'A 的记录',
    );
    assert.equal((await request('/api/me/notes', { headers: me })).body.total, 1);
    assert.equal((await request('/api/me/notes', { headers: meB })).body.total, 1);

    const watchedA = await request(`/api/me/subjects/${sid}/episodes/bgm-episode-10`, {
      method: 'PUT',
      headers: { ...me, Origin: ADMIN_ORIGIN },
      body: { watched: true, addToWatching: true },
    });
    assert.equal(watchedA.status, 200);
    assert.equal(watchedA.body.collection.status, 'doing');
    assert.equal(
      watchedA.body.episodes.find((e) => e.episode_id === 'bgm-episode-10').watched,
      true,
    );
    const shelfA = await request('/api/me/collections?status=doing', { headers: me });
    const shelfB = await request('/api/me/collections?status=doing', { headers: meB });
    assert.equal(shelfA.status, 200);
    assert.deepEqual(
      shelfA.body.items.map((item) => item.id),
      [sid],
    );
    assert.equal(shelfB.status, 200);
    assert.deepEqual(shelfB.body.items, []);
    assert.equal(
      (await request(`/api/me/subjects/${sid}/progress`, { headers: meB })).body.collection,
      null,
    );
    const ratingA = await request(`/api/me/subjects/${sid}/ratings`, {
      method: 'POST',
      headers: { ...me, Origin: ADMIN_ORIGIN },
      body: { score: 9 },
    });
    assert.equal(ratingA.status, 201);
    assert.equal(ratingA.body.current.score, 9);
    assert.equal(
      (await request(`/api/me/subjects/${sid}/ratings`, { headers: meB })).body.current,
      null,
    );
    assert.equal((await request('/api/me/trash', { headers: meB })).body.total, 0);

    const guestCalendar = await request('/api/calendar?year=2023&quarter=1');
    const guestItem = guestCalendar.body.items.find((item) => item.id === sid);
    assert.equal(guestItem.collection, null);
    assert.equal(guestItem.watched, false);
    assert.equal(guestItem.feeling, null);
    const aCalendar = await request('/api/calendar?year=2023&quarter=1', { headers: me });
    assert.equal(aCalendar.body.items.find((item) => item.id === sid).collection, 'doing');
    assert.equal(aCalendar.body.items.find((item) => item.id === sid).watched, true);
    assert.equal(aCalendar.body.items.find((item) => item.id === sid).feeling, 'good');
    const bCalendar = await request('/api/calendar?year=2023&quarter=1', { headers: meB });
    assert.equal(bCalendar.body.items.find((item) => item.id === sid).collection, null);
    assert.equal((await request('/api/calendar?following=true&year=2023&quarter=1')).status, 401);
    assert.equal(
      (
        await request('/api/calendar?following=true&year=2023&quarter=1', {
          headers: { Cookie: freshA },
        })
      ).status,
      400,
    );
    assert.equal(
      (await request('/api/calendar?following=true&year=2023&quarter=1', { headers: me })).body
        .items.length,
      1,
    );
    assert.equal(
      (await request('/api/calendar?following=true&year=2023&quarter=1', { headers: meB })).body
        .items.length,
      0,
    );

    assert.equal((await request(`/api/catalog/${sid}/impressions`)).status, 403);
    const publicDraft = await request('/api/me/notes', {
      method: 'POST',
      headers: { ...me, Origin: ADMIN_ORIGIN },
      body: { subjectId: sid, scope: 'overall', isPublic: true },
    });
    assert.equal(publicDraft.status, 201);
    const before = db.prepare('SELECT count(*) n FROM note_revisions').get().n;
    const publicPublish = await request(`/api/me/notes/${publicDraft.body.id}/publish`, {
      method: 'POST',
      headers: { ...me, Origin: ADMIN_ORIGIN },
      body: { expectedVersion: publicDraft.body.version, spoiler: false, score: 8 },
    });
    assert.equal(publicPublish.status, 403);
    assert.equal(publicPublish.body.code, 'FEATURE_DISABLED');
    assert.equal(db.prepare('SELECT count(*) n FROM note_revisions').get().n, before);
    assert.equal(
      (await request(`/api/me/notes/${publicDraft.body.id}`, { headers: me })).body.version,
      publicDraft.body.version,
    );
    assert.equal(
      db.prepare('SELECT count(*) n FROM overall_ratings WHERE user_id=?').get(userA.id).n,
      1,
    );
    const privateDraft = await request('/api/me/notes', {
      method: 'POST',
      headers: { ...me, Origin: ADMIN_ORIGIN },
      body: { subjectId: sid, scope: 'overall', body: '私密仍可用' },
    });
    assert.equal(privateDraft.status, 201);
    const privatePublish = await request(`/api/me/notes/${privateDraft.body.id}/publish`, {
      method: 'POST',
      headers: { ...me, Origin: ADMIN_ORIGIN },
      body: { expectedVersion: privateDraft.body.version },
    });
    assert.equal(privatePublish.status, 200);
    assert.equal(privatePublish.body.published.isPublic, false);
    assert.equal((await request('/api/me/backup/status', { headers: me })).status, 403);
    assert.equal(
      (
        await request('/api/me/backup/restore', {
          method: 'POST',
          headers: { ...me, Origin: ADMIN_ORIGIN },
          body: { backup: {} },
        })
      ).status,
      400,
    );
    const exported = await request('/api/me/backup', { headers: me });
    assert.equal(exported.status, 200);
    assert.equal(exported.body.owner, userA.id);
    const part = (headers, body) =>
      request('/api/me/backup/parts', {
        method: 'POST',
        headers: { ...headers, Origin: ADMIN_ORIGIN },
        body,
      });
    const stage = { start: 0, batches: [{ note_id: noteA.body.id, images: '[]' }] };
    assert.equal((await part({}, stage)).status, 401);
    const started = await part(me, stage);
    assert.equal(started.status, 200);
    const cancel = { upload: started.body.upload, cancel: true };
    assert.equal((await part(meB, cancel)).status, 409);
    assert.equal((await part(meB, { ...stage, upload: cancel.upload, start: 1 })).status, 409);
    assert.equal((await part(me, cancel)).status, 200);
    const upload = (headers, body) =>
      request('/api/me/backup/restore', {
        method: 'POST',
        headers: { ...headers, Origin: ADMIN_ORIGIN },
        body: { backup: exported.body, ...body },
      });
    const preflight = await upload(me, { dryRun: true });
    assert.equal(preflight.status, 200, preflight.text);
    assert.equal((await upload(meB, { dryRun: true })).status, 400);
    assert.equal(
      (await upload(me, { dryRun: false, choices: '', token: preflight.body.token })).status,
      200,
    );
    assert.ok(exported.body.data.notes.every((note) => note.user_id === userA.id));
    assert.equal(JSON.stringify(exported.body).includes(PASSWORD), false);

    // Public (non-personal) data remains available, while admin-only actions are gated.
    assert.equal((await request(`/api/catalog/${sid}`)).status, 200);
    assert.equal((await request('/api/posters/diagnostics')).status, 401);
    assert.equal(
      (await request('/api/posters/diagnostics', { headers: { Cookie: freshA } })).status,
      403,
    );
    const loginAdmin = await request('/api/auth/login', {
      method: 'POST',
      body: { username: 'root_admin', password: PASSWORD },
      headers: { Origin: ADMIN_ORIGIN },
    });
    assert.equal(loginAdmin.status, 200);
    const adminCookie = cookie(loginAdmin);
    assert.equal(
      (
        await request('/api/posters/diagnostics', {
          headers: { Cookie: adminCookie },
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await request('/api/posters/prefetch', {
          method: 'POST',
          headers: {
            Cookie: adminCookie,
            Origin: ADMIN_ORIGIN,
            'Content-Type': 'application/json',
          },
          body: { ids: [1] },
        })
      ).status,
      202,
    );
    assert.equal(
      (
        await request('/api/integrations/bangumi/subjects/99', {
          method: 'POST',
          headers: { ...me, Origin: ADMIN_ORIGIN },
          body: {},
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await request('/api/integrations/bangumi/subjects/99', {
          method: 'POST',
          headers: { Origin: ADMIN_ORIGIN },
          body: {},
        })
      ).status,
      401,
    );
    assert.equal(
      (
        await request('/api/integrations/bangumi/subjects/99', {
          method: 'POST',
          headers: { Cookie: adminCookie, Origin: ADMIN_ORIGIN },
          body: {},
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await request('/api/calendar?refresh=true&year=2023&quarter=1', {
          headers: { Cookie: freshA },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await request('/api/calendar?refresh=true&year=2023&quarter=1', {
          headers: { Cookie: adminCookie },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await request('/api/calendar/refresh', {
          method: 'POST',
          body: {},
          headers: { Cookie: adminCookie, Origin: ADMIN_ORIGIN },
        })
      ).status,
      200,
    );

    // Concurrent redemption of one invite creates at most one member.
    const raceInvite = issueInvite(db);
    const raceBodies = ['race_one', 'race_two'].map((username) => ({
      inviteCode: raceInvite.code,
      username,
      displayName: username,
      password: PASSWORD,
      confirmPassword: PASSWORD,
    }));
    const race = await Promise.all(
      raceBodies.map((body) =>
        request('/api/auth/redeem', {
          method: 'POST',
          body,
          headers: { Origin: ADMIN_ORIGIN },
        }),
      ),
    );
    assert.deepEqual(
      race.map((response) => response.status).sort((a, b) => a - b),
      [201, 400],
    );
    assert.equal(
      db
        .prepare('SELECT count(*) n FROM account_credentials WHERE username IN (?,?)')
        .get('race_one', 'race_two').n,
      1,
    );

    // Logout clears the cookie and revokes this server-side session.
    const logout = await request('/api/auth/logout', {
      method: 'POST',
      headers: { ...me, Origin: ADMIN_ORIGIN },
      body: {},
    });
    assert.equal(logout.status, 200);
    assert.match(logout.headers['set-cookie'][0], /Max-Age=0/);
    assert.equal(
      (await request('/api/auth/session', { headers: { Cookie: freshA } })).body.user,
      null,
    );
    assert.equal(
      (
        await request('/api/auth/logout', {
          method: 'POST',
          headers: { Origin: ADMIN_ORIGIN },
          body: {},
        })
      ).status,
      200,
    );
    assert.equal((await request('/api/auth/session', { headers: meB })).body.user.id, userB.id);
    assert.equal(
      (await request('/api/auth/session', { headers: { Cookie: retryCookie } })).body.user.username,
      'retry_user',
    );
    assert.equal(
      (
        await request('/api/auth/login', {
          method: 'POST',
          headers: { Origin: ADMIN_ORIGIN },
          body: { username: 'nobody', password: PASSWORD },
        })
      ).body.code,
      'INVALID_CREDENTIALS',
    );
    for (let i = 0; i < 5; i++) {
      await request('/api/auth/login', {
        method: 'POST',
        headers: { Origin: ADMIN_ORIGIN },
        body: { username: 'rate_limit_user', password: PASSWORD },
      });
    }
    const limited = await request('/api/auth/login', {
      method: 'POST',
      headers: { Origin: ADMIN_ORIGIN },
      body: { username: 'rate_limit_user', password: PASSWORD },
    });
    assert.equal(limited.status, 429);
    assert.equal(limited.body.code, 'RATE_LIMITED');
    assert.ok(Number(limited.headers['retry-after']) >= 1);

    // 一个来源的垃圾登录只拦自己，其他来源的正常用户仍可登录。
    const loginFrom = (address, username) =>
      request('/api/auth/login', {
        method: 'POST',
        headers: { Origin: ADMIN_ORIGIN, 'X-Forwarded-For': address },
        body: { username, password: PASSWORD },
      });
    const junk = [];
    for (let i = 0; i < 31; i++) junk.push((await loginFrom('203.0.113.1', 'junk_' + i)).status);
    assert.deepEqual([junk[0], junk[29], junk[30]], [401, 401, 429]);
    assert.equal((await loginFrom('198.51.100.1', 'retry_user')).status, 200);
  } finally {
    await close();
  }
});

test('announcements and feedback reach admins only through the admin routes', async () => {
  const { db, request, cookie, close } = await setup();
  try {
    const as = (session, path, method = 'GET', body) =>
      request(path, {
        method,
        body,
        headers: {
          Origin: ADMIN_ORIGIN,
          Cookie: cookie(session),
          'X-Expected-User-Id': session.body.user.id,
          'User-Agent': 'TestAgent/1.0',
        },
      });
    const admin = await request('/api/auth/login', {
      method: 'POST',
      headers: { Origin: ADMIN_ORIGIN },
      body: { username: 'root_admin', password: PASSWORD },
    });
    const sid = db.prepare('SELECT id FROM subjects LIMIT 1').get().id;
    const linked = storeBundle(db, {
      subject: { id: 654321, name: '续作', type: 2 },
      episodes: [],
      characters: [],
      persons: [],
    });
    const seriesPath = '/api/me/admin/series/' + sid + '/' + linked;
    assert.equal((await as(admin, seriesPath, 'PUT', { kind: 'sequel' })).status, 200);
    assert.equal(
      (await request('/api/catalog/' + linked + '/series')).body.items[0].kind,
      'prequel',
    );
    const created = await as(admin, '/api/me/admin/announcements', 'POST', {
      title: '更新',
      body: '- 新功能',
      version: 'v0.3.7',
      publish: true,
    });
    assert.equal(created.status, 201);
    const member = await request('/api/auth/redeem', {
      method: 'POST',
      headers: { Origin: ADMIN_ORIGIN },
      body: {
        inviteCode: issueInvite(db).code,
        username: 'feedback_member',
        displayName: '会员',
        password: PASSWORD,
        confirmPassword: PASSWORD,
      },
    });
    const booksPath = '/api/me/admin/handbooks';
    assert.equal((await as(admin, booksPath)).status, 200);
    assert.equal((await as(member, booksPath)).status, 403);
    assert.equal((await as(member, booksPath + '/evangelion')).status, 403);
    assert.equal((await as(member, booksPath + '/evangelion', 'PUT', {})).status, 403);
    assert.equal((await as(member, seriesPath, 'PUT', { kind: 'hidden' })).status, 403);
    // Registered after publication: no unread, no popup.
    assert.equal((await as(member, '/api/me/announcements')).body.unreadCount, 0);
    db.prepare("UPDATE users SET created_at='2000-01-01T00:00:00.000Z' WHERE id=?").run(
      member.body.user.id,
    );
    const list = await as(member, '/api/me/announcements');
    assert.equal(list.body.unreadCount, 1);
    assert.equal(list.body.items[0].version, '0.3.7');
    const read = await as(member, '/api/me/announcements', 'PUT', {
      ids: [created.body.id],
      mark: 'read',
    });
    assert.equal(read.body.unreadCount, 0);

    for (const path of ['/api/me/admin/feedback', '/api/me/admin/announcements'])
      assert.equal((await as(member, path)).status, 403);
    assert.equal(
      (await as(member, '/api/me/admin/announcements', 'POST', { title: 'x', body: 'y' })).status,
      403,
    );
    const sent = await as(member, '/api/me/feedback', 'POST', {
      kind: 'bug',
      body: '笔记保存失败',
      page: '/library',
      appVersion: 'v0.3.7',
    });
    assert.equal(sent.status, 201);
    const pendingCount = async () => (await as(admin, '/api/me/admin/dashboard')).body.openFeedback;
    assert.equal(await pendingCount(), 1);
    const inbox = await as(admin, '/api/me/admin/feedback?status=open');
    assert.equal(inbox.body.open, 1);
    assert.equal(inbox.body.items[0].user.username, 'feedback_member');
    assert.equal(inbox.body.items[0].userAgent, 'TestAgent/1.0');
    assert.equal(
      (await as(member, `/api/me/admin/feedback/${sent.body.id}`, 'PUT', { status: 'done' }))
        .status,
      403,
    );
    const handled = await as(admin, `/api/me/admin/feedback/${sent.body.id}`, 'PUT', {
      status: 'done',
      reply: '已修复，谢谢',
    });
    assert.equal(handled.status, 200);
    assert.equal(await pendingCount(), 0);
    await as(admin, `/api/me/admin/feedback/${sent.body.id}`, 'PUT', { status: 'open' });
    assert.equal(await pendingCount(), 1);
    const mine = await as(member, '/api/me/feedback');
    assert.equal(mine.body.items[0].reply, '已修复，谢谢');
    assert.equal(mine.body.items[0].userAgent, undefined);
    assert.equal(
      (await as(admin, `/api/me/admin/announcements/${created.body.id}`, 'DELETE', {})).status,
      200,
    );
  } finally {
    await close();
  }
});

async function auditSession(lab, username = 'root_admin') {
  const isAdmin = username === 'root_admin';
  const login = await lab.request('/api/auth/' + (isAdmin ? 'login' : 'redeem'), {
    method: 'POST',
    headers: { Origin: ADMIN_ORIGIN },
    body: {
      username,
      password: PASSWORD,
      ...(isAdmin
        ? {}
        : {
            displayName: username,
            inviteCode: issueInvite(lab.db).code,
            confirmPassword: PASSWORD,
          }),
    },
  });
  assert.ok([200, 201].includes(login.status));
  const id = login.body.user.id;
  return {
    id,
    call: (path, method = 'GET', body) =>
      lab.request('/api/me/' + path, {
        method,
        body,
        headers: {
          Origin: ADMIN_ORIGIN,
          Cookie: lab.cookie(login),
          'X-Expected-User-Id': id,
          'User-Agent': 'private-browser-test',
        },
      }),
  };
}

test('ADM-01 同一账号网页和设备各成功一批，重试、失败及恢复不多计，后台分来源可对账', async (t) => {
  const lab = await setup();
  t.after(lab.close);
  const admin = await auditSession(lab),
    user = await auditSession(lab, 'capture_audit');
  const device = (action, body) =>
    lab.request('/api/desktop/' + action, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + 'a'.repeat(64), Origin: ADMIN_ORIGIN },
      body,
    });
  const start = await device('start', {});
  assert.equal((await user.call('desktop/approve', 'POST', start.body)).status, 200);
  const web = {
    subjectId: lab.sid,
    episodeId: 'bgm-episode-10',
    id: crypto.randomUUID(),
    rows: [{ seconds: 1, text: '网页' }],
  };
  const native = {
    account: user.id,
    batch: { ...web, id: crypto.randomUUID(), rows: [...web.rows, { seconds: 2, text: '设备' }] },
  };
  for (let i = 0; i < 2; i++) {
    assert.equal((await user.call('companion', 'POST', web)).status, 201);
    assert.equal((await device('upload', native)).status, 200);
  }
  assert.equal((await device('upload', { ...native, account: 'another' })).status, 409);
  const { exportPersonal, restorePersonal } = await import('./backup.mjs');
  const copy = exportPersonal(lab.db, user.id);
  restorePersonal(lab.db, copy, { userId: user.id });
  assert.equal((await user.call('companion', 'POST', web)).status, 201);
  const dashboard = await admin.call('admin/dashboard');
  assert.equal(dashboard.status, 200);
  assert.deepEqual(dashboard.body.companion, { today: 2, users: 1, records: 3, month: 2 });
  assert.deepEqual(dashboard.body.companionSources, {
    web: { batches: 1, records: 1 },
    desktop: { batches: 1, records: 2 },
  });
  assert.equal((await user.call('admin/dashboard')).status, 403);
});

test('RISK-14 举报绑定公开版本和回复，区分已撤回内容，不采集上下文，处理结果仅举报人能看', async (t) => {
  const lab = await setup({ communityEnabled: true });
  t.after(lab.close);
  const admin = await auditSession(lab),
    a = await auditSession(lab, 'author_alpha'),
    b = await auditSession(lab, 'reader_beta');
  const { createNote, publishNote, saveDraft } = await import('./personal.mjs');
  function make(visibility) {
    const n = createNote(lab.db, a.id, {
      scope: 'overall',
      subjectId: lab.sid,
      body: visibility + '原版内容',
      visibility,
    });
    return publishNote(
      lab.db,
      a.id,
      n.id,
      { expectedVersion: n.version, spoiler: false, score: 8 },
      { allowFollowers: true },
    );
  }
  const pub = make('public');
  lab.db.exec(
    "CREATE TEMP TRIGGER reject_report BEFORE INSERT ON feedback_reports BEGIN SELECT RAISE(ABORT,'write failed'); END",
  );
  const { reportContent } = await import('./messages.mjs');
  assert.throws(
    () =>
      reportContent(lab.db, b.id, {
        kind: 'report',
        body: '撤销测试',
        target: { noteId: pub.id, version: pub.version },
      }),
    /write failed/,
  );
  assert.equal(lab.db.prepare('SELECT count(*) n FROM feedback').get().n, 0);
  lab.db.exec('DROP TRIGGER reject_report');
  const reply = await a.call('impressions/' + pub.id + '/replies', 'POST', { body: '原版回复' });
  assert.equal(reply.status, 201);
  const report = (n, extra = {}) =>
    b.call('feedback', 'POST', {
      kind: 'report',
      body: '举报测试',
      target: { noteId: n.id, version: n.version, ...extra },
    });
  for (const n of [make('private'), make('followers'), { ...pub, version: pub.version + 1 }]) {
    assert.equal((await report(n)).status, 404);
  }
  assert.equal((await report(pub, { replyId: crypto.randomUUID() })).status, 404);
  const first = await report(pub);
  assert.equal(first.status, 201);
  const second = await report(pub, { replyId: reply.body.id });
  assert.equal(second.status, 201);
  assert.equal((await b.call('admin/feedback')).status, 403);
  assert.equal((await a.call('feedback')).body.items.length, 0);
  const mine = await b.call('feedback');
  assert.equal(mine.body.items[0].kind, 'report');
  assert.doesNotMatch(mine.text, /原版|private-browser-test|private|followers|revision_/);
  const queue = async () => (await admin.call('admin/feedback')).body.items;
  const items = await queue();
  assert.equal(items.length, 2);
  const version = items.find((f) => f.id === first.body.id).reviewVersion;
  assert.equal(version, 1);
  assert.ok(items.every((f) => !f.page && !f.userAgent && !f.appVersion));
  const item = items.find((f) => f.id === second.body.id);
  assert.equal(item.target.body, '原版回复');
  const { kind, id, actor } = item.target;
  assert.equal((await admin.call('admin/dashboard', 'POST', { kind, id, actor })).status, 200);
  assert.equal((await admin.call('admin/dashboard', 'POST', { kind, id, actor })).status, 409);
  assert.equal((await report(pub, { replyId: id })).status, 404);
  const draft = saveDraft(lab.db, a.id, pub.id, {
    expectedVersion: pub.version,
    visibility: 'public',
    body: '新版内容',
  });
  publishNote(lab.db, a.id, pub.id, { expectedVersion: draft.version, spoiler: false, score: 8 });
  assert.ok((await queue()).every((f) => f.target === null));
  const old = items.find((f) => f.id === first.body.id).target;
  assert.equal(
    (await admin.call('admin/dashboard', 'POST', { kind: old.kind, id: old.id, actor: old.actor }))
      .status,
    409,
  );
  assert.equal(
    (
      await admin.call('admin/feedback/' + first.body.id, 'PUT', {
        status: 'done',
        expectedReviewVersion: version,
        reply: '管理员回复',
      })
    ).status,
    200,
  );
  assert.match((await b.call('feedback')).text, /管理员回复/);
  assert.equal(
    (
      await admin.call('admin/feedback/' + first.body.id, 'PUT', {
        status: 'open',
        reply: '另一窗口覆盖',
        expectedReviewVersion: version,
      })
    ).status,
    409,
  );
  assert.equal(
    (await admin.call('admin/feedback/' + first.body.id, 'PUT', { reply: '未指定版本' })).status,
    409,
  );
  assert.doesNotMatch((await b.call('feedback')).text, /另一窗口覆盖|未指定版本/);
  assert.doesNotMatch((await a.call('feedback')).text, /管理员回复/);
  const { deleteAccount } = await import('./community.mjs');
  deleteAccount(lab.db, b.id);
  assert.equal(lab.db.prepare('SELECT count(*) n FROM feedback_reports').get().n, 0);
});
test('RISK-14 举报重试按账号和意图区分，冲突不覆盖，满额后仍可找回原回执', async (t) => {
  const lab = await setup({ communityEnabled: true });
  t.after(lab.close);
  const admin = await auditSession(lab);
  const a = await auditSession(lab, 'owner_test');
  const b = await auditSession(lab, 'reader_retry');
  const c = await auditSession(lab, 'reader_other');
  const { createNote, publishNote } = await import('./personal.mjs');
  const note = createNote(lab.db, a.id, {
    scope: 'overall',
    subjectId: lab.sid,
    body: '公开内容',
    visibility: 'public',
  });
  const pub = publishNote(lab.db, a.id, note.id, {
    expectedVersion: note.version,
    spoiler: false,
    score: 8,
  });
  const reply = await a.call('impressions/' + pub.id + '/replies', 'POST', { body: '回复' });
  const target = { noteId: pub.id, version: pub.version };
  const data = { kind: 'report', body: '理由甲', target, idempotencyKey: crypto.randomUUID() };
  const send = (reader, extra = {}) => reader.call('feedback', 'POST', { ...data, ...extra });
  const count = () => lab.db.prepare('SELECT count(*) n FROM feedback_reports').get().n;
  const [first, again] = await Promise.all([send(b), send(b)]);
  assert.equal(first.status, 201);
  assert.equal(again.status, 201);
  assert.equal(first.body.id, again.body.id);
  assert.equal(count(), 1);
  assert.equal((await send(b, { body: '理由乙' })).status, 409);
  assert.equal((await send(b, { target: { ...target, replyId: reply.body.id } })).status, 409);
  for (const idempotencyKey of ['', null, 42, 'x'.repeat(200)])
    assert.equal((await send(b, { idempotencyKey })).status, 400);
  assert.equal(count(), 1);
  const independent = await send(c);
  assert.equal(independent.status, 201);
  assert.notEqual(independent.body.id, first.body.id);
  assert.equal(
    (
      await admin.call('admin/feedback/' + first.body.id, 'PUT', {
        status: 'done',
        expectedReviewVersion: 1,
        reply: '已处理',
      })
    ).status,
    200,
  );
  for (let i = 0; i < 9; i++)
    assert.equal((await send(b, { idempotencyKey: crypto.randomUUID() })).status, 201);
  assert.equal((await send(b, { idempotencyKey: crypto.randomUUID() })).status, 429);
  assert.equal((await send(b)).body.id, first.body.id);
  assert.equal(count(), 11);
  const mine = await b.call('feedback');
  assert.equal(mine.body.items.find((item) => item.id === first.body.id).reply, '已处理');
  assert.ok(!mine.text.includes(data.idempotencyKey));
  assert.equal((await c.call('feedback')).body.items.length, 1);
});

test('RISK-14 社区关闭仍可反馈，拒绝举报，不接受伪造的目标', async (t) => {
  const lab = await setup();
  t.after(lab.close);
  const user = await auditSession(lab);
  assert.equal(
    (
      await user.call('feedback', 'POST', {
        kind: 'report',
        body: '测试',
        target: { noteId: 'missing', version: 1 },
      })
    ).status,
    403,
  );
  assert.equal(
    (await user.call('feedback', 'POST', { kind: 'bug', body: '测试', target: {} })).status,
    400,
  );
  assert.equal(
    (await user.call('feedback', 'POST', { kind: 'bug', body: '正常测试' })).status,
    201,
  );
});

test('授权回调按固定阶段计数，兼容 303，不记录回调参数或外站身份', async (t) => {
  let fail = '';
  const lab = await setup({
    bangumiOptions: {
      clientId: 'client',
      clientSecret: 'test',
      encryptionKey: 'ab'.repeat(32),
      fetchImpl: async (url) => {
        if (fail && url.endsWith(fail)) throw Error('private-exception');
        return Response.json(
          url.endsWith('/v0/me')
            ? { id: 42, username: 'private-profile' }
            : { access_token: 'private-token', expires_in: 3600 },
        );
      },
    },
  });
  t.after(lab.close);
  const login = await lab.request('/api/auth/login', {
    method: 'POST',
    headers: { Origin: ADMIN_ORIGIN },
    body: { username: 'root_admin', password: PASSWORD },
  });
  const headers = {
    Origin: ADMIN_ORIGIN,
    Cookie: lab.cookie(login),
    'X-Expected-User-Id': login.body.user.id,
  };
  const start = async () =>
    (await lab.request('/api/me/bangumi/connect', { method: 'POST', headers, body: {} })).body;
  const states = [];
  async function finish(state, query = 'code=private-code', h = headers) {
    const res = await lab.request(
      '/api/integrations/bangumi/oauth/callback?state=' + state + '&' + query,
      { headers: h },
    );
    assert.equal(res.status, 303);
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.doesNotMatch(res.headers.location, /private/);
    return res.headers.location;
  }
  for (const step of ['deny', '/oauth/access_token', '/v0/me', '']) {
    fail = step;
    const auth = await start();
    const state = new URL(auth.url).searchParams.get('state');
    states.push(state);
    if (step === 'deny') {
      await finish(state, undefined, {});
      await finish('private-mismatch');
      await finish(state, 'error=access_denied&error_description=private-description');
    } else {
      if (!step) assert.equal((await start()).url, auth.url);
      const url = await finish(state);
      assert.ok(url.startsWith('/#/settings?bangumi=' + (step ? 'failed' : 'connected')));
    }
  }
  const result = await lab.request('/api/me/admin/dashboard', { headers });
  const stats = result.body.bangumiOAuth;
  assert.deepEqual(stats, {
    starts: 4,
    reused: 1,
    callbacks: 6,
    connected: 1,
    failed: 5,
    byCode: {
      BGM_AUTH_NO_SESSION: 1,
      BGM_AUTH_STATE: 1,
      BGM_AUTH_DENIED: 1,
      BGM_AUTH_EXCHANGE: 1,
      BGM_AUTH_PROFILE: 1,
      BGM_AUTH_CONNECTED: 1,
    },
  });
  const logs = lab.db.prepare('SELECT * FROM operations').all();
  const data = JSON.stringify(logs);
  assert.ok(!data.includes('private-') && !states.some((state) => data.includes(state)));
  assert.equal(logs.find((r) => r.code === 'BGM_AUTH_NO_SESSION').actor, null);
  assert.equal(logs.find((r) => r.code === 'BGM_AUTH_STATE').actor, null);
  assert.equal(logs.find((r) => r.code === 'BGM_AUTH_DENIED').actor, login.body.user.id);
  assert.equal(logs.find((r) => r.code === 'BGM_AUTH_EXCHANGE').actor, login.body.user.id);
  const member = await auditSession(lab, 'oauth_stats_member');
  assert.equal((await member.call('admin/dashboard')).status, 403);
});

test('预览校验、未绑定、网络故障与上游状态均可辨认，日志不含原始输入', async (t) => {
  const lab = await setup({
    clientOverrides: {
      publicAnimeCollections: async (name) => {
        if (name === 'private_user') throw new TypeError('private-network-info');
        throw Object.assign(Error('private-detail'), { status: 404 });
      },
    },
    bangumiOptions: { clientId: 'client', clientSecret: 'secret', encryptionKey: 'ab'.repeat(32) },
  });
  t.after(lab.close);
  const admin = await auditSession(lab);
  const user = await auditSession(lab, 'import_tester');
  const read = (body) => user.call('import/bangumi/preview', 'POST', body);
  for (const [body, status, code] of [
    [{ username: 'private display name' }, 400, 'BGM_SOURCE_INVALID'],
    [{ authorized: true }, 409, 'BGM_LINK_REQUIRED'],
    [{ username: 'private_user' }, 502, 'BGM_READ_NETWORK'],
    [{ username: 'private_missing' }, 422, 'BGM_USER_MISSING'],
  ]) {
    const result = await read(body);
    assert.equal(result.status, status);
    assert.equal(result.body.code, code);
    assert.doesNotMatch(JSON.stringify(result.body), /private/);
    const log = lab.db
      .prepare('SELECT * FROM operations WHERE actor=? ORDER BY id DESC LIMIT 1')
      .get(user.id);
    assert.equal(log.code, code);
    if (status === 422) assert.equal(log.upstream, 404);
  }
  const dashboard = await admin.call('admin/dashboard');
  assert.doesNotMatch(JSON.stringify(dashboard.body.errors), /private/);
});

async function bindingLab(t) {
  const site = { id: 42, reads: 0, refresh: 0, denied: false, rejectRefresh: false };
  const page = {
    total: 1,
    data: [{ subject_id: 1, subject_type: 2, type: 3, private: true, subject: { name: 'sample' } }],
  };
  const lab = await setup({
    clientOverrides: { publicAnimeCollections: async () => ({ total: 0, data: [] }) },
    bangumiOptions: {
      clientId: 'test',
      clientSecret: 'synthetic',
      encryptionKey: 'ab'.repeat(32),
      fetchImpl: async (url, options) => {
        if (url.endsWith('/oauth/access_token')) {
          if (options.body.get('grant_type') === 'refresh_token') {
            site.refresh++;
            if (site.rejectRefresh) return Response.json({}, { status: 400 });
          }
          return Response.json({
            access_token: 'test-access',
            refresh_token: 'test-refresh',
            expires_in: 3600,
          });
        }
        if (url.endsWith('/v0/me'))
          return Response.json({ id: site.id, username: 'sample_' + site.id });
        if (url.endsWith('/collections/1/episodes?limit=100&offset=0')) {
          site.episodeRead.resolve(options.signal);
          await site.episodes.promise;
          return Response.json({ total: 1, data: [{ episode: { id: 10 }, type: 2 }] });
        }
        if (url.includes('/collections?')) {
          site.reads++;
          if (site.denied) return Response.json({}, { status: 401 });
          if (site.hold) {
            site.started.resolve(options.signal);
            await site.hold.promise; // deliberately ignores abort, simulating late data
          }
          return Response.json(page);
        }
        throw Error('unexpected request');
      },
    },
  });
  t.after(lab.close);
  async function session() {
    const login = await lab.request('/api/auth/login', {
      method: 'POST',
      headers: { Origin: ADMIN_ORIGIN },
      body: { username: 'root_admin', password: PASSWORD },
    });
    const headers = {
      Origin: ADMIN_ORIGIN,
      Cookie: lab.cookie(login),
      'X-Expected-User-Id': login.body.user.id,
    };
    const call = (path, method = 'GET', body) =>
      lab.request('/api/me/' + path, { method, body, headers });
    const state = async () => (await call('bangumi/connection')).body;
    const connect = (bindingVersion) => call('bangumi/connect', 'POST', { bindingVersion });
    const bind = async (id) => {
      site.id = id;
      const start = await connect((await state()).bindingVersion);
      assert.equal(start.status, 200);
      const nonce = new URL(start.body.url).searchParams.get('state');
      const result = await lab.request(
        '/api/integrations/bangumi/oauth/callback?code=test&state=' + nonce,
        { headers },
      );
      assert.equal(result.headers.location, '/#/settings?bangumi=connected');
      return (await state()).bindingVersion;
    };
    return {
      state,
      connect,
      bind,
      put: (bindingVersion, settings) =>
        call('bangumi/connection', 'PUT', { bindingVersion, ...settings }),
      unlink: (bindingVersion) => call('bangumi/connection', 'DELETE', { bindingVersion }),
      preview: (bindingVersion) =>
        call('import/bangumi/preview', 'POST', { authorized: true, bindingVersion }),
      publicRead: () => call('import/bangumi/preview', 'POST', { username: 'sample' }),
      apply: (token, bindingVersion, exact = false) =>
        call('import/bangumi/apply', 'POST', {
          token,
          bindingVersion,
          overwrite: {},
          approximate: false,
          exact,
        }),
    };
  }
  const a = await session(),
    b = await session();
  const version = await a.bind(42);
  return { a, b, site, version, db: lab.db };
}

test('异端换绑，缺版本和旧版本都不能读私密、改开关、重授权或解绑', async (t) => {
  const { a, b, version, db, site } = await bindingLab(t);
  const old = await a.preview(version);
  const next = await b.bind(84);
  assert.equal(old.status, 200);
  assert.ok(version && next && version !== next);
  for (const stale of [undefined, null, version]) {
    for (const res of [
      await a.preview(stale),
      await a.put(stale, { syncRating: true }),
      await a.unlink(stale),
      await a.connect(stale),
    ]) {
      assert.equal(res.status, 409);
      assert.equal(res.body.code, 'BGM_BINDING_CHANGED');
    }
  }
  assert.equal((await a.apply(old.body.token, version)).status, 409);
  assert.equal(site.reads, 1);
  const state = await b.state();
  assert.equal(state.connection.bangumiId, 84);
  assert.equal(state.connection.syncRating, false);
  const current = await b.preview(next);
  assert.equal(current.body.bindingVersion, next);
  assert.equal(current.body.username, 'sample_84');
  for (const stale of [undefined, version])
    assert.equal((await a.apply(current.body.token, stale)).body.code, 'BGM_BINDING_CHANGED');
  const count = () => db.prepare('SELECT count(*) n FROM collections').get().n;
  assert.equal(count(), 0);
  assert.equal((await b.apply(current.body.token, next)).status, 200);
  assert.equal(count(), 1);
  const logs = db.prepare('SELECT * FROM operations').all();
  assert.deepEqual(
    logs.filter((row) => row.code === 'BGM_AUTH_STARTED').map((row) => row.action),
    ['发起 Bangumi 授权', '发起 Bangumi 授权'],
  );
  assert.ok(!JSON.stringify(logs).includes(version));
});

test('连续同号授权保留三个独立选择，换号或解绑重绑关闭，旧预览作废', async (t) => {
  const { a, b, version, db } = await bindingLab(t);
  const flags = { syncRating: true, syncCollection: true, syncWatched: true };
  assert.equal((await a.put(version, flags)).status, 200);
  const first = await a.preview(version);
  const newer = await b.bind(42);
  assert.notEqual(newer, version);
  const check = async (settings) => {
    const { connection } = await b.state();
    for (const key in settings) assert.equal(connection[key], settings[key]);
  };
  await check(flags);
  assert.equal((await a.apply(first.body.token, version)).status, 409);
  await a.put(newer, { syncWatched: false });
  const partial = await b.bind(42);
  await check({ ...flags, syncWatched: false });
  const prior = await a.preview(partial);
  assert.equal((await b.unlink(partial)).status, 200);
  const rebound = await b.bind(42);
  assert.notEqual(rebound, partial);
  const off = { syncRating: false, syncCollection: false, syncWatched: false };
  await check(off);
  assert.equal((await a.apply(prior.body.token, rebound)).status, 409);
  assert.equal(db.prepare('SELECT count(*) n FROM collections').get().n, 0);
  await b.put(rebound, flags);
  await b.bind(84);
  await check(off);
});

test('解绑和换绑立即释放旧私密预览，迟到页不能覆盖新的公开计划', async (t) => {
  const { a, b, version, site } = await bindingLab(t);
  let active = version;
  for (const next of [null, 84]) {
    site.hold = Promise.withResolvers();
    site.started = Promise.withResolvers();
    const pending = a.preview(active);
    const signal = await Promise.race([site.started.promise, pending.then(() => null)]);
    try {
      assert.ok(signal);
      if (next) await b.bind(next);
      else assert.equal((await b.unlink(active)).status, 200);
      assert.ok(signal.aborted);
      const current = await b.publicRead();
      assert.equal(current.status, 200);
      assert.equal((await pending).body.code, 'BGM_BINDING_CHANGED');
      site.hold.resolve();
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal((await b.apply(current.body.token)).status, 200);
    } finally {
      site.hold.resolve();
      await pending;
    }
    if (!next) active = await b.bind(42);
  }
});

test('正常续期不改变绑定版本，撤销和续期拒绝返回固定授权码', async (t) => {
  const { a, version, db, site } = await bindingLab(t);
  const before = await a.preview(version);
  db.exec('UPDATE bangumi_connections SET expires_at=0');
  assert.equal((await a.apply(before.body.token, version)).status, 200);
  assert.equal(site.refresh, 1);
  assert.equal((await a.state()).bindingVersion, version);
  site.denied = true;
  const expired = await a.preview(version);
  assert.equal(expired.body.code, 'BGM_REAUTH_REQUIRED');
  assert.equal(expired.status, 401);
  site.denied = false;
  site.rejectRefresh = true;
  db.exec('UPDATE bangumi_connections SET expires_at=0');
  const rejected = await a.preview(version);
  assert.equal(rejected.body.code, 'BGM_REAUTH_REQUIRED');
  assert.equal(rejected.status, 401);
  assert.equal((await a.state()).connection.bangumiId, 42);
  assert.equal((await a.publicRead()).status, 200);
});

test('确认导入在途换绑，守住任务名额且旧计划不能落库', async (t) => {
  const { a, b, version, db, site } = await bindingLab(t);
  const preview = await a.preview(version);
  site.episodeRead = Promise.withResolvers();
  site.episodes = Promise.withResolvers();
  const applying = a.apply(preview.body.token, version, true);
  const signal = await Promise.race([site.episodeRead.promise, applying.then(() => null)]);
  try {
    assert.ok(signal);
    await b.bind(84);
    assert.equal(signal.aborted, false);
    assert.equal((await b.publicRead()).body.code, 'IMPORT_BUSY');
  } finally {
    site.episodes.resolve();
  }
  assert.equal((await applying).body.code, 'BGM_BINDING_CHANGED');
  for (const table of ['collections', 'episode_progress', 'bangumi_private_subjects'])
    assert.equal(db.prepare('SELECT count(*) n FROM ' + table).get().n, 0);
  assert.equal((await b.publicRead()).status, 200);
});
