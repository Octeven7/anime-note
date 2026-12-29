// The released 0.3.10 package upgraded in place to the current ZIP, restarted, rolled back and
// upgraded again. One disposable profile and one extension folder per browser, as users do it:
// unpack over the old folder, then press reload. Nothing leaves the machine.
import { launchProfile, openPopup } from './installed-profile.mjs';
import { reportCheck } from '../scripts/script-results.mjs';
import { unzipSync } from 'fflate';
import { mkdtempDisposableSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import assert from 'node:assert/strict';

const OLD = '0.3.10';
const NEW = JSON.parse(readFileSync('companion/manifest.json')).version;
const site = 'https://dangonote.com';
const video = 'https://www.bilibili.com/video/BV1TEST00011/';
const subject = 'subject_0a1b2c3d';
const zip = (version) => readFileSync('public/dango-companion-' + version + '.zip');
const manifest = (version) =>
  JSON.parse(Buffer.from(unzipSync(zip(version))['manifest.json']).toString('utf8'));

assert.notEqual(NEW, OLD);
assert.equal(
  createHash('sha256').update(zip(OLD)).digest('hex'),
  '65ffc4bf5ee87c4405996cb8adfe6b9e4a6b918fa734ba54c51ee98174dfc09a',
  '0.3.10 不是正式发布的包',
);
assert.deepEqual(
  { ...manifest(NEW), version: OLD, background: manifest(OLD).background },
  manifest(OLD),
  '除版本号和后台入口外，manifest 有变化',
);
mkdirSync('artifacts/regression', { recursive: true });

const COLORS = {
  red: [220, 30, 30],
  green: [30, 170, 60],
  blue: [30, 60, 220],
  gold: [230, 190, 30],
};

async function run(channel) {
  const scratch = mkdtempDisposableSync(resolve('artifacts/regression/' + channel + '-rollback-'));
  const folder = join(scratch.path, 'plugin');
  const unpack = (version) => {
    for (const [name, bytes] of Object.entries(unzipSync(zip(version)))) {
      const target = join(folder, name);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes);
    }
  };
  let browser, page, id, known;
  const start = async (version) => {
    browser = await launchProfile(channel, join(scratch.path, 'profile'), folder);
    await browser.route(/^https?:/, (route) => route.abort());
    await browser.route(site + '/', (r) =>
      r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>网页</title>' }),
    );
    await browser.route(video, (r) =>
      r.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><title>测试动画 第1集</title><main data-dango-player style="width:800px"><video muted width="800" height="450"></video></main>',
      }),
    );
    ({ page, id } = await openPopup(browser, channel, folder, version));
    if (known) assert.equal(id, known, '扩展标识变了');
    known = id;
  };
  /** Overwrite the folder and reload the extension in the running browser. */
  const swap = async (version) => {
    unpack(version);
    // Chrome loads the folder over the debugging protocol, and loading the same folder again is
    // its reload. runtime.reload() would leave such an extension switched off.
    if (channel === 'chrome') {
      const cdp = await browser.browser().newBrowserCDPSession();
      const loaded = await cdp.send('Extensions.loadUnpacked', { path: folder });
      assert.equal(loaded.id, id, '扩展标识变了');
      await cdp.detach();
    } else await page.evaluate(() => setTimeout(() => chrome.runtime.reload(), 50));
    const deadline = Date.now() + 15000;
    let last;
    for (;;) {
      const next = await browser.newPage();
      try {
        await next.goto('chrome-extension://' + id + '/popup.html', { timeout: 3000 });
        const ready = await next.evaluate(async () => {
          const r = await navigator.serviceWorker.getRegistration();
          return (
            r?.active?.state === 'activated' &&
            r.active.scriptURL.endsWith(chrome.runtime.getManifest().background.service_worker) &&
            chrome.runtime.getManifest().version
          );
        });
        if (ready === version) {
          page = next;
          return;
        }
        last = ready;
      } catch (e) {
        last = e.message.slice(0, 120);
      }
      await next.close().catch(() => {});
      if (Date.now() > deadline) throw Error('重新加载后没有换到 ' + version + '：' + last);
      await new Promise((done) => setTimeout(done, 200));
    }
  };
  const stored = () => page.evaluate(() => chrome.storage.local.get(null));
  const batches = async () => Object.values(await stored()).filter((b) => b?.rows);
  const send = async (msg) => {
    const reply = await page.evaluate((msg) => chrome.runtime.sendMessage(msg), msg);
    assert.ok(reply?.ok, reply?.error);
  };
  const list = async () => {
    await page.reload();
    await page.locator('.pill', { hasText: '待同步' }).click();
    const items = page.locator('.batch');
    await items.first().waitFor();
    return (await items.allInnerTexts()).map((t) => t.replace(/\s+/g, ' ')).sort();
  };
  /** Which colour each stored frame really shows, next to the words kept with it. */
  const pictures = async () => {
    const rows = (await batches()).flatMap((b) => b.rows);
    const seen = await page.evaluate(
      (images) =>
        Promise.all(
          images.map(async (src) => {
            const img = new Image();
            img.src = src;
            await img.decode();
            const c = document.createElement('canvas');
            c.width = c.height = 1;
            const ctx = c.getContext('2d');
            ctx.drawImage(img, 0, 0, 1, 1);
            return [...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)];
          }),
        ),
      rows.map((r) => r.image),
    );
    const name = (rgb) =>
      Object.keys(COLORS).find((k) => COLORS[k].every((v, i) => Math.abs(v - rgb[i]) < 30));
    return Object.fromEntries(rows.map((r, i) => [r.text, name(seen[i])]));
  };
  /** The page side of an upload, through the packaged bridge. */
  const web = async (batch, account, type = 'read', noteId) => {
    const tab = await browser.newPage();
    try {
      await tab.goto(site + '/#/subject/' + subject + '?watchBatch=' + batch);
      await tab.waitForFunction(() => document.documentElement.dataset.dangoCompanion);
      return await tab.evaluate(
        (msg) =>
          new Promise((done, fail) => {
            setTimeout(() => fail(Error('网页没有收到插件回应')), 6000);
            window.addEventListener('message', (e) => {
              if (e.data?.channel === 'dango-response') done(e.data);
            });
            window.postMessage({ channel: 'dango-request', ...msg }, location.origin);
          }),
        { type, id: batch, account, noteId, subjectId: subject },
      );
    } finally {
      await tab.close();
    }
  };
  const player = async () => {
    const tab = await browser.newPage();
    tab.setDefaultTimeout(8000);
    await tab.setViewportSize({ width: 1440, height: 900 });
    await tab.goto(video);
    await tab.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 1280;
      canvas.height = 720;
      window.paint = (rgb) => {
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = `rgb(${rgb})`;
        ctx.fillRect(0, 0, 1280, 720);
      };
      window.paint([0, 0, 0]);
      const v = document.querySelector('video');
      v.srcObject = canvas.captureStream(15);
      await v.play();
    });
    const frame = () => tab.frames().find((f) => f.url().includes('/panel.html'));
    /** Show a colour, capture it, type words and save them. */
    const shoot = async (color, text) => {
      await tab.bringToFront();
      await tab.evaluate(async (rgb) => {
        const c = document.createElement('canvas');
        c.width = c.height = 1;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        const until = performance.now() + 4000;
        // Paint again on every turn. A stream can miss the only change on a still canvas.
        for (;;) {
          window.paint(rgb);
          ctx.drawImage(document.querySelector('video'), 0, 0, 1, 1);
          const got = ctx.getImageData(0, 0, 1, 1).data;
          if (rgb.every((v, i) => Math.abs(v - got[i]) < 30)) return;
          if (performance.now() > until) throw Error('画面没有换色 ' + rgb + ' 实际 ' + [...got]);
          await new Promise(requestAnimationFrame);
        }
      }, COLORS[color]);
      const before = frame() ? await frame().evaluate(() => ui.record?.row || '') : '';
      const opened = frame()
        ? null
        : tab.waitForEvent('framenavigated', { predicate: (f) => f.url().includes('/panel.html') });
      const reply = await page.evaluate(async (url) => {
        const [tab] = await chrome.tabs.query({ url });
        return chrome.tabs.sendMessage(tab.id, { type: 'mark', quality: 720 });
      }, video);
      assert.ok(reply.ok, reply.error);
      await opened;
      const panel = frame();
      await panel.waitForFunction(
        (old) => typeof ui === 'object' && ui.record && ui.record.row !== old && ui.recordDraft,
        before,
      );
      const field = panel.locator('[data-key="rec-text"]');
      assert.equal(await field.inputValue(), '');
      await field.fill(text);
      await field.press('Control+Enter');
      await field.waitFor({ state: 'hidden' });
      return (await batches()).find((b) => b.rows.some((r) => r.text === text)).id;
    };
    return { tab, shoot };
  };
  const bind = (batch, episode) =>
    send({
      type: 'bind',
      id: batch,
      subjectId: subject,
      episodeId: 'bgm-episode-' + episode,
      label: '测试动画 第' + episode + '话',
    });
  /** Seal through the real button's message and close the page it opens. */
  const seal = async (batch) => {
    const opened = browser.waitForEvent('page');
    await send({ type: 'open', id: batch });
    await (await opened).close();
  };

  try {
    unpack(OLD);
    await start(OLD);
    assert.deepEqual(await batches(), []);
    const granted = await page.evaluate(() => chrome.permissions.getAll());
    const old = await player();
    // One batch per state in the queue, each reached through the released package itself.
    const lost = await old.shoot('red', '第一话\n没收到回执 🎵');
    await bind(lost, 1);
    await seal(lost);
    assert.ok((await web(lost, 'user_a')).ok);
    const uploaded = await old.shoot('green', '第二话 等网页保存');
    await bind(uploaded, 2);
    await seal(uploaded);
    assert.ok((await web(uploaded, 'user_a')).ok);
    assert.ok((await web(uploaded, 'user_a', 'ack', 'note_aa11')).ok);
    const open = await old.shoot('blue', '第三话 还没同步');
    assert.equal(await old.shoot('gold', '第三话 第二张'), open);
    await bind(open, 3);
    const before = await stored();
    const items = await list();
    assert.equal(items.length, 3);
    for (const text of ['未收到回执', '等网页保存', '还没同步 · 2 张'])
      assert.ok(
        items.some((t) => t.includes(text)),
        '缺少待办 ' + text,
      );
    const frames = {
      '第一话\n没收到回执 🎵': 'red',
      '第二话 等网页保存': 'green',
      '第三话 还没同步': 'blue',
      '第三话 第二张': 'gold',
    };
    assert.deepEqual(await pictures(), frames);
    const owned = Object.values(before).filter((b) => b?.rows);
    assert.equal(owned.find((b) => b.id === lost).binding.account, 'user_a');
    assert.equal(owned.find((b) => b.id === uploaded).receipt.noteId, 'note_aa11');
    reportCheck(channel + ' release-capture');

    const same = async (label, expected, todo) => {
      assert.deepEqual(await stored(), expected, label + ' 本机记录有变化');
      assert.deepEqual(await list(), todo, label + ' 待同步列表有变化');
      assert.deepEqual(await page.evaluate(() => chrome.permissions.getAll()), granted);
      const wrong = await web(lost, 'user_b');
      assert.match(wrong.error || '', /原来的账号/, label + ' 错误账号能读到记录');
      const right = await web(lost, 'user_a');
      assert.deepEqual(right.batch, expected['batch:' + lost], label + ' 原账号读不到原批次');
      assert.deepEqual(await stored(), expected, label + ' 读取后记录有变化');
    };
    await swap(NEW);
    await same('升级后', before, items);
    // The open player still runs the old content script. Users are told to refresh it.
    await old.tab.close();
    const next = await player();
    const added = await next.shoot('gold', '新版记的\n第二行');
    await bind(added, 4);
    await next.tab.close();
    const after = await stored();
    for (const [key, value] of Object.entries(before)) assert.deepEqual(after[key], value);
    frames['新版记的\n第二行'] = 'gold';
    assert.deepEqual(await pictures(), frames);
    const four = await list();
    assert.equal(four.length, 4);
    reportCheck(channel + ' release-upgrade');

    await browser.close();
    await start(NEW);
    await same('重启后', after, four);
    assert.deepEqual(await pictures(), frames);
    reportCheck(channel + ' release-restart');

    await swap(OLD);
    await same('回退后', after, four);
    assert.deepEqual(await pictures(), frames);
    // The old package can still finish what the new one captured, and capture again.
    await seal(added);
    const taken = await web(added, 'user_a');
    assert.deepEqual(taken.batch.rows, after['batch:' + added].rows);
    assert.equal(taken.batch.binding.episodeId, 'bgm-episode-4');
    // The web page confirms the saved note, which clears that batch only and frees its slot.
    const saved = await browser.newPage();
    await saved.goto(site + '/#/subject/' + subject + '?note=note_aa11');
    await saved.waitForFunction(() => document.documentElement.dataset.dangoCompanion);
    const confirm = (account) =>
      saved.evaluate(
        (account) =>
          window.postMessage(
            { channel: 'dango-request', type: 'noteSaved', noteId: 'note_aa11', account },
            location.origin,
          ),
        account,
      );
    await confirm('user_b');
    await page.waitForTimeout(400);
    assert.ok((await stored())['batch:' + uploaded], '错误账号的确认清掉了记录');
    await confirm('user_a');
    const gone = Date.now() + 5000;
    while ((await stored())['batch:' + uploaded]) {
      assert.ok(Date.now() < gone, '正式保存后没有清理本机批次');
      await page.waitForTimeout(60);
    }
    await saved.close();
    delete frames['第二话 等网页保存'];
    const back = await player();
    await back.shoot('green', '回退后记的');
    await back.tab.close();
    frames['回退后记的'] = 'green';
    assert.deepEqual(await pictures(), frames);
    const rolled = await stored();
    for (const key of Object.keys(after).filter(
      (k) => !['batch:' + added, 'batch:' + uploaded].includes(k),
    ))
      assert.deepEqual(rolled[key], after[key]);
    const kept = await list();
    assert.equal(kept.length, 4);
    await browser.close();
    await start(OLD);
    await same('回退重启后', rolled, kept);
    reportCheck(channel + ' release-rollback');

    await swap(NEW);
    await same('再次升级后', rolled, kept);
    assert.deepEqual(await pictures(), frames);
    reportCheck(channel + ' release-again');
    console.log('PASS', channel, OLD, '→', NEW, '→ restart →', OLD, '→ restart →', NEW, known);
  } catch (e) {
    console.error('FAIL', channel, e.stack.slice(0, 1200));
    process.exitCode = 1;
  } finally {
    await browser?.close().catch(() => {});
    scratch.remove();
  }
}

for (const channel of ['chrome', 'msedge']) await run(channel);
