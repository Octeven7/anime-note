// BUG-23 in the packaged extension, with real scrollbars, browser zoom and every panel position.
// Uses disposable profiles and a synthetic player. Pass a folder to test another unpacked build.
import { launchProfile, openPopup } from './installed-profile.mjs';
import { openPlayer } from './installed-player.mjs';
import { assertStill, burst, cross, overflow, watch } from './panel-frames.mjs';
import { reportCheck } from '../scripts/script-results.mjs';
import { unzipSync } from 'fflate';
import { mkdtempDisposableSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import assert from 'node:assert/strict';

const other = process.argv[2];
const ZOOMS = [0.75, 0.9, 1, 1.1, 1.25, 1.5];
mkdirSync('artifacts/regression', { recursive: true });

async function run(channel) {
  const scratch = mkdtempDisposableSync(resolve('artifacts/regression/' + channel + '-resize-'));
  let browser;
  try {
    const unpacked = other ? resolve(other) : join(scratch.path, 'plugin');
    const folder = other ? unpacked : 'companion';
    const { version } = JSON.parse(readFileSync(join(folder, 'manifest.json')));
    if (!other) {
      const zip = readFileSync('public/dango-companion-' + version + '.zip');
      for (const [name, bytes] of Object.entries(unzipSync(zip))) {
        const target = join(unpacked, name);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, bytes);
      }
    }
    browser = await launchProfile(channel, join(scratch.path, 'profile'), unpacked, {
      scrollbars: true,
    });
    await browser.route(/^https?:/, (route) => route.abort());
    const { page, id } = await openPopup(browser, channel, unpacked, version);
    const lab = await openPlayer(browser, page, id);
    await layouts(channel, lab);
    reportCheck(channel + ' zoom-positions');
    await editing(channel, lab, page);
    reportCheck(channel + ' capture-edit-save');
  } catch (e) {
    console.error('FAIL', channel, e.message.slice(0, 700));
    process.exitCode = 1;
  } finally {
    await browser?.close();
    scratch.remove();
  }
}

const dock = (player) =>
  player.evaluate(() => {
    const host = document.querySelector('[data-mode]');
    const { x, y } = host.getBoundingClientRect();
    return { x, y, mode: host.dataset.mode };
  });

async function layouts(channel, lab) {
  const { player, zoom, panel } = lab;
  for (const z of ZOOMS) {
    await zoom(z);
    await player.emulateMedia({ colorScheme: ZOOMS.indexOf(z) % 2 ? 'dark' : 'light' });
    // Viewport sizes are given before zoom, mouse positions after it.
    const size = (width, height) =>
      player.setViewportSize({ width: Math.round(width * z), height: Math.round(height * z) });
    const head = async () => {
      const at = await dock(player);
      return { px: at.x + 160, py: at.y + 18 };
    };
    const seen = new Set();
    const settle = async (name, mode) => {
      const label = `${channel} ${Math.round(z * 100)}% ${name}`;
      await player.waitForTimeout(150);
      assert.equal((await dock(player)).mode, mode, label + ' 位置不对');
      await cross(panel, 2);
      for (const wait of [2, 3, 4]) {
        await burst(panel, wait);
        const { changes, widths } = await watch(panel, 8);
        // Still moving after the burst has landed. The full 60 frames below decide.
        if (changes || widths.length > 1) break;
      }
      seen.add(await assertStill(panel, label));
      const { down, across, room } = await overflow(panel);
      assert.equal(across, 0, label + ' 出现横向滚动');
      if (room >= 0) assert.equal(down, 0, label + ' 放得下却有滚动条');
      await panel.evaluate(() => (window.sizeLag = 0));
      return down;
    };
    await size(1440, 900);
    await settle('右侧停靠', 'side');
    const from = await head();
    await player.mouse.move(from.px, from.py);
    await player.mouse.down();
    await player.mouse.move(from.px - 300, from.py + 120, { steps: 4 });
    await player.mouse.up();
    await settle('手动拖动', 'free');
    const to = await head();
    await player.mouse.dblclick(to.px, to.py);
    await size(900, 870);
    await settle('右下角悬浮', 'float');
    await size(1440, 330);
    assert.ok((await settle('矮窗口', 'side')) > 0, '矮窗口应能滚动');
    await size(1440, 900);
    await player.evaluate(() => document.querySelector('[data-dango-player]').requestFullscreen());
    await settle('全屏', 'float');
    await player.evaluate(() => document.exitFullscreen());
    assert.equal(
      seen.size,
      1,
      `${channel} ${Math.round(z * 100)}% 不同位置的截图宽度不一致 ${[...seen]}`,
    );
    await size(340, 800);
    await settle('窄窗口', 'float');
    console.log('PASS', channel, Math.round(z * 100) + '%', 'preview', [...seen][0]);
  }
  await player.emulateMedia({ colorScheme: null });
  await zoom(1);
  await player.setViewportSize({ width: 1440, height: 900 });
}

async function editing(channel, { player, panel, mark }, page) {
  const field = panel.locator('[data-key="rec-text"]');
  const shot = panel.locator('.record-shot');
  const rows = () =>
    page.evaluate(async () =>
      Object.values(await chrome.storage.local.get(null)).flatMap((b) => b?.rows || []),
    );
  const original = (await rows())[0].image;
  const width = await assertStill(panel, channel + ' 编辑前');
  const still = async (label) =>
    assert.equal(await assertStill(panel, channel + ' ' + label), width, label + ' 预览宽度变了');

  await field.click();
  const typing = watch(panel, 90);
  for (const line of ['第一行', '第二行', '第三行', '第四行', '第五行']) {
    await player.keyboard.insertText(line);
    await player.keyboard.press('Enter');
  }
  assert.deepEqual((await typing).widths, [width], '打字过程中预览宽度变了');
  await still('多行描述');
  for (let i = 0; i < 9; i++) await player.keyboard.press('Backspace');
  await still('删除文字');
  await panel.locator('.time-chip').click();
  const time = panel.getByLabel('时间', { exact: true });
  await time.fill('00:34');
  await still('修改时间');
  await time.press('Enter');
  await panel.getByRole('button', { name: /^保存/ }).click();

  // Capture again straight after saving, then several more without saving in between.
  await mark(1080);
  await panel.waitForFunction((old) => {
    const img = document.querySelector('.record-shot');
    return img?.complete && img.src !== old && img.naturalWidth === 1920;
  }, original);
  await still('保存后立即再截');
  await field.fill('第二张');
  for (const [n, quality] of [720, 1080, 720].entries()) {
    const before = await panel.evaluate(() => ui.record.row);
    await mark(quality);
    // The new row's own editor exists once its draft does.
    await panel.waitForFunction(
      (old) => ui.record && ui.record.row !== old && ui.recordDraft,
      before,
    );
    await field.fill('连截 ' + (n + 1) + '\n第二行');
  }
  await still('连续截图');
  const last = await shot.getAttribute('src');
  await panel.getByRole('button', { name: /^保存/ }).click();
  const deadline = Date.now() + 5000;
  while ((await rows()).at(-1)?.text !== '连截 3\n第二行') {
    if (Date.now() > deadline) throw Error('最后一张没有存好');
    await page.waitForTimeout(50);
  }
  const saved = await rows();
  assert.deepEqual(
    saved.map((r) => r.text),
    ['第一行\n第二行\n第三行', '第二张', '连截 1\n第二行', '连截 2\n第二行', '连截 3\n第二行'],
  );
  assert.equal(saved[0].seconds, 34);
  assert.equal(saved[0].image, original, '编辑后截图原件变了');
  assert.equal(saved.at(-1).image, last, '预览与存下的截图不是同一张');
  const sizes = await page.evaluate(
    (images) =>
      Promise.all(
        images.map(async (src) => {
          const img = new Image();
          img.src = src;
          await img.decode();
          return img.naturalWidth + 'x' + img.naturalHeight;
        }),
      ),
    saved.map((r) => r.image),
  );
  assert.deepEqual(sizes, ['1280x720', '1920x1080', '1280x720', '1920x1080', '1280x720']);
  console.log('PASS', channel, 'typing, time edit, save and repeated captures');
}

await Promise.all(['chrome', 'msedge'].map(run));
