// Offline installation exercise, using only disposable browser profiles and released ZIPs.
import { launchProfile, openPopup } from './installed-profile.mjs';
import { reportCheck } from '../scripts/script-results.mjs';
import { execFileSync } from 'node:child_process';
import { mkdtempDisposableSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
const current = JSON.parse(readFileSync('companion/manifest.json')).version;
mkdirSync('artifacts/regression', { recursive: true });
for (const channel of ['chrome', 'msedge']) {
  const scratch = mkdtempDisposableSync(resolve('artifacts/regression/' + channel + '-'));
  const base = scratch.path;
  const profile = join(base, 'profile'),
    unpacked = join(base, 'plugin');
  mkdirSync(unpacked);
  let previous;
  try {
    for (const version of ['0.3.9', current, current]) {
      execFileSync('tar.exe', [
        '-xf',
        resolve('public/dango-companion-' + version + '.zip'),
        '-C',
        unpacked,
      ]);
      assert.equal(JSON.parse(readFileSync(join(unpacked, 'manifest.json'))).version, version);
      const browser = await launchProfile(channel, profile, unpacked);
      try {
        await browser.route(/^https?:/, (route) => route.abort());
        const { page, id } = await openPopup(browser, channel, unpacked, version);
        const read = (key) =>
          page.evaluate(
            async (id) => (await chrome.storage.local.get('batch:' + id))['batch:' + id],
            key,
          );
        if (!previous) {
          const batch = await page.evaluate(async () => {
            const id = crypto.randomUUID(),
              batch = {
                id,
                tab: 1,
                site: 'https://dangonote.com',
                sealed: true,
                rows: [
                  {
                    id: crypto.randomUUID(),
                    seconds: 360000,
                    text: '旧包未同步描述',
                    image: document.createElement('canvas').toDataURL('image/jpeg'),
                  },
                ],
              };
            await chrome.storage.local.set({ ['batch:' + id]: batch });
            return batch;
          });
          await fullscreen(browser, page, id, '升级前真实采集的中文描述', 'Control+Enter');
          const captured = await page.evaluate(async () =>
            Object.values(await chrome.storage.local.get(null)).find(
              (b) => b?.rows?.[0]?.text === '升级前真实采集的中文描述',
            ),
          );
          assert.ok(captured?.rows[0].image.startsWith('data:image/jpeg;base64,'));
          previous = { id, batch, captured };
          reportCheck(channel + ' legacy-capture');
        } else {
          assert.equal(id, previous.id);
          assert.deepEqual(await read(previous.batch.id), previous.batch);
          assert.deepEqual((await read(previous.captured.id)).rows, previous.captured.rows);
          if (previous.batch.rows[0].seconds === 360000) {
            const reply = await page.evaluate(
              (b) =>
                Promise.race([
                  new Promise((_, reject) =>
                    setTimeout(() => reject(Error('worker reply timeout')), 8000),
                  ),
                  chrome.runtime.sendMessage({
                    type: 'repairTimes',
                    id: b.id,
                    changes: [{ mark: b.rows[0].id, previous: 360000, seconds: 42 }],
                  }),
                ]),
              previous.batch,
            );
            assert.ok(reply.ok, reply.error);
            previous.batch.rows[0].seconds = 42;
            assert.deepEqual(await read(previous.batch.id), previous.batch);
            reportCheck(channel + ' upgrade-repair');
          } else {
            await quickTimeEdit(browser, page, id);
            await typeAcrossCaptures(browser, page, id);
            await fullscreen(browser, page, id);
            reportCheck(channel + ' restart-capture');
          }
        }
        console.log('PASS', channel, version, 'seconds', previous.batch.rows[0].seconds);
      } finally {
        await browser.close();
      }
    }
  } catch (e) {
    console.error('FAIL', channel, e.message.slice(0, 220));
    process.exitCode = 1;
  } finally {
    scratch.remove();
  }
}

async function quickTimeEdit(browser, page, id) {
  const url = 'https://www.bilibili.com/video/BV1TEST00002/';
  await browser.route(url, (r) =>
    r.fulfill({ contentType: 'text/html', body: '<video width="720" height="405" muted></video>' }),
  );
  const player = await browser.newPage();
  player.setDefaultTimeout(8000);
  await player.goto(url);
  await player.evaluate(async () => {
    const c = document.createElement('canvas'),
      v = document.querySelector('video');
    v.srcObject = c.captureStream(12);
    c.getContext('2d').fillRect(0, 0, 300, 150);
    await v.play();
  });
  const opened = player.waitForEvent('framenavigated', {
    predicate: (f) => f.url().startsWith('chrome-extension://' + id + '/panel.html'),
  });
  const reply = await page.evaluate(async (url) => {
    const [tab] = await chrome.tabs.query({ url });
    return chrome.tabs.sendMessage(tab.id, { type: 'mark', quality: 720 });
  }, url);
  assert.ok(reply.ok, reply.error);
  const panel = await opened;
  // Keep the pointer at the first visible position, without locator auto-retries.
  const button = panel.locator('.time-chip');
  await button.waitFor();
  const box = await button.boundingBox();
  assert.ok(box);
  await player.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { delay: 60 });
  const input = panel.getByLabel('时间', { exact: true });
  await input.fill('00:34', { timeout: 2000 });
  await input.press('Enter');
  const field = panel.locator('[data-key="rec-text"]');
  await field.fill('快速点时间');
  await field.press('Escape');
  await field.waitFor({ state: 'hidden' });
  assert.ok(
    await page.evaluate(async () =>
      Object.values(await chrome.storage.local.get(null)).some((b) =>
        b?.rows?.some((r) => r.seconds === 34 && r.text === '快速点时间' && r.image),
      ),
    ),
  );
  await player.close();
  console.log('PASS immediate time edit, caption and JPEG');
}

// BUG-24. Type the moment the panel moves on to the next frame, before it had
// replaced the old textarea in 0.3.10. The batch keeps every caption on its own frame.
async function typeAcrossCaptures(browser, page, id) {
  const url = 'https://www.bilibili.com/video/BV1TEST00004/';
  await browser.route(url, (r) =>
    r.fulfill({ contentType: 'text/html', body: '<video width="720" height="405" muted></video>' }),
  );
  const player = await browser.newPage();
  player.setDefaultTimeout(8000);
  await player.goto(url);
  await player.evaluate(async () => {
    const c = document.createElement('canvas'),
      v = document.querySelector('video');
    v.srcObject = c.captureStream(12);
    c.getContext('2d').fillRect(0, 0, 300, 150);
    await v.play();
  });
  const mark = async () => {
    const reply = await page.evaluate(async (url) => {
      const [tab] = await chrome.tabs.query({ url });
      return chrome.tabs.sendMessage(tab.id, { type: 'mark', quality: 720 });
    }, url);
    assert.ok(reply.ok, reply.error);
  };
  const opened = player.waitForEvent('framenavigated', {
    predicate: (f) => f.url().startsWith('chrome-extension://' + id + '/panel.html'),
  });
  await mark();
  const panel = await opened;
  const field = panel.locator('[data-key="rec-text"]');
  const texts = Array.from({ length: 13 }, (_, i) => '连截 ' + i);
  await field.fill(texts[0]);
  for (const text of texts.slice(1)) {
    const typed = panel.evaluate(async (text) => {
      const old = ui.record.row;
      const { port1, port2 } = new MessageChannel();
      const until = performance.now() + 5000;
      while (ui.record.row === old) {
        if (performance.now() > until) throw Error('没有切到下一帧');
        await new Promise((done) => {
          port1.onmessage = done;
          port2.postMessage(0);
        });
      }
      const el = document.querySelector('[data-key="rec-text"]');
      el.value = text;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((done) => setTimeout(done, 120));
    }, text);
    await mark();
    await typed;
  }
  await field.press('Escape');
  await field.waitFor({ state: 'hidden' });
  const batch = await page.evaluate(async () =>
    Object.values(await chrome.storage.local.get(null)).find((b) => b?.rows?.length === 13),
  );
  assert.deepEqual(
    batch?.rows.map((r) => r.text),
    texts,
    '连截切换时丢字或串帧',
  );
  console.log('PASS typing across 12 captures');
  // Delete the batch under unsaved text. Copying runs in a cross-origin frame here.
  const drop = async (id) => {
    const reply = await page.evaluate(
      (id) => chrome.runtime.sendMessage({ type: 'deleteBatch', id }),
      id,
    );
    assert.ok(!reply?.error, reply?.error);
  };
  await mark();
  await field.fill('没存上的字 🎵');
  await drop(batch.id);
  const copy = panel.getByRole('button', { name: '复制文字' });
  await copy.waitFor();
  await mark();
  const leave = panel.getByRole('button', { name: '放弃，写新截图' });
  await leave.waitFor();
  assert.equal(await field.isVisible(), true);
  assert.equal(await field.inputValue(), '没存上的字 🎵');
  await player.bringToFront();
  await copy.click();
  await panel.getByRole('button', { name: '已复制' }).waitFor();
  await page.bringToFront();
  await page.evaluate(() => {
    const box = document.createElement('textarea');
    box.id = 'paste';
    document.body.append(box);
    box.focus();
  });
  await page.keyboard.press('Control+V');
  assert.equal(await page.locator('#paste').inputValue(), '没存上的字 🎵');
  await page.evaluate(() => document.getElementById('paste').remove());
  await player.bringToFront();
  await leave.click();
  await panel.locator('.record-shot').waitFor();
  assert.equal(await field.inputValue(), '');
  await field.fill('放弃后写的');
  await field.press('Escape');
  await field.waitFor({ state: 'hidden' });
  const after = await page.evaluate(async () =>
    Object.values(await chrome.storage.local.get(null)),
  );
  assert.ok(!after.some((b) => b?.id === batch.id), '已删除的批次被恢复');
  const next = after.filter((b) => b?.rows?.some((r) => r.text === '放弃后写的'));
  assert.deepEqual(
    next.map((b) => b.rows.length),
    [1],
  );
  // Leave room in the five-batch queue, or the next capture opens the limit dialog.
  await drop(next[0].id);
  await player.close();
  console.log('PASS unsaved text copied after its batch was deleted');
}

async function fullscreen(browser, page, id, text = '全屏片尾补写', key = 'Escape') {
  // The manifest scopes its content scripts to this host. Serve a synthetic page
  // directly from Playwright, all other HTTP(S) requests remain blocked.
  const fixture = 'https://www.bilibili.com/video/BV1TEST00000/';
  await browser.route(fixture, (r) =>
    r.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><title>测试动画 第1集</title><video muted width="640" height="360"></video>',
    }),
  );
  const player = await browser.newPage();
  player.setDefaultTimeout(8000);
  await player.goto(fixture);
  await player.evaluate(async () => {
    const canvas = document.createElement('canvas'),
      ctx = canvas.getContext('2d'),
      video = document.querySelector('video');
    video.srcObject = canvas.captureStream(10);
    ctx.fillStyle = 'orange';
    ctx.fillRect(0, 0, 300, 150);
    await video.play();
    await video.requestFullscreen();
  });
  assert.ok(
    await player.evaluate(() => document.fullscreenElement === document.querySelector('video')),
  );
  const reply = await page.evaluate(async (url) => {
    const [tab] = await chrome.tabs.query({ url });
    return chrome.tabs.sendMessage(tab.id, { type: 'mark', quality: 720 });
  }, fixture);
  assert.ok(reply.ok, reply.error);
  const opened = player.waitForEvent('framenavigated', {
    predicate: (f) => f.url().startsWith('chrome-extension://' + id + '/panel.html'),
    timeout: 8000,
  });
  const [panel] = await Promise.all([
    opened,
    player.evaluate(async () => {
      document.querySelector('video').dispatchEvent(new Event('ended'));
      await document.exitFullscreen();
    }),
  ]);
  assert.ok(panel, 'missing extension panel');
  const field = panel.locator('[data-key="rec-text"]');
  await field.fill(text);
  await field.press(key);
  const deadline = Date.now() + 8000;
  while (
    !(await page.evaluate(
      async (expected) =>
        Object.values(await chrome.storage.local.get(null)).some(
          (b) =>
            b?.rows?.[0]?.text === expected &&
            b.rows[0].image?.startsWith('data:image/jpeg;base64,'),
        ),
      text,
    ))
  ) {
    if (Date.now() > deadline) throw Error('未读回全屏片尾输入与 JPEG ' + text);
    await page.waitForTimeout(60);
  }
  console.log('PASS fullscreen, cross-origin panel, JPEG and text');
}
