import { readFileSync, existsSync } from 'node:fs';
import { listenLoopback } from './loopback.mjs';
import { randomBytes } from 'node:crypto';
import { chromium } from 'playwright-core';
import { build } from 'vite';
import { openDatabase } from '../server/database.mjs';
import { storeBundle } from '../server/catalog.mjs';
import { createApp } from '../server/app.mjs';
import { issueInvite } from '../server/auth.mjs';

const read = (path) => readFileSync(path, 'utf8');
export async function launch({ scrollbars = false } = {}) {
  const executablePath = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    chromium.executablePath(),
  ].find((path) => path && existsSync(path));
  if (!executablePath) throw Error('需要 Chrome 或 Chromium，请设置 CHROME_PATH');
  return chromium.launch({
    executablePath,
    headless: true,
    ignoreDefaultArgs: scrollbars ? ['--hide-scrollbars'] : [],
  });
}

// No dev server, env files, previous dist or external assets. Serve only Rollup output.
export async function webBundle() {
  const { output } = await build({
    configFile: false,
    envFile: false,
    logLevel: 'error',
    publicDir: false,
    define: { __APP_VERSION__: JSON.stringify(JSON.parse(read('package.json')).version) },
    esbuild: { jsx: 'automatic' },
    build: { write: false, minify: false, reportCompressedSize: false },
  });
  return new Map(
    output.map((x) => ['/' + x.fileName, x.type === 'asset' ? Buffer.from(x.source) : x.code]),
  );
}

export async function laboratory(
  t,
  browser,
  bundle,
  {
    invite = false,
    communityEnabled = false,
    secondEpisode = false,
    app = {},
    bangumiOptions,
    // A prepared in-memory database, for example with synthetic watchlists.
    db = openDatabase(':memory:'),
    watchlistOptions,
  } = {},
) {
  const subjectId = storeBundle(db, {
    subject: { id: 101, type: 2, name: '测试动画', eps: secondEpisode ? 2 : 1 },
    episodes: [
      { id: 102, sort: 1, type: 0, name: '测试一话' },
      ...(secondEpisode ? [{ id: 103, sort: 2, type: 0, name: '测试二话' }] : []),
    ],
    characters: [],
    persons: [],
  });
  const choice = { subjectId, episodeId: 'bgm-episode-102', label: '测试动画 · 第 1 话' };
  const serve = (port) => {
    const config = invite
      ? {
          mode: 'invite',
          appOrigin: 'http://127.0.0.1:' + port,
          allowInsecureLoopback: true,
          communityEnabled,
        }
      : undefined;
    return createApp({
      db,
      client: {},
      releaseNotes: [],
      config,
      watchlistOptions,
      bangumiOptions,
      ...app,
    });
  };
  const api = await listenLoopback(serve);
  /** 同一个库换一份全新的服务，等于进程重启。只在内存里的状态都会丢。 */
  function restart() {
    const fresh = serve(api.address().port);
    const [handler] = fresh.listeners('request');
    api.removeAllListeners('request');
    api.on('request', handler);
    t.after(() => fresh.emit('close'));
  }
  const origin = 'http://127.0.0.1:' + api.address().port;
  const context = await browser.newContext({ serviceWorkers: 'block', reducedMotion: 'reduce' });
  t.after(async () => {
    await context.close();
    api.closeAllConnections();
    await new Promise((done) => api.close(done));
    db.close();
  });
  context.setDefaultTimeout(8000);
  const errors = [];
  const uploads = [];
  context.on('request', (req) => {
    if (req.url() === origin + '/api/me/companion' && req.method() === 'POST')
      uploads.push(req.postDataJSON());
  });
  context.on('page', (page) =>
    page.on('pageerror', (e) => {
      errors.push(e.message);
      console.error(e.message);
    }),
  );
  const source = (path) => read(path).replaceAll('https://dangonote.com', origin);
  const shared =
    '((chrome,fetch)=>{(function(){' +
    source('companion/worker.js') +
    '})();' +
    source('companion/popup-data.js') +
    '})(desktopChrome,catalogFetch);';
  await context.route('**/*', async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    const path = url.pathname;
    if (path.startsWith('/api/')) {
      // Do not follow redirects off the loopback origin.
      return route.continue();
    }
    const ext = path.split('.').pop();
    const contentType =
      { js: 'text/javascript', css: 'text/css', woff2: 'font/woff2' }[ext] ||
      'text/html; charset=utf-8';
    let body = bundle.get(path === '/' ? '/index.html' : path);
    if (path === '/companion/player.html')
      body =
        '<!doctype html><html><head><meta charset="utf-8"></head><body>' +
        '<script src="worker.js"></script><script src="parser.js"></script>' +
        '<script src="dock.js"></script><script src="capture.js"></script></body></html>';
    else if (path === '/desktop/shared.js') body = shared;
    else if (path === '/desktop/repair.js') body = source('companion/repair.js');
    else if (/^\/(desktop|companion)\/[\w-]+\.(js|css|html)$/.test(path))
      body = source(path.slice(1));
    // The panel hash changes on each mark. In production capture.js runs on a different, stable player URL.
    if (path === '/companion/capture.js')
      body = '((location)=>{' + body + '})(new URL("https://video.example.test/1"));';
    if (path === '/companion/panel.html' && !req.frame().parentFrame())
      body = body.replace(
        '<script src="popup-data.js">',
        '<script src="worker.js"></script><script src="parser.js"></script><script src="capture.js"></script><script src="popup-data.js">',
      );
    return body === undefined
      ? route.fulfill({ status: 404, body: '' })
      : route.fulfill({ contentType, body });
  });
  const token = 'Bearer ' + randomBytes(32).toString('hex');
  async function request(path, body, device = false) {
    const res = await fetch(origin + path, {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', ...(device ? { Authorization: token } : {}) },
      body,
    });
    return { status: res.status, body: await res.text() };
  }
  const client = await context.newPage();
  client.on('dialog', (dialog) => dialog.accept());
  async function desktop(pick = false) {
    const pair = await request('/api/desktop/start', '{}', true);
    const approval = await request('/api/me/desktop/approve', pair.body);
    if (approval.status !== 200) throw Error('test pairing failed ' + approval.body);
    await client.exposeFunction('deviceRequest', async ({ action, body }) => {
      if (action === 'upload') uploads.push(JSON.parse(body).batch);
      return request('/api/desktop/' + action, body, true);
    });
    await client.addInitScript(() => {
      window.opened = [];
      const channel = new EventTarget();
      window.emit = (data) => channel.dispatchEvent(new MessageEvent('message', { data }));
      channel.postMessage = async (m) => {
        if (m.type === 'ready')
          window.emit({
            type: 'player',
            running: true,
            name: '测试动画 01.mp4',
            playback: 'fixture',
          });
        if (m.type === 'catalog') {
          const response = await fetch(m.url);
          window.emit({
            type: 'catalog',
            id: m.id,
            status: response.status,
            body: await response.text(),
          });
        }
        if (m.type === 'device') {
          const reply = await window.deviceRequest(m);
          if (m.action === 'upload' && window.dropReply) {
            window.dropReply = false;
            window.emit({ type: 'deviceReply', id: m.id, status: 503, body: '{}' });
          } else window.emit({ type: 'deviceReply', id: m.id, ...reply });
        }
        if (m.type === 'open') {
          window.opened.push(m.url);
          window.emit({ type: 'opened', id: m.id });
        }
      };
      window.chrome.webview = channel;
      window.batches = async () =>
        new Promise((resolve, reject) => {
          const req = indexedDB.open('dango');
          req.onsuccess = () => {
            const db = req.result,
              all = db.transaction('local').objectStore('local').getAll();
            all.onsuccess = () => {
              db.close();
              resolve(all.result.filter((x) => x.rows));
            };
            all.onerror = () => reject(all.error);
          };
        });
      window.shoot = (seconds, color) => {
        const c = document.createElement('canvas'),
          ctx = c.getContext('2d');
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, c.width, c.height);
        window.emit({
          type: 'capture',
          seconds,
          image: c.toDataURL('image/jpeg'),
          name: '测试动画 01.mp4',
          playback: 'fixture',
        });
      };
    });
    await client.goto(origin + '/desktop/index.html');
    await client.waitForFunction(
      () => window.DangoSource?.playback && connected && data?.page.detected,
    );
    if (!pick) return client.evaluate((b) => DangoSource.setChosen(b), choice);
    await client.getByRole('button', { name: /点击换一集/ }).click();
    await client.getByPlaceholder('搜番剧').fill('测试动画');
    await client.getByRole('radio', { name: /第 1 话/ }).click();
    await client.getByRole('button', { name: /记到第 1 话/ }).click();
    await client.waitForFunction(() => !ui.busy && !ui.pick);
  }
  async function extension(pick = false) {
    await client.addInitScript(extensionHost);
    await client.goto(origin + '/companion/panel.html');
    await client.evaluate(() => window.videoReady());
    if (!pick) return client.evaluate((b) => DangoSource.setChosen(b), choice);
    await client.evaluate(() => refresh());
    await client.getByRole('button', { name: /换一集|搜索番剧选集/ }).click();
    await client.getByPlaceholder('输入番名、译名或别名').fill('测试动画');
    await client
      .getByRole('button', { name: /测试动画/ })
      .first()
      .click();
    await client
      .getByRole('button', { name: /第 1 话/ })
      .first()
      .click();
    await client.getByRole('button', { name: /就记第 1 话/ }).click();
    await client.waitForFunction(() => !ui.busy && !ui.picking);
  }
  async function dock() {
    await client.addInitScript(extensionHost);
    await client.goto(origin + '/companion/player.html');
    await client.evaluate(async () => {
      await window.videoReady();
      window.dangoDock.open();
    });
    const iframe = client.locator('iframe[title="团子陪看浮窗"]');
    await iframe.waitFor();
    const panel = await (await iframe.elementHandle()).contentFrame();
    await panel.waitForFunction(() => !!window.DangoSource);
    await panel.evaluate((b) => DangoSource.setChosen(b), choice);
    await client.evaluate(() => window.shoot(11, 'red'));
    await panel.locator('[data-key="rec-text"]').waitFor();
    return panel;
  }
  async function site(plugin, note) {
    const page = await context.newPage();
    if (plugin) {
      await page.exposeFunction('toWorker', (msg, url) =>
        client.evaluate(
          ([msg, url]) => window.dispatchToWorker(msg, { url, frameId: 0, tab: { id: 2 } }),
          [msg, url],
        ),
      );
      await page.addInitScript(() => {
        window.chrome.runtime = { sendMessage: (m) => window.toWorker(m, location.href) };
      });
      await page.addInitScript({
        content:
          'document.addEventListener("DOMContentLoaded",()=>{' +
          source('companion/bridge.js') +
          '})',
      });
    }
    if (!note) await client.waitForFunction(() => window.opened.length);
    const url = note
      ? origin + '/#/subject/' + note.subjectId + '?note=' + note.id
      : await client.evaluate(() => window.opened.at(-1));
    if (new URL(url).origin !== origin) throw Error('unexpected destination');
    await page.goto(url);
    return page;
  }
  // Same browser cookie jar as the site, different real sessions in the in-memory database.
  const accounts = new Set();
  const password = randomBytes(16).toString('hex');
  async function signIn(username) {
    const first = !accounts.has(username);
    const data = first
      ? {
          username,
          password,
          confirmPassword: password,
          displayName: username,
          inviteCode: issueInvite(db).code,
        }
      : { username, password };
    const result = await context.request.post(
      origin + '/api/auth/' + (first ? 'redeem' : 'login'),
      {
        headers: { Origin: origin },
        data,
        maxRedirects: 0,
      },
    );
    if (!result.ok()) throw Error('隔离测试登录失败 ' + result.status());
    accounts.add(username);
    return (await result.json()).user.id;
  }
  return {
    client,
    desktop,
    extension,
    dock,
    site,
    uploads,
    db,
    choice,
    errors,
    signIn,
    restart,
    password,
    origin,
  };
}

// Simulate the extension APIs, not the worker, popup, video encoder or web bridge.
function extensionHost() {
  if (window !== window.top) {
    // The real panel shares the extension's storage and worker with the player.
    const host = window.parent;
    const { storage, commands, permissions, runtime } = host.chrome;
    Object.assign(window.chrome, {
      storage,
      commands,
      permissions,
      runtime: {
        ...runtime,
        sendMessage: async (msg) =>
          host.dispatchToWorker(msg, {
            tab: (await host.chrome.tabs.query())[0],
            frameId: 1,
            url: location.href,
          }),
      },
    });
    return;
  }
  const changes = [],
    receivers = [];
  window.opened = [];
  const tab = { id: 1, url: 'https://video.example.test/1' };
  const storage = (area) => ({
    async setAccessLevel() {},
    async get(key) {
      const all = JSON.parse(area.getItem('fixture') || '{}');
      return key == null ? all : { [key]: all[key] };
    },
    async set(values) {
      area.setItem('fixture', JSON.stringify({ ...(await this.get(null)), ...values }));
      changes.forEach((f) => f());
    },
    async remove(keys) {
      const all = await this.get(null);
      for (const key of [keys].flat()) delete all[key];
      area.setItem('fixture', JSON.stringify(all));
      changes.forEach((f) => f());
    },
  });
  const noop = { addListener() {} };
  const message = (fn, msg, sender) =>
    new Promise((resolve) => {
      if (!fn(msg, sender, resolve)) resolve({});
    });
  const videoMessage = (m) => message(receivers.at(-1), m, {});
  window.dispatchToWorker = (m, sender) => message(receivers[0], m, sender);
  const chrome = window.chrome;
  chrome.storage = {
    local: storage(localStorage),
    session: storage(sessionStorage),
    onChanged: { addListener: (f) => changes.push(f) },
  };
  chrome.runtime = {
    id: 'test',
    getURL: (p) => location.origin + '/companion/' + p,
    onInstalled: noop,
    onMessage: { addListener: (f) => receivers.push(f) },
    sendMessage: (m) =>
      window.dispatchToWorker(m, {
        tab,
        frameId: 0,
        url: ['add', 'playing', 'finish'].includes(m.type) ? tab.url : location.href,
      }),
  };
  chrome.tabs = {
    onUpdated: noop,
    query: async () => [tab],
    create: async ({ url }) => window.opened.push(url),
    sendMessage: (_, m) => videoMessage(m),
  };
  chrome.commands = { onCommand: noop, getAll: async () => [] };
  chrome.action = { setTitle: async () => {}, setBadgeText: async () => {} };
  chrome.permissions = { contains: async () => true };
  chrome.scripting = { executeScript: async () => {} };
  window.batches = async () =>
    Object.values(await chrome.storage.local.get(null)).filter((x) => x.rows);
  if (location.pathname === '/companion/player.html') {
    // Let Playwright click the real title-bar controls inside the isolated test page.
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (options) {
      return attach.call(this, { ...options, mode: 'open' });
    };
  } else
    window.dangoDock = {
      record: (batch, id) => (location.hash = 'record=' + batch + ':' + id),
      sealed: () => {},
      isRecording: () => false,
    };
  window.videoReady = async () => {
    // The host video title stays fixed while the extension switches its own headings.
    const title = document.createElement('h1');
    title.hidden = true;
    title.textContent = '测试动画 第1集';
    document.body.prepend(title);
    const c = document.createElement('canvas'),
      ctx = c.getContext('2d'),
      v = document.createElement('video');
    document.body.append(v);
    v.muted = true;
    v.srcObject = c.captureStream(0);
    let seconds = 0;
    Object.defineProperty(v, 'currentTime', { get: () => seconds });
    const frame = (color) =>
      new Promise((resolve) => {
        v.requestVideoFrameCallback(resolve);
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, c.width, c.height);
        v.srcObject.getVideoTracks()[0].requestFrame();
      });
    await Promise.all([v.play(), frame('black')]);
    window.shoot = async (time, color) => {
      seconds = time;
      await frame(color);
      const reply = await videoMessage({ type: 'mark', quality: 720 });
      if (reply.error) throw Error(reply.error);
    };
  };
}
