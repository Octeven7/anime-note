// The packaged extension while the page changes around unsaved text: fullscreen (BUG-25),
// a cancelled close, a batch deleted after sealing and the whole player being replaced while
// the panel is inside it. Pass a folder to test another build.
import { launchProfile, openPopup } from './installed-profile.mjs';
import { openPlayer } from './installed-player.mjs';
import { assertStill } from './panel-frames.mjs';
import { reportCheck } from '../scripts/script-results.mjs';
import { unzipSync } from 'fflate';
import { mkdtempDisposableSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import assert from 'node:assert/strict';

const other = process.argv[2];
mkdirSync('artifacts/regression', { recursive: true });

async function run(channel) {
  const scratch = mkdtempDisposableSync(resolve('artifacts/regression/' + channel + '-panel-'));
  let browser;
  try {
    const unpacked = other ? resolve(other) : join(scratch.path, 'plugin');
    const { version } = JSON.parse(
      readFileSync(join(other ? unpacked : 'companion', 'manifest.json')),
    );
    if (!other)
      for (const [name, bytes] of Object.entries(
        unzipSync(readFileSync('public/dango-companion-' + version + '.zip')),
      )) {
        const target = join(unpacked, name);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, bytes);
      }
    browser = await launchProfile(channel, join(scratch.path, 'profile'), unpacked, {
      scrollbars: true,
    });
    await browser.route(/^https?:/, (route) => route.abort());
    const { page, id } = await openPopup(browser, channel, unpacked, version);
    const lab = await openPlayer(browser, page, id);
    const rows = () =>
      page.evaluate(async () =>
        Object.values(await chrome.storage.local.get(null)).flatMap((b) => b?.rows || []),
      );
    for (const [name, check] of [
      ['fullscreen', fullscreen],
      ['cancel-close', cancelClose],
      ['sealed-deleted', sealedDeleted],
      // Last, because it destroys the panel the other checks hold on to.
      ['replaced', replaced],
    ]) {
      await check({ ...lab, browser, id, page, rows, channel });
      reportCheck(channel + ' ' + name);
      console.log('PASS', channel, name);
    }
  } catch (e) {
    console.error('FAIL', channel, e.message.slice(0, 700));
    process.exitCode = 1;
  } finally {
    await browser?.close();
    scratch.remove();
  }
}
const editor = (panel) => panel.locator('[data-key="rec-text"]');
/** Reach the row a capture just added, whether or not the panel was already open. */
async function capture({ mark, panel }, quality) {
  const before = await panel.evaluate(() => ui.record?.row || '');
  await mark(quality);
  await panel.waitForFunction(
    (old) => ui.record && ui.record.row !== old && ui.recordDraft,
    before,
  );
}

async function fullscreen({ player, panel, mark, rows, zoom, channel }) {
  const field = editor(panel);
  const [first] = await rows();
  // Follow the panel, not the event, because the browser animates in between.
  const toggle = async (selector) => {
    await player.evaluate(
      (s) => (s ? document.querySelector(s).requestFullscreen() : document.exitFullscreen()),
      selector,
    );
    await player.waitForTimeout(250);
  };
  await panel.evaluate(() => (window.alive = true));
  await field.fill('没保存的字\n第二行');
  await field.focus();
  await field.evaluate((el) => el.setSelectionRange(1, 3));
  for (const z of [0.75, 1, 1.5]) {
    await zoom(z);
    await player.waitForTimeout(300);
    for (let n = 0; n < 3; n++) {
      await toggle('[data-dango-player]');
      assert.equal(await field.inputValue(), '没保存的字\n第二行', '进全屏丢字');
      if (!n) await assertStill(panel, `${channel} ${z} 全屏`);
      await toggle();
      assert.equal(await field.inputValue(), '没保存的字\n第二行', '退全屏丢字');
    }
    await assertStill(panel, `${channel} ${z} 退出全屏`);
  }
  await zoom(1);
  // A site can hand fullscreen to the bare video, which nothing can cover.
  await toggle('video');
  await toggle();
  await player.keyboard.press('ArrowRight');
  await player.keyboard.insertText('、');
  assert.equal(await field.inputValue(), '没保存、的字\n第二行', '光标没有留在原处');
  assert.equal(await panel.evaluate(() => window.alive), true, '浮窗被重新加载过');
  await toggle('[data-dango-player]');
  await capture({ mark, panel }, 720);
  await field.fill('全屏里写的第二张');
  await toggle();
  await field.press('Control+Enter');
  await field.waitFor({ state: 'hidden' });
  const saved = await rows();
  assert.deepEqual(
    saved.map((r) => r.text),
    ['没保存、的字\n第二行', '全屏里写的第二张'],
  );
  assert.equal(saved[0].image, first.image);
  assert.equal(saved[0].seconds, first.seconds);
}

async function lose({ page, panel }, gone, text) {
  await editor(panel).fill(text);
  const id = await panel.evaluate(() => ui.record.batch);
  const reply = await page.evaluate(
    async ({ id, gone }) => {
      if (gone === 'delete') return chrome.runtime.sendMessage({ type: 'deleteBatch', id });
      // What the worker leaves behind while an upload is on its way.
      const key = 'batch:' + id;
      const batch = (await chrome.storage.local.get(key))[key];
      await chrome.storage.local.set({ [key]: { ...batch, sealed: true } });
      return { ok: true };
    },
    { id, gone },
  );
  assert.ok(reply.ok, reply.error);
  return id;
}

async function cancelClose(lab) {
  const { player, panel, rows, mark } = lab;
  const field = editor(panel);
  await mark(720);
  await field.waitFor();
  await lose(lab, 'delete', '还没复制');
  await panel.getByRole('button', { name: '复制文字' }).waitFor();
  await mark(720);
  const next = panel.getByRole('button', { name: '放弃，写新截图' });
  for (const way of ['button', 'escape']) {
    await next.waitFor();
    const at = await player.locator('[data-mode]').boundingBox();
    await player.mouse.click(at.x + at.width - 22, at.y + 20);
    await panel.locator('dialog[open]').waitFor();
    if (way === 'button') await panel.getByRole('button', { name: '取消' }).click();
    else await panel.locator('dialog').press('Escape');
    await panel.locator('dialog').waitFor({ state: 'detached' });
    await next.waitFor();
    assert.equal(await field.inputValue(), '还没复制');
  }
  await next.click();
  await panel.locator('dialog .btn-danger').click();
  await panel.locator('.record-shot').waitFor();
  assert.equal(await player.locator('[data-mode]').isVisible(), true, '新截图的编辑入口没了');
  await field.fill('取消关闭后写的');
  await field.press('Control+Enter');
  await field.waitFor({ state: 'hidden' });
  assert.deepEqual(
    (await rows()).map((r) => r.text),
    ['取消关闭后写的'],
  );
}

async function sealedDeleted(lab) {
  const { page, panel, player, mark, rows } = lab;
  const field = editor(panel);
  await mark(720);
  await field.waitFor();
  const id = await lose(lab, 'seal', '封存时没存上');
  await panel.getByRole('button', { name: /^保存/ }).click();
  const alert = panel.locator('.record [role=alert]');
  await alert.filter({ hasText: '已进入同步' }).waitFor();
  assert.doesNotMatch(await alert.innerText(), /网页/);
  const reply = await page.evaluate(
    (id) => chrome.runtime.sendMessage({ type: 'deleteBatch', id }),
    id,
  );
  assert.ok(reply.ok, reply.error);
  await alert.filter({ hasText: '已不在这台电脑上' }).waitFor();
  assert.equal(await field.inputValue(), '封存时没存上');
  await player.bringToFront();
  await panel.getByRole('button', { name: '复制文字' }).click();
  await panel.getByRole('button', { name: '已复制' }).waitFor();
  await page.bringToFront();
  await page.evaluate(() => {
    const box = document.createElement('textarea');
    box.id = 'paste';
    document.body.append(box);
    box.focus();
  });
  await page.keyboard.press('Control+V');
  assert.equal(await page.locator('#paste').inputValue(), '封存时没存上');
  assert.deepEqual(await rows(), [], '已删除的批次被恢复');
}

async function replaced(lab) {
  const { browser, id, player, page, mark, rows } = lab;
  let { panel } = lab;
  await panel.getByRole('button', { name: '放弃文字' }).click();
  await editor(panel).waitFor({ state: 'hidden' });
  const fullscreen = async (on) => {
    await player.bringToFront();
    await player.evaluate(
      (on) =>
        on
          ? document.querySelector('[data-dango-player]').requestFullscreen()
          : document.fullscreenElement && document.exitFullscreen(),
      on,
    );
    await player.waitForTimeout(250);
  };
  const background = () =>
    page.evaluate(
      async () => (await chrome.runtime.getContexts({ contextTypes: ['BACKGROUND'] })).length,
    );
  const current = () => player.frames().find((f) => f.url().includes('/panel.html'));
  /** The site swaps the whole player, keeping the video. The panel goes with it. */
  const swap = async () => {
    await panel.evaluate(() => (window.old = true));
    await player.evaluate(async () => {
      const old = document.querySelector('[data-dango-player]');
      const copy = old.cloneNode(false);
      copy.append(old.querySelector('video'));
      old.replaceWith(copy);
      await copy.querySelector('video').play();
    });
    for (let n = 0; n < 100; n++) {
      await player.waitForTimeout(60);
      try {
        if (
          await current().evaluate(
            () => !window.old && !!document.querySelector('#app')?.childElementCount,
          )
        )
          break;
      } catch {}
    }
    panel = current();
    assert.equal(await panel.evaluate(() => window.old), undefined, '浮窗没有重建');
  };
  const shoot = () => capture({ mark, panel }, 720);
  const texts = async () => (await rows()).map((r) => r.text);
  const save = async () => {
    await editor(panel).press('Control+Enter');
    await editor(panel).waitFor({ state: 'hidden' });
  };

  // The first capture of a batch is taken while already fullscreen.
  await fullscreen(true);
  await shoot();
  const [first] = await rows();
  await editor(panel).fill('全屏首截\n第二行 🎵');
  await swap();
  await editor(panel).waitFor();
  assert.equal(await editor(panel).inputValue(), '全屏首截\n第二行 🎵', '拆外层丢字');
  assert.deepEqual(await rows(), [first], '没按保存就写进了记录');
  await save();
  assert.deepEqual(await rows(), [{ ...first, text: '全屏首截\n第二行 🎵' }]);

  await fullscreen(true);
  await shoot();
  assert.equal(await editor(panel).inputValue(), '', '下一张继承了上一张的字');
  await editor(panel).fill('后台停掉时的字');
  const cdp = await browser.newCDPSession(page);
  await cdp.send('ServiceWorker.enable');
  await cdp.send('ServiceWorker.stopAllWorkers');
  await page.waitForTimeout(500);
  assert.equal(await background(), 0, '后台没有停下');
  await swap();
  await editor(panel).waitFor();
  assert.equal(await editor(panel).inputValue(), '后台停掉时的字', '后台停掉后丢字');
  await save();

  await fullscreen(true);
  await shoot();
  await editor(panel).fill('只换视频');
  await panel.evaluate(() => (window.same = true));
  await player.evaluate(async () => {
    const video = document.querySelector('video');
    const next = video.cloneNode(true);
    next.srcObject = video.srcObject;
    video.replaceWith(next);
    await next.play();
  });
  await player.waitForTimeout(300);
  assert.equal(await panel.evaluate(() => window.same), true);
  assert.equal(await editor(panel).inputValue(), '只换视频');
  await save();

  await fullscreen(true);
  await shoot();
  await editor(panel).fill('刚保存就拆');
  await editor(panel).press('Control+Enter');
  await swap();
  await page.waitForTimeout(600);
  assert.deepEqual(
    (await texts()).sort(),
    ['全屏首截\n第二行 🎵', '后台停掉时的字', '只换视频', '刚保存就拆'].sort(),
  );

  // What is not saved stays inside this frame: not the page, another tab or localStorage.
  await fullscreen(false);
  await shoot();
  const secret = '只在浮窗里的字';
  await editor(panel).fill(secret);
  const kept = await panel.evaluate(() => JSON.stringify({ ...sessionStorage }));
  assert.ok(kept.includes(secret) && !kept.includes('data:image'), '临时副本内容不对');
  const spaces = () => JSON.stringify([{ ...sessionStorage }, { ...localStorage }]);
  for (const [where, seen] of [
    ['播放页', await player.evaluate(spaces)],
    ['扩展页面', await page.evaluate(spaces)],
    ['扩展 localStorage', await panel.evaluate(() => JSON.stringify({ ...localStorage }))],
    [
      '扩展 storage',
      await page.evaluate(async () => JSON.stringify(await chrome.storage.local.get())),
    ],
  ])
    assert.ok(!seen.includes(secret), where + '里出现了没保存的字');
  const hash = new URL(panel.url()).hash;
  const forged = 'chrome-extension://' + id + '/panel.html';
  const other = await browser.newPage();
  await other.goto(player.url());
  for (const [target, src] of [
    [other, forged + '?i=' + new URL(panel.url()).searchParams.get('i') + hash],
    [player, forged + hash],
    [player, forged + '?i=' + '0'.repeat(32) + hash],
  ]) {
    const opened = target.waitForEvent('framenavigated', {
      predicate: (f) => f.url() === src,
    });
    await target.evaluate((src) => {
      const frame = document.createElement('iframe');
      frame.className = 'forged';
      frame.src = src;
      document.body.append(frame);
    }, src);
    const stranger = await opened;
    await editor(stranger).waitFor();
    assert.equal(await editor(stranger).inputValue(), '', '另一个浮窗读到了没保存的字');
    await target.evaluate(() => document.querySelector('iframe.forged').remove());
  }
  await other.close();
  await player.bringToFront();
  assert.equal(await editor(panel).inputValue(), secret);

  // Sealed while the player is swapped: the words come back to be copied, nothing is written.
  await fullscreen(true);
  const batch = await panel.evaluate(() => ui.record.batch);
  await page.evaluate(async (id) => {
    const key = 'batch:' + id;
    const value = (await chrome.storage.local.get(key))[key];
    await chrome.storage.local.set({ [key]: { ...value, sealed: true } });
  }, batch);
  const sealed = await rows();
  await swap();
  await panel.getByRole('button', { name: '复制文字' }).waitFor();
  assert.equal(await editor(panel).inputValue(), secret);
  assert.deepEqual(await rows(), sealed);
  const reply = await page.evaluate(
    (id) => chrome.runtime.sendMessage({ type: 'deleteBatch', id }),
    batch,
  );
  assert.ok(reply.ok, reply.error);
  await panel.locator('.record [role=alert]').filter({ hasText: '已不在这台电脑上' }).waitFor();
  await fullscreen(true);
  await swap();
  await panel.getByRole('button', { name: '复制文字' }).waitFor();
  assert.equal(await editor(panel).inputValue(), secret);
  assert.equal(
    await page.evaluate(
      async (id) => (await chrome.storage.local.get('batch:' + id))['batch:' + id],
      batch,
    ),
    undefined,
    '已删除的批次被恢复',
  );
  await panel.getByRole('button', { name: '放弃文字' }).click();
  await panel.locator('dialog .btn-danger').click();
  await editor(panel).waitFor({ state: 'hidden' });
  assert.deepEqual(
    await panel.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith('dango'))),
    [],
  );
}

// The clipboard is shared by both browsers.
for (const channel of ['chrome', 'msedge']) await run(channel);
