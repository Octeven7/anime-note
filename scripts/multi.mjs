import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { createAdminAccount, createAuthService, issueInvite } from '../server/auth.mjs';
import { storeBundle } from '../server/catalog.mjs';
import { startDev } from './dev.mjs';

const origin = 'http://127.0.0.1:5183';
Object.assign(process.env, {
  NODE_ENV: 'development',
  APP_MODE: 'invite',
  APP_ORIGIN: origin,
  WEB_PORT: '5183',
  API_PORT: '3183',
  AUTH_ALLOW_INSECURE_LOOPBACK: 'true',
  APP_COMMUNITY_ENABLED: 'true',
  APP_PUBLIC_SIGNUP_ENABLED: 'false',
  AUTH_EMAIL_RESEND_API_KEY: '',
  BANGUMI_TOKEN: '',
  BANGUMI_OAUTH_CLIENT_ID: '',
  BANGUMI_OAUTH_CLIENT_SECRET: '',
  BANGUMI_OAUTH_ENCRYPTION_KEY: '',
});
const password = randomBytes(15).toString('hex');
const members = Array.from({ length: 5 }, (_, i) => 'demo' + (i + 1));
let subjectId;
async function prepareDemo(db, config) {
  const auth = createAuthService(db, { config });
  await createAdminAccount(db, { username: 'demo_admin', displayName: '测试管理员', password });
  for (const username of members)
    await auth.redeem({
      username,
      displayName: '测试用户' + username.at(-1),
      password,
      confirmPassword: password,
      inviteCode: issueInvite(db).code,
    });
  db.exec('DELETE FROM auth_sessions; DELETE FROM activity');
  // Copy only catalog fields. Never migrate or attach the user's database.
  const file = 'data/anime-note.sqlite';
  if (existsSync(file)) {
    const source = new DatabaseSync(file, { readOnly: true });
    try {
      const episodes = source.prepare(
        'SELECT bangumi_id id,sort,type,name,name_cn,air_date airdate FROM episodes WHERE subject_id=? ORDER BY sort LIMIT 60',
      );
      for (const row of source
        .prepare(
          `SELECT id localId,bangumi_id id,name,name_cn,air_date date,summary,platform,image_url FROM subjects s WHERE nsfw=0 AND EXISTS (SELECT 1 FROM episodes e WHERE e.subject_id=s.id) ORDER BY rating_count DESC LIMIT 40`,
        )
        .all()) {
        const id = storeBundle(db, {
          subject: { ...row, type: 2, images: { large: row.image_url } },
          episodes: episodes.all(row.localId),
          characters: [],
          persons: [],
        });
        subjectId ??= id;
      }
    } finally {
      source.close();
    }
  }
  if (!subjectId)
    subjectId = storeBundle(db, {
      subject: { id: 400602, type: 2, name: '测试番剧' },
      episodes: [],
      characters: [],
      persons: [],
    });
  console.log('测试片库', db.prepare('SELECT count(*) n FROM subjects').get().n, '部');
}

async function check() {
  const url = origin + '/api';
  const login = async (username) => {
    const response = await fetch(url + '/auth/login', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    assert.equal(response.status, 200);
    const cookie = response.headers.get('set-cookie').split(';')[0];
    const { user } = await response.json();
    return async (path, method = 'GET', body, status = 200) => {
      const r = await fetch(url + path, {
        method,
        headers: {
          Origin: origin,
          Cookie: cookie,
          'X-Expected-User-Id': user.id,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      assert.equal(r.status, status, method + ' ' + path + ' returned ' + r.status);
      return r.json();
    };
  };
  const admin = await login('demo_admin'),
    users = [];
  for (const name of members) users.push(await login(name));
  const [a, b] = users,
    panel = '/me/admin/dashboard';
  assert.equal((await a('/auth/session')).mode, 'invite');
  await b(panel, 'GET', undefined, 403);
  const note = await a(
    '/me/notes',
    'POST',
    { subjectId, scope: 'overall', visibility: 'private', body: 'private-demo' },
    201,
  );
  await b('/me/notes/' + note.id, 'GET', undefined, 404);
  const dashboard = await admin(panel);
  assert.equal(dashboard.users, 5);
  assert.equal(dashboard.active, 5);
  assert.ok(!JSON.stringify(dashboard).includes('private-demo'));
  const pub = await a(
    '/me/notes',
    'POST',
    { subjectId, scope: 'overall', visibility: 'public', body: 'public-demo' },
    201,
  );
  await a('/me/notes/' + pub.id + '/publish', 'POST', {
    expectedVersion: pub.version,
    spoiler: false,
    score: 8,
  });
  await b('/me/impressions/' + pub.id + '/like', 'PUT', {});
  await b('/me/impressions/' + pub.id + '/replies', 'POST', { body: 'test' }, 201);
  assert.equal((await a('/me/notifications')).unreadCount, 2);
  const { id, kind, actor } = (await admin(panel)).list.find((x) => x.body === 'public-demo');
  await admin(panel, 'POST', { id, kind, actor });
  assert.equal((await b('/catalog/' + subjectId + '/impressions')).total, 0);
  for (const call of users) {
    await call('/me/subjects/' + subjectId + '/ratings', 'POST', { score: 8 }, 201);
    await call('/me/preferences', 'PUT', { shareRatings: true });
  }
  const score = await a('/catalog/' + subjectId + '/community-rating');
  assert.equal(score.count, 5);
  assert.equal(score.score, 8);
  if (process.argv.includes('--rates')) {
    const base = '/me/subjects/' + subjectId;
    const before = (await admin(panel)).rates;
    const counts = { draft: 0, rating: 0, collection: 0 };
    await Promise.all(
      users.map(async (call, index) => {
        let saved = await call(
          '/me/notes',
          'POST',
          { subjectId, scope: 'overall', visibility: 'private', body: 'test' },
          201,
        );
        const path = '/me/notes/' + saved.id;
        for (let i = 0; i < 20; i++) {
          const body = 'save-' + index + '-' + i;
          saved = await call(path + '/draft', 'PUT', { expectedVersion: saved.version, body });
          assert.equal((await call(path)).draft.body, body);
          counts.draft++;
          const score = ((i + index) % 10) + 1;
          await call(base + '/ratings', 'POST', { score }, 201);
          assert.equal((await call(base + '/ratings')).current.score, score);
          counts.rating++;
          const status = i % 2 ? 'doing' : 'hold';
          await call(base + '/collection', 'PUT', { status });
          assert.equal((await call(base + '/progress')).collection.status, status);
          counts.collection++;
        }
      }),
    );
    assert.deepEqual(counts, { draft: 100, rating: 100, collection: 100 });
    const after = (await admin(panel)).rates;
    for (const key of ['total', 'ok']) {
      assert.equal(after.write[key] - before.write[key], 305);
      assert.equal(after.read[key] - before.read[key], 300);
    }
    assert.equal(after.watched.total, 0);
    console.log('PASS verified writes', counts);
  }
  console.log(
    'PASS schema',
    (await a('/health')).schemaVersion,
    '· 6 sessions · isolation · admin · moderation · like/reply · notifications · community rating',
  );
}
const demo = await startDev({ prepareDemo });
if (process.argv.includes('--check')) {
  try {
    await check();
  } finally {
    await demo.close();
  }
} else {
  console.log('仅本机临时测试，关闭窗口即清空。请勿输入真实资料。');
  console.log('管理员 demo_admin   普通账号 demo1 至 demo5');
  console.log('本次共用测试密码', password);
  console.log('用普通窗口和隐私窗口分别登录。Ctrl+C 停止服务。');
  process.once('SIGINT', () => void demo.close());
  demo.openBrowser();
}
