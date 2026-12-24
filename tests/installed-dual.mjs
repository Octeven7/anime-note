// Installed extension, real isolated browser storage, local web build and SQLite.
// The document origins match the manifest. No HTTP request is forwarded off loopback.
import { execFileSync } from 'node:child_process';
import { reportCheck } from '../scripts/script-results.mjs';
import { listenLoopback } from './loopback.mjs';
import { mkdtempDisposableSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { launchProfile, openPopup } from './installed-profile.mjs';
import { webBundle } from './companion-lab.mjs';
import { openDatabase } from '../server/database.mjs';
import { createApp } from '../server/app.mjs';
import { issueInvite } from '../server/auth.mjs';
import { storeBundle } from '../server/catalog.mjs';
import { getNote } from '../server/personal.mjs';
import { companionImages } from '../server/companion.mjs';

const version = JSON.parse(readFileSync('companion/manifest.json')).version;
const site = 'https://dangonote.com',
  videoURL = 'https://www.bilibili.com/video/BV1TEST00000/';
const bundle = await webBundle();
mkdirSync('artifacts/regression', { recursive: true });
const scratch = mkdtempDisposableSync(resolve('artifacts/regression/dual-'));
const db = openDatabase(':memory:');
const subjectId = storeBundle(db, {
  subject: { id: 101, type: 2, name: '测试动画', eps: 1 },
  episodes: [{ id: 102, sort: 1, type: 0, name: '第一集' }],
  characters: [],
  persons: [],
});
const app = createApp({
  db,
  client: {},
  config: {
    mode: 'invite',
    appOrigin: site,
    secureCookies: true,
    allowInsecureLoopback: true,
    communityEnabled: false,
  },
  releaseNotes: [],
});
await listenLoopback(app);
const local = 'http://127.0.0.1:' + app.address().port;
const contexts = [],
  errors = [];
const password = crypto.randomUUID();
async function login(username, first = false) {
  const data = first
    ? {
        username,
        password,
        confirmPassword: password,
        displayName: username,
        inviteCode: issueInvite(db).code,
      }
    : { username, password };
  const res = await fetch(local + '/api/auth/' + (first ? 'redeem' : 'login'), {
    method: 'POST',
    headers: { Origin: site, 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    redirect: 'error',
  });
  assert.equal(res.status, first ? 201 : 200, 'login ' + res.status);
  const [name, value] = res.headers.getSetCookie()[0].split(';')[0].split('=');
  return {
    user: (await res.json()).user.id,
    cookie: { name, value, url: site + '/', secure: true, httpOnly: true, sameSite: 'Lax' },
  };
}
async function until(fn, reason) {
  const end = Date.now() + 12000;
  do {
    const value = await fn();
    if (value) return value;
    await sleep(60);
  } while (Date.now() < end);
  throw Error(reason);
}
async function setup(channel, account) {
  const plugin = join(scratch.path, channel + '-extension');
  mkdirSync(plugin);
  execFileSync('tar.exe', [
    '-xf',
    resolve('public/dango-companion-' + version + '.zip'),
    '-C',
    plugin,
  ]);
  const context = await launchProfile(channel, join(scratch.path, channel), plugin);
  contexts.push(context);
  context.setDefaultTimeout(12000);
  context.on('page', (p) => p.on('pageerror', (e) => errors.push(e.message)));
  const lab = { context, posts: 0, lost: 0 };
  await context.route(/^https?:/, async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (req.url() === videoURL)
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><title>动画 101</title><video width="640" height="360" muted></video>',
      });
    if (url.origin !== site) return route.abort();
    if (!url.pathname.startsWith('/api/')) {
      const body = bundle.get(url.pathname === '/' ? '/index.html' : url.pathname);
      if (!body) return route.fulfill({ status: 404, body: '' });
      return route.fulfill({
        body,
        contentType: url.pathname.endsWith('.js')
          ? 'text/javascript'
          : url.pathname.endsWith('.css')
            ? 'text/css'
            : 'text/html; charset=utf-8',
      });
    }
    const headers = await req.allHeaders();
    const upload = url.pathname === '/api/me/companion' && req.method() === 'POST';
    if (upload) lab.posts++;
    const response = await fetch(local + url.pathname + url.search, {
      method: req.method(),
      redirect: 'manual',
      body: req.postDataBuffer() || undefined,
      headers: Object.fromEntries(
        Object.entries(headers).filter(([k]) =>
          ['cookie', 'content-type', 'x-expected-user-id', 'origin'].includes(k),
        ),
      ),
    });
    const body = Buffer.from(await response.arrayBuffer());
    if (upload && response.ok && lab.drop) {
      lab.drop = false;
      lab.lost++;
      return route.abort();
    }
    return route.fulfill({
      status: response.status,
      body,
      contentType: response.headers.get('content-type') || 'application/json',
    });
  });
  const { page, id } = await openPopup(context, channel, plugin, version);
  const player = await context.newPage();
  await player.goto(videoURL);
  await player.evaluate(
    async (color) => {
      const c = document.createElement('canvas'),
        ctx = c.getContext('2d'),
        v = document.querySelector('video');
      v.srcObject = c.captureStream(10);
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 300, 150);
      await v.play();
    },
    channel === 'chrome' ? 'red' : 'blue',
  );
  const read = async () =>
    page.evaluate(async () =>
      Object.values(await chrome.storage.local.get(null))
        .filter((b) => b?.rows)
        .sort((a, b) => a.id.localeCompare(b.id)),
    );
  const mark = async () => {
    const r = await page.evaluate(async (url) => {
      const [tab] = await chrome.tabs.query({ url });
      return chrome.tabs.sendMessage(tab.id, { type: 'mark', quality: 720 });
    }, videoURL);
    assert.ok(r.ok, r.error);
  };
  for (let i = 0; i < 25; i++) await mark();
  const full = await read();
  assert.equal(full.length, 1);
  assert.equal(full[0].rows.length, 25);
  await mark();
  const split = await read();
  assert.deepEqual(
    split.map((b) => b.rows.length).sort((a, b) => b - a),
    [25, 1],
  );
  assert.deepEqual(split.find((b) => b.id === full[0].id).rows, full[0].rows);
  assert.ok(split.every((b) => b.rows.every((r) => r.image.startsWith('data:image/jpeg;base64,'))));
  const batch = split.find((b) => b.rows.length === 1);
  const tab = await page.evaluate(async () => (await chrome.tabs.getCurrent()).id);
  // Seed the pending queue separately from capture; keep the actual JPEG and batch ID.
  const rows = Array.from({ length: 5 }, (_, i) => ({
    id: i === 0 ? batch.id : crypto.randomUUID(),
    tab,
    site,
    sealed: i !== 3,
    owner: account.user,
    binding: {
      site,
      subjectId,
      episodeId: 'bgm-episode-102',
      account: account.user,
      label: '测试动画 第1话',
    },
    rows: [
      {
        ...batch.rows[0],
        id: crypto.randomUUID(),
        seconds: 12 + i,
        text: channel + ' 第' + i + '帧',
      },
    ],
  }));
  rows[0].tab = batch.tab;
  await page.evaluate(async (batches) => {
    await chrome.storage.local.clear();
    await chrome.storage.local.set(Object.fromEntries(batches.map((b) => ['batch:' + b.id, b])));
  }, rows);
  const edit = await page.evaluate(
    (b) =>
      chrome.runtime.sendMessage({
        type: 'edit',
        id: b.id,
        mark: b.rows[0].id,
        text: '改写·第四批',
        seconds: 77,
      }),
    rows[3],
  );
  assert.ok(edit.ok, edit.error);
  const before = await read();
  assert.equal(before.find((b) => b.id === rows[3].id).rows[0].text, '改写·第四批');
  assert.equal(before.find((b) => b.id === rows[3].id).rows[0].seconds, 77);
  await mark();
  await until(async () => {
    for (const f of player.frames())
      if (
        f.url().startsWith('chrome-extension://' + id + '/panel.html') &&
        (await f.getByText('请先清理未同步记录，再截图。').isVisible())
      )
        return true;
  }, channel + ' missing limit prompt');
  assert.deepEqual(await read(), before);
  const url = site + '/#/subject/' + subjectId + '?watchBatch=' + batch.id;
  const web = await context.newPage();
  const open = async (auth) => {
    await context.clearCookies();
    await context.addCookies([auth.cookie]);
    await web.goto('about:blank');
    await web.goto(url);
  };
  const receipt = () =>
    until(
      async () => (await read()).find((b) => b.id === batch.id)?.receipt?.noteId,
      channel + ' missing receipt',
    );
  const save = async () => {
    await web.getByRole('button', { name: '保存记录', exact: true }).click();
    await until(async () => (await read()).length === 4, channel + ' missing cleanup');
    await page.reload();
    const retained = before.filter((b) => b.id !== batch.id);
    assert.deepEqual(await read(), retained);
    await mark();
    const resumed = await read();
    assert.equal(resumed.length, 5);
    assert.deepEqual(
      resumed.filter((b) => retained.some((x) => x.id === b.id)),
      retained,
    );
  };
  return Object.assign(lab, { web, read, open, receipt, save, before, row: rows[0].rows[0] });
}
try {
  const expired = await login('screen_a', true);
  db.prepare("UPDATE auth_sessions SET expires_at='2000-01-01T00:00:00.000Z'").run();
  const a = await login('screen_a'),
    a2 = await login('screen_a'),
    other = await login('screen_b', true);
  const chrome = await setup('chrome', a);
  reportCheck('chrome-limit');
  const edge = await setup('msedge', a2);
  reportCheck('msedge-limit');
  assert.notEqual(chrome.row.image, edge.row.image);
  console.log('PASS Chrome + Edge: 25+1, blocked UI, edited row retained');
  await chrome.open(expired);
  await chrome.web.getByText('登录原账号', { exact: true }).first().waitFor();
  await chrome.open(other);
  await chrome.web.getByText(/请切回这批记录原来的账号/).waitFor();
  assert.equal(chrome.posts, 0);
  assert.deepEqual(await chrome.read(), chrome.before);
  const count = () => db.prepare('SELECT count(*) n FROM notes').get().n;
  assert.equal(count(), 0);
  chrome.drop = true;
  reportCheck('expired-wrong-account');
  await Promise.all([chrome.open(a), edge.open(a2)]);
  const edgeId = await edge.receipt();
  await until(() => chrome.lost, 'missing interrupted response');
  assert.equal(count(), 2);
  assert.deepEqual(await chrome.read(), chrome.before);
  const retry = chrome.web.locator('.companion-upload').getByRole('button', { name: '重试' });
  await retry.click();
  const chromeId = await chrome.receipt();
  assert.notEqual(chromeId, edgeId);
  assert.equal(count(), 2);
  assert.equal(chrome.posts, 2);
  assert.equal(edge.posts, 1);
  reportCheck('concurrent-retry');
  const check = (lab, id, published) => {
    const note = getNote(db, a.user, id);
    assert.equal(!!note.published, published);
    assert.equal(note.draft.visibility, 'private');
    assert.deepEqual(
      note.draft.scenes.map((s) => [s.time, s.text]),
      [['00:12', lab.row.text]],
    );
    assert.equal(companionImages(db, a.user, id)[0].image, lab.row.image);
    assert.ok(!note.draft.body);
  };
  check(chrome, chromeId, false);
  check(edge, edgeId, false);
  const edgeBefore = await edge.read();
  await chrome.save();
  check(chrome, chromeId, true);
  assert.deepEqual(await edge.read(), edgeBefore);
  await edge.save();
  check(edge, edgeId, true);
  assert.equal(count(), 2);
  reportCheck('save-cleanup');
  for (const id of [chromeId, edgeId]) {
    const res = await fetch(local + '/api/me/companion/' + id + '/images', {
      headers: {
        Origin: site,
        'X-Expected-User-Id': other.user,
        Cookie: other.cookie.name + '=' + other.cookie.value,
      },
      redirect: 'error',
    });
    assert.equal(res.status, 404);
  }
  assert.deepEqual(errors, []);
  reportCheck('private-images');
  console.log(
    'PASS expired session, wrong account, concurrent import, lost response retry, private images, save, cleanup and capture again',
  );
} finally {
  const closed = await Promise.allSettled(
    contexts.map(async (c) => {
      try {
        await c.unrouteAll({ behavior: 'wait' });
      } finally {
        await c.close();
      }
    }),
  );
  await new Promise((done) => app.close(done));
  db.close();
  scratch.remove();
  for (const result of closed) if (result.status === 'rejected') throw result.reason;
}
