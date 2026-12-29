import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { laboratory, launch } from './companion-lab.mjs';
import { assertStill, burst, cross, delaySizes, overflow, watch } from './panel-frames.mjs';

let browser;
before(async () => {
  browser = await launch({ scrollbars: true });
});
after(() => browser?.close());

// Put the panel beside a player, where its height follows the content.
async function beside(t, css = '') {
  const lab = await laboratory(t, browser, new Map());
  const panel = await lab.dock();
  await lab.client.setViewportSize({ width: 1440, height: 900 });
  await lab.client.evaluate(() => {
    const player = document.createElement('div');
    player.dataset.dangoPlayer = '';
    player.style.cssText = 'position:absolute;left:0;top:0;width:800px;height:450px';
    document.body.append(player);
    dispatchEvent(new Event('resize'));
  });
  if (css) await panel.addStyleTag({ content: css });
  await delaySizes(panel);
  await panel.evaluate(() => new Promise((done) => setTimeout(done, 200)));
  assert.equal(await lab.client.locator('[data-mode]').getAttribute('data-mode'), 'side');
  return { ...lab, panel };
}
const bar = (panel) => panel.evaluate(() => innerWidth - document.body.clientWidth);

test('BUG-23 负对照 · 撤掉预留的滚动条宽度，截图预览必须重新来回缩放', async (t) => {
  const { panel } = await beside(
    t,
    `html[data-embed='panel'] { overflow: visible !important }
     html[data-embed='panel'] body { scrollbar-gutter: auto !important }
     html[data-embed='panel'] #app { padding: 12px 12px 10px !important }`,
  );
  let most = 0;
  for (const lag of [1, 2, 1, 2]) {
    await cross(panel, lag);
    const seen = await watch(panel);
    if (seen.widths.length === 2) most = Math.max(most, seen.changes);
    await burst(panel, 3, 0);
  }
  assert.ok(most >= 20, '旧布局没有复现闪动，这组检查测不出问题 ' + most);
});

test('BUG-23 高度消息延迟时反复输入，停下后截图、文字和按钮 60 帧不动', async (t) => {
  const { panel, errors } = await beside(t);
  assert.ok((await bar(panel)) > 0, '测试浏览器没有真实滚动条，测不出问题');
  const widths = new Set();
  for (const lag of [1, 2, 3]) {
    await cross(panel, lag);
    widths.add(await assertStill(panel, `延迟 ${lag} 两条消息交错`));
    for (const wait of [1, 2, 3, 4]) {
      await burst(panel, wait, lag);
      const seen = await watch(panel, 20);
      seen.widths.forEach((width) => widths.add(width));
    }
    widths.add(await assertStill(panel, `延迟 ${lag} 反复输入`));
  }
  assert.equal(widths.size, 1);
  assert.deepEqual(errors, []);
});

test('BUG-23 滚动条出现和消失不改变截图宽度，放得下时不留滚动条，放不下时能滚到底', async (t) => {
  const { client, panel, errors } = await beside(t);
  const field = panel.locator('[data-key="rec-text"]');
  const width = await assertStill(panel, '初始');
  const height = await panel.evaluate(() => innerHeight);
  assert.ok((await overflow(panel)).down === 0, '放得下时不应滚动');

  // Every frame while the panel grows and shrinks, not only the settled ones.
  const typing = watch(panel, 90);
  for (const n of [1, 3, 5, 8, 2, 0]) {
    await field.fill(Array(n).fill('字').join('\n'));
    await panel.evaluate(() => new Promise((done) => setTimeout(done, 120)));
  }
  assert.deepEqual((await typing).widths, [width], '打字时截图宽度变了');

  await field.fill(Array(8).fill('字').join('\n'));
  await assertStill(panel, '多行');
  assert.ok((await panel.evaluate(() => innerHeight)) > height + 60, '浮窗没有随内容长高');
  assert.equal((await overflow(panel)).down, 0);

  await client.setViewportSize({ width: 1440, height: 320 });
  await panel.waitForFunction(() => document.body.scrollHeight > document.body.clientHeight);
  assert.equal(await assertStill(panel, '窗口变矮'), width, '出现滚动条后截图宽度变了');
  assert.equal((await overflow(panel)).across, 0, '不应出现横向滚动');
  const frame = await client.locator('iframe[title="团子陪看浮窗"]').boundingBox();
  await client.mouse.move(frame.x + 60, frame.y + 60);
  await client.mouse.wheel(0, 2000);
  await panel.waitForFunction(() => {
    const save = document.querySelector('.record .btn-yellow').getBoundingClientRect();
    return document.body.scrollTop > 0 && save.bottom <= innerHeight;
  });

  await client.setViewportSize({ width: 1440, height: 900 });
  await field.fill('');
  assert.equal(await assertStill(panel, '恢复'), width);
  assert.equal((await overflow(panel)).down, 0);
  assert.ok(Math.abs((await panel.evaluate(() => innerHeight)) - height) <= 1, '浮窗没有收回');
  assert.deepEqual(errors, []);
});
