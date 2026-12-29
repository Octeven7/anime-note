// The playback panel while the page around it changes: fullscreen (BUG-25), a cancelled
// close, and a sealed batch that is deleted afterwards. Only the web page is left out.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { laboratory, launch } from './companion-lab.mjs';

let browser;
before(async () => {
  browser = await launch();
});
after(() => browser?.close());

async function open(t, prepare) {
  const lab = await laboratory(t, browser, new Map());
  if (prepare) await lab.client.addInitScript(prepare);
  const panel = await lab.dock();
  const { client } = lab;
  await client.evaluate(() => {
    const player = document.createElement('div');
    player.dataset.dangoPlayer = '';
    player.style.cssText = 'width:640px;height:360px;background:#000';
    document.body.append(player);
  });
  let loads = 0;
  client.on('framenavigated', (f) => {
    if (f === panel) loads++;
  });
  return {
    ...lab,
    panel,
    input: panel.locator('[data-key="rec-text"]'),
    frame: client.locator('iframe'),
    loads: () => loads,
    rows: () => client.evaluate(() => window.batches()),
    shoot: (seconds, color) => client.evaluate(([s, c]) => window.shoot(s, c), [seconds, color]),
    time: (text) =>
      panel.waitForFunction((t) => document.querySelector('.time-chip')?.textContent === t, text),
  };
}
/** Enter fullscreen with an element, or leave it, and wait for the panel to follow. */
async function fullscreen(client, target) {
  await client.evaluate(async (target) => {
    const changed = new Promise((r) =>
      document.addEventListener('fullscreenchange', r, { once: true }),
    );
    if (target) await document.querySelector(target).requestFullscreen();
    else await document.exitFullscreen();
    await changed;
  }, target);
  await delay(120);
}
const caret = (input) => input.evaluate((el) => [el.selectionStart, el.selectionEnd]);
const byTime = (list) =>
  list.flatMap((b) => b.rows.map((r) => [r.seconds, r.text])).sort((x, y) => x[0] - y[0]);

test('BUG-25 反复进出全屏，没保存的字、选区、截图和时间都不变', { timeout: 30000 }, async (t) => {
  const lab = await open(t);
  const { client, panel, input, frame, errors } = lab;
  const [first] = (await lab.rows())[0].rows;
  await input.fill('全屏前写的\n第二行 🎵');
  await panel.locator('.time-chip').click();
  await panel.getByLabel('时间', { exact: true }).fill('00:12');
  await panel.getByLabel('时间', { exact: true }).press('Enter');
  await input.focus();
  await input.evaluate((el) => el.setSelectionRange(2, 5));
  for (let n = 0; n < 4; n++) {
    await fullscreen(client, '[data-dango-player]');
    assert.equal(await input.inputValue(), '全屏前写的\n第二行 🎵', '进全屏丢字，第 ' + n + ' 次');
    assert.equal(await frame.isVisible(), true, '全屏里看不到浮窗');
    assert.equal(
      await client.evaluate(() =>
        document.fullscreenElement.contains(document.querySelector('[data-mode]')),
      ),
      true,
    );
    await fullscreen(client);
    assert.equal(await input.inputValue(), '全屏前写的\n第二行 🎵', '退全屏丢字，第 ' + n + ' 次');
    assert.deepEqual(await caret(input), [2, 5]);
  }
  assert.equal(await panel.evaluate(() => document.activeElement.dataset.key), 'rec-text');
  assert.equal(await panel.locator('.record-shot').getAttribute('src'), first.image);
  await client.keyboard.press('Control+Enter');
  await input.waitFor({ state: 'hidden' });
  const saved = await lab.rows();
  assert.deepEqual(saved.length, 1);
  assert.deepEqual(saved[0].rows, [{ ...first, seconds: 12, text: '全屏前写的\n第二行 🎵' }]);
  assert.deepEqual(errors, []);
});

test('BUG-25 中文没选完词就切全屏，组字不断，选完的词留在原处', { timeout: 30000 }, async (t) => {
  const lab = await open(t);
  const { client, panel, input, errors } = lab;
  await input.focus();
  await client.keyboard.insertText('开头');
  const cdp = await client.context().newCDPSession(client);
  await cdp.send('Input.imeSetComposition', { text: "liu'x", selectionStart: 5, selectionEnd: 5 });
  await fullscreen(client, '[data-dango-player]');
  assert.equal(await input.inputValue(), "开头liu'x");
  await cdp.send('Input.imeSetComposition', {
    text: "liu'xing",
    selectionStart: 8,
    selectionEnd: 8,
  });
  await fullscreen(client);
  await cdp.send('Input.insertText', { text: '流星' });
  await panel.waitForFunction(() => !ui.recordDraft.composing);
  assert.equal(await input.inputValue(), '开头流星');
  await input.press('Control+Enter');
  await input.waitFor({ state: 'hidden' });
  assert.deepEqual(byTime(await lab.rows()), [[11, '开头流星']]);
  assert.deepEqual(errors, []);
});

test(
  'BUG-25 保存没写完就切全屏，接着打的字也写进去，不重复也不覆盖',
  { timeout: 30000 },
  async (t) => {
    const lab = await open(t);
    const { client, panel, input, errors } = lab;
    await input.fill('先写的');
    await panel.evaluate(() => {
      const edit = DangoSource.editRow;
      window.writes = [];
      DangoSource.editRow = async (...args) => {
        window.writes.push(args[3]);
        if (window.writes.length === 1) await new Promise((r) => (window.resumeEdit = r));
        return edit(...args);
      };
    });
    await lab.shoot(22, 'blue');
    await panel.waitForFunction(() => !!window.resumeEdit);
    await fullscreen(client, '[data-dango-player]');
    await input.focus();
    await input.press('End');
    await client.keyboard.insertText('，接着写的');
    await fullscreen(client);
    await panel.evaluate(() => window.resumeEdit());
    await lab.time('00:22');
    assert.equal(await input.inputValue(), '');
    assert.deepEqual(await panel.evaluate(() => window.writes), ['先写的', '先写的，接着写的']);
    await fullscreen(client, '[data-dango-player]');
    await input.fill('第二张');
    await fullscreen(client);
    await input.press('Control+Enter');
    await input.waitFor({ state: 'hidden' });
    assert.deepEqual(byTime(await lab.rows()), [
      [11, '先写的，接着写的'],
      [22, '第二张'],
    ]);
    assert.deepEqual(errors, []);
  },
);

for (const composing of [false, true])
  test(
    'BUG-25 原生视频全屏时暂时隐藏，退出后' + (composing ? '还能接着选词' : '原文和光标都还在'),
    { timeout: 30000 },
    async (t) => {
      const lab = await open(t);
      const { client, panel, input, frame, errors } = lab;
      await input.focus();
      await client.keyboard.insertText('原生全屏前');
      if (composing) {
        const cdp = await client.context().newCDPSession(client);
        await cdp.send('Input.imeSetComposition', {
          text: 'liu',
          selectionStart: 3,
          selectionEnd: 3,
        });
      }
      await fullscreen(client, 'video');
      assert.equal(await frame.isVisible(), false);
      await fullscreen(client);
      await frame.waitFor();
      assert.equal(await input.inputValue(), composing ? '原生全屏前liu' : '原生全屏前');
      // Typing goes on where it stopped, without clicking the panel again. An unfinished
      // composition is still open, so the chosen word replaces its letters.
      await client.keyboard.insertText('流星');
      await panel.waitForFunction(() => !ui.recordDraft.composing);
      assert.equal(await input.inputValue(), '原生全屏前流星');
      const end = '原生全屏前流星'.length;
      assert.deepEqual(await caret(input), [end, end]);
      await client.keyboard.press('ArrowLeft');
      assert.deepEqual(await caret(input), [end - 1, end - 1], '回来后方向键没有反应');
      await input.press('Control+Enter');
      await input.waitFor({ state: 'hidden' });
      assert.deepEqual(byTime(await lab.rows()), [[11, '原生全屏前流星']]);
      assert.deepEqual(errors, []);
    },
  );

test(
  'BUG-25 原生全屏里又截一张，退出后上一张的字已写好，进入新一张',
  { timeout: 30000 },
  async (t) => {
    const lab = await open(t);
    const { client, input, errors } = lab;
    await input.fill('全屏前没保存');
    await fullscreen(client, 'video');
    await lab.shoot(22, 'blue');
    await fullscreen(client);
    await lab.time('00:22');
    await input.fill('第二张');
    await input.press('Escape');
    await input.waitFor({ state: 'hidden' });
    assert.deepEqual(byTime(await lab.rows()), [
      [11, '全屏前没保存'],
      [22, '第二张'],
    ]);
    assert.deepEqual(errors, []);
  },
);

test(
  'BUG-25 旧浏览器不能无损移动，全屏时先藏起浮窗，退出后原文还在',
  { timeout: 30000 },
  async (t) => {
    const lab = await open(t, () => {
      delete Element.prototype.moveBefore;
    });
    const { client, input, frame, errors } = lab;
    await input.fill('旧浏览器');
    for (let n = 0; n < 2; n++) {
      await fullscreen(client, '[data-dango-player]');
      assert.equal(await frame.isVisible(), false);
      await fullscreen(client);
      await frame.waitFor();
      assert.equal(await input.inputValue(), '旧浏览器');
    }
    await input.press('Control+Enter');
    await input.waitFor({ state: 'hidden' });
    assert.deepEqual(byTime(await lab.rows()), [[11, '旧浏览器']]);
    assert.deepEqual(errors, []);
  },
);

/** Leave unsaved text behind on a batch that can no longer be written. */
async function lose(lab, gone, text = '文字还在') {
  const [batch] = await lab.rows();
  await lab.input.fill(text);
  if (gone === '删除') await lab.panel.evaluate((id) => DangoSource.deleteBatch(id), batch.id);
  else
    await lab.client.evaluate((id) => chrome.runtime.sendMessage({ type: 'finish', id }), batch.id);
  await lab.panel.getByRole('button', { name: '复制文字' }).waitFor();
  return batch;
}
const next = (panel) => panel.getByRole('button', { name: '放弃，写新截图' });
const close = (client) => client.getByRole('button', { name: '关闭浮窗' }).click();

for (const gone of ['删除', '封存'])
  for (const way of ['点取消', '按 Esc'])
    test(
      `P2 批次被${gone}后关闭浮窗又${way}，还能进入等着写的新截图`,
      { timeout: 30000 },
      async (t) => {
        const lab = await open(t);
        const { client, panel, input, errors } = lab;
        await lose(lab, gone);
        await lab.shoot(22, 'blue');
        await next(panel).waitFor();
        // Twice, because the first cancel must leave nothing behind for the second.
        for (let n = 0; n < 2; n++) {
          await close(client);
          await panel.locator('dialog[open]').waitFor();
          if (way === '点取消') await panel.getByRole('button', { name: '取消' }).click();
          else await panel.locator('dialog').press('Escape');
          await panel.locator('dialog').waitFor({ state: 'detached' });
          await next(panel).waitFor();
          assert.equal(await input.inputValue(), '文字还在');
        }
        await next(panel).click();
        await panel.locator('dialog .btn-danger').click();
        await lab.time('00:22');
        assert.equal(await lab.frame.isVisible(), true);
        await input.fill('接着写第 22 秒');
        await input.press('Control+Enter');
        await input.waitFor({ state: 'hidden' });
        assert.deepEqual(byTime(await lab.rows()).at(-1), [22, '接着写第 22 秒']);
        assert.deepEqual(errors, []);
      },
    );

test('P2 关闭确认框开着时又截一张，取消或放弃都以最新一张为准', { timeout: 30000 }, async (t) => {
  for (const cancel of [true, false]) {
    const lab = await open(t);
    const { client, panel, input, errors } = lab;
    await lose(lab, '删除');
    await lab.shoot(22, 'blue');
    await next(panel).waitFor();
    await close(client);
    await panel.locator('dialog[open]').waitFor();
    await lab.shoot(33, 'green');
    await panel.waitForFunction(() => location.hash.includes('record='));
    if (cancel) {
      await panel.getByRole('button', { name: '取消' }).click();
      await delay(150);
      assert.equal(await input.inputValue(), '文字还在');
      await next(panel).click();
    }
    await panel.locator('dialog .btn-danger').click();
    await lab.time('00:33');
    assert.equal(await lab.frame.isVisible(), true);
    assert.equal(await input.inputValue(), '');
    assert.deepEqual(errors, []);
  }
});

test(
  'P2 明确确认关闭时收起浮窗，新截图留在本机，下次截图照常打开',
  { timeout: 30000 },
  async (t) => {
    const lab = await open(t);
    const { client, panel, input, frame, errors } = lab;
    await lose(lab, '删除');
    await lab.shoot(22, 'blue');
    await next(panel).waitFor();
    await close(client);
    await panel.locator('dialog .btn-danger').click();
    await frame.waitFor({ state: 'hidden' });
    assert.deepEqual(byTime(await lab.rows()), [[22, '']]);
    await lab.shoot(33, 'green');
    await lab.time('00:33');
    assert.equal(await input.inputValue(), '');
    assert.deepEqual(errors, []);
  },
);

test('P2 恢复原文时点设置，不会丢掉等着写的新截图', { timeout: 30000 }, async (t) => {
  const lab = await open(t);
  const { client, panel, input, errors } = lab;
  await lose(lab, '删除');
  await lab.shoot(22, 'blue');
  await next(panel).waitFor();
  await client.getByRole('button', { name: '设置' }).click();
  await panel.getByText('先复制或放弃这段字').waitFor();
  await next(panel).waitFor();
  await next(panel).click();
  await panel.locator('dialog .btn-danger').click();
  await lab.time('00:22');
  assert.equal(await input.inputValue(), '');
  assert.deepEqual(errors, []);
});

test('P2 封存后又删除，提示改成已不在本机，原文还能选中复制', { timeout: 30000 }, async (t) => {
  const lab = await open(t);
  const { panel, input, errors } = lab;
  const old = await lose(lab, '封存', '没存好');
  const alert = panel.locator('.record [role=alert]');
  assert.match(await alert.innerText(), /已进入同步/);
  assert.doesNotMatch(await alert.innerText(), /网页/, '没有上传回执，不能说网页里有草稿');
  await panel.evaluate((id) => DangoSource.deleteBatch(id), old.id);
  await alert.filter({ hasText: '已不在这台电脑上' }).waitFor();
  assert.doesNotMatch(await alert.innerText(), /同步|网页/);
  assert.equal(await input.inputValue(), '没存好');
  assert.equal(await input.isVisible(), true);
  await input.focus();
  await input.press('Control+A');
  assert.equal(await panel.evaluate(() => String(getSelection()) || 'none'), '没存好');
  await delay(300);
  assert.deepEqual(await lab.rows(), [], '已删除的批次被恢复');
  assert.deepEqual(errors, []);
});

test(
  'P2 封存后有上传回执才说到网页补，读空一次或读取失败都不算已删除',
  { timeout: 30000 },
  async (t) => {
    const lab = await open(t);
    const { client, panel, input, errors } = lab;
    const old = await lose(lab, '封存', '没存好');
    const alert = panel.locator('.record [role=alert]');
    await panel.evaluate(async () => {
      const { state } = DangoSource;
      DangoSource.state = async () => {
        DangoSource.state = state;
        return { ...(await state()), batches: [] };
      };
      await refresh();
    });
    // Longer than the second look takes.
    for (let n = 0; n < 8; n++) {
      assert.match(await alert.innerText(), /已进入同步/, '读空一次就当成已删除');
      await delay(60);
    }
    await panel.evaluate(async () => {
      const { state } = DangoSource;
      window.recover = () => (DangoSource.state = state);
      let first = true;
      DangoSource.state = async () => {
        if (!first) throw Error('测试读取失败');
        first = false;
        return { ...(await state()), batches: [] };
      };
      await refresh();
    });
    await delay(400);
    assert.match(await alert.innerText(), /已进入同步/, '读取失败被当成已删除');
    assert.equal(await input.inputValue(), '没存好');
    await panel.evaluate(() => window.recover());
    await client.evaluate(async (id) => {
      const key = 'batch:' + id;
      const batch = (await chrome.storage.local.get(key))[key];
      batch.receipt = { account: 'local', noteId: 'note_abc', subjectId: 'subject_abc' };
      await chrome.storage.local.set({ [key]: batch });
    }, old.id);
    await alert.filter({ hasText: '网页' }).waitFor();
    const [kept] = await lab.rows();
    assert.deepEqual([kept.sealed, kept.rows], [true, old.rows], '已封存的批次被改写');
    assert.deepEqual(errors, []);
  },
);

// Plan C: the site replaces the whole player while a caption is unsaved, which destroys the
// panel. It comes back with the words on the same frame and writes nothing by itself.
const replacePlayer = () => {
  const old = document.querySelector('[data-dango-player]');
  old.replaceWith(old.cloneNode(false));
};
const emptyPlayer = () => document.querySelector('[data-dango-player]').replaceChildren();

/** Run `change` on the page and return the panel that replaces the destroyed one. */
async function rebuilt(lab, change = replacePlayer, { panel = lab.panel, wait } = {}) {
  await panel.evaluate(() => (window.old = true));
  await lab.client.evaluate(change);
  if (wait) await wait();
  for (let n = 0; n < 100; n++) {
    try {
      const frame = await (await lab.frame.elementHandle()).contentFrame();
      const ready = await frame.evaluate(
        () => !window.old && !!document.querySelector('[data-key="rec-text"]'),
      );
      if (ready)
        return {
          panel: frame,
          input: frame.locator('[data-key="rec-text"]'),
          time: (text) =>
            frame.waitForFunction(
              (t) => document.querySelector('.time-chip')?.textContent === t,
              text,
            ),
        };
    } catch {}
    await delay(50);
  }
  throw Error('浮窗没有带着编辑框回来');
}
const drafts = (panel) =>
  panel.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith('dango-draft:')));
const setTime = async (panel, value) => {
  await panel.locator('.time-chip').click();
  await panel.getByLabel('时间', { exact: true }).fill(value);
  await panel.getByLabel('时间', { exact: true }).press('Enter');
};
/** Change the stored batch the way another writer would. */
const rewrite = (client, change) =>
  client.evaluate(async (change) => {
    const [key, batch] = Object.entries(await chrome.storage.local.get(null)).find(([k]) =>
      k.startsWith('batch:'),
    );
    Object.assign(batch.rows[0], change);
    await chrome.storage.local.set({ [key]: batch });
  }, change);

for (const [name, change] of [
  ['拆掉播放器外层', replacePlayer],
  ['只清空全屏元素内部、不退出全屏', emptyPlayer],
])
  test(`方案 C 全屏中${name}，字和时间回到原来那张`, { timeout: 30000 }, async (t) => {
    const lab = await open(t);
    const { client, input, errors } = lab;
    const [first] = (await lab.rows())[0].rows;
    await input.fill('拆掉前写的\n第二行 🎵');
    await setTime(lab.panel, '00:12');
    await fullscreen(client, '[data-dango-player]');
    const next = await rebuilt(lab, change);
    assert.equal(await next.input.inputValue(), '拆掉前写的\n第二行 🎵');
    await next.time('00:12');
    assert.equal(await lab.frame.isVisible(), true);
    await delay(200);
    assert.deepEqual((await lab.rows())[0].rows, [first], '没按保存就写进了记录');
    await next.input.press('Control+Enter');
    await next.input.waitFor({ state: 'hidden' });
    assert.deepEqual((await lab.rows())[0].rows, [
      { ...first, seconds: 12, text: '拆掉前写的\n第二行 🎵' },
    ]);
    assert.deepEqual(await drafts(next.panel), []);
    await lab.shoot(22, 'blue');
    await next.time('00:22');
    assert.equal(await next.input.inputValue(), '', '下一张继承了上一张的字');
    assert.deepEqual(errors, []);
  });

test('方案 C 中文没选完词、时间填错时拆掉外层，原样回来', { timeout: 30000 }, async (t) => {
  const lab = await open(t);
  const { client, input, errors } = lab;
  await setTime(lab.panel, '9:99');
  await input.focus();
  await client.keyboard.insertText('开头');
  const cdp = await client.context().newCDPSession(client);
  await cdp.send('Input.imeSetComposition', { text: 'liu', selectionStart: 3, selectionEnd: 3 });
  await fullscreen(client, '[data-dango-player]');
  const next = await rebuilt(lab);
  assert.equal(await next.input.inputValue(), '开头liu');
  await next.time('9:99');
  assert.equal(await next.panel.getByRole('button', { name: /^保存/ }).isDisabled(), true);
  assert.deepEqual(byTime(await lab.rows()), [[11, '']]);
  assert.deepEqual(errors, []);
});

/** Make the next write to the batch wait, as a slow disk or a sleeping worker would. */
const holdWrite = (client) =>
  client.evaluate(() => {
    const area = chrome.storage.local;
    const set = area.set;
    window.writes = [];
    area.set = async function (values) {
      for (const v of Object.values(values))
        if (v?.rows) window.writes.push(v.rows.map((r) => r.text));
      await new Promise((r) => (window.release = r));
      area.set = async function (later) {
        for (const v of Object.values(later))
          if (v?.rows) window.writes.push(v.rows.map((r) => r.text));
        return set.call(this, later);
      };
      return set.call(this, values);
    };
  });

for (const [name, more] of [
  ['之后又打了字', '，又补了一句'],
  ['之后没再改', ''],
])
  test(`方案 C 保存还没写完就拆掉，${name}，不误报冲突`, { timeout: 30000 }, async (t) => {
    const lab = await open(t);
    const { client, input, errors } = lab;
    await input.fill('第一版');
    await fullscreen(client, '[data-dango-player]');
    await holdWrite(client);
    await input.press('Control+Enter');
    await client.waitForFunction(() => !!window.release);
    if (more) await input.pressSequentially(more);
    const next = await rebuilt(lab, replacePlayer, {
      wait: async () => {
        await delay(300);
        await client.evaluate(() => window.release());
      },
    });
    assert.equal(await next.input.inputValue(), '第一版' + more);
    assert.equal(await next.panel.getByRole('button', { name: '复制文字' }).count(), 0);
    await next.input.press('Control+Enter');
    await next.input.waitFor({ state: 'hidden' });
    assert.deepEqual(byTime(await lab.rows()), [[11, '第一版' + more]]);
    assert.equal(await client.evaluate(() => window.writes.length), more ? 2 : 1, '重复写了');
    assert.deepEqual(await drafts(next.panel), []);
    assert.deepEqual(errors, []);
  });

for (const [name, gone, tip] of [
  ['被别处改过', (lab) => rewrite(lab.client, { text: '别处改的' }), /不一样/],
  [
    '已经封存',
    (lab) =>
      lab.client.evaluate(async () => {
        const [b] = await window.batches();
        const all = await chrome.storage.local.get(null);
        const key = Object.keys(all).find((k) => k.startsWith('batch:'));
        await chrome.storage.local.set({ [key]: { ...b, sealed: true } });
      }),
    /已进入同步/,
  ],
  [
    '已经删除',
    (lab) =>
      lab.client.evaluate(async () => {
        const all = await chrome.storage.local.get(null);
        await chrome.storage.local.remove(Object.keys(all).find((k) => k.startsWith('batch:')));
      }),
    /已不在这台电脑上/,
  ],
])
  test(`方案 C 拆掉时原记录${name}，只能复制或放弃`, { timeout: 30000 }, async (t) => {
    const lab = await open(t);
    const { client, input, errors } = lab;
    await input.fill('没存上的字');
    await fullscreen(client, '[data-dango-player]');
    await gone(lab);
    const before = await lab.rows();
    let next = await rebuilt(lab);
    const alert = next.panel.locator('.record [role=alert]');
    await alert.filter({ hasText: tip }).waitFor();
    assert.equal(await next.input.inputValue(), '没存上的字');
    assert.equal(await next.input.getAttribute('readonly'), '');
    assert.equal(await next.panel.getByRole('button', { name: /^保存/ }).count(), 0);
    // Still there after a second rebuild.
    await fullscreen(client, '[data-dango-player]');
    next = await rebuilt(lab, replacePlayer, { panel: next.panel });
    assert.equal(await next.input.inputValue(), '没存上的字');
    await delay(300);
    assert.deepEqual(await lab.rows(), before, '旧记录被改写或复活');
    await next.panel.getByRole('button', { name: /放弃/ }).click();
    await next.panel.locator('dialog .btn-danger').click();
    await next.input.waitFor({ state: 'hidden' });
    assert.deepEqual(await drafts(next.panel), []);
    assert.deepEqual(errors, []);
  });

test('方案 C 重建时读不到状态，字先留着，读到后能接着写', { timeout: 30000 }, async (t) => {
  const lab = await open(t);
  const { client, input, errors } = lab;
  await input.fill('读不到的时候');
  await fullscreen(client, '[data-dango-player]');
  await client.evaluate(() => {
    const area = chrome.storage.local;
    const get = area.get;
    window.recover = () => (area.get = get);
    area.get = async () => {
      throw Error('测试读取失败');
    };
  });
  const next = await rebuilt(lab);
  await next.panel.getByRole('button', { name: '复制文字' }).waitFor();
  assert.equal(await next.input.inputValue(), '读不到的时候');
  await client.evaluate(() => window.recover());
  await next.panel.getByRole('button', { name: '重新读取' }).click();
  await next.panel.getByRole('button', { name: /^保存/ }).waitFor();
  await next.input.press('Control+Enter');
  await next.input.waitFor({ state: 'hidden' });
  assert.deepEqual(byTime(await lab.rows()), [[11, '读不到的时候']]);
  assert.deepEqual(errors, []);
});

test(
  '方案 C 下一张在等着时拆掉，先回到上一张，保存后进入空白的下一张',
  { timeout: 30000 },
  async (t) => {
    const lab = await open(t);
    const { client, input, errors } = lab;
    await input.focus();
    const cdp = await client.context().newCDPSession(client);
    await cdp.send('Input.imeSetComposition', {
      text: 'shang',
      selectionStart: 5,
      selectionEnd: 5,
    });
    await fullscreen(client, '[data-dango-player]');
    await lab.shoot(22, 'blue');
    const next = await rebuilt(lab);
    await next.time('00:11');
    assert.equal(await next.input.inputValue(), 'shang');
    assert.deepEqual(byTime(await lab.rows()), [
      [11, ''],
      [22, ''],
    ]);
    await next.input.press('Control+Enter');
    await next.time('00:22');
    assert.equal(await next.input.inputValue(), '');
    assert.deepEqual(byTime(await lab.rows()), [
      [11, 'shang'],
      [22, ''],
    ]);
    assert.deepEqual(errors, []);
  },
);

test('方案 C 保存过或删掉的字，不会在重建后回来', { timeout: 30000 }, async (t) => {
  const lab = await open(t);
  const { client, panel, input, errors } = lab;
  await input.fill('已经保存');
  await input.press('Control+Enter');
  await input.waitFor({ state: 'hidden' });
  assert.deepEqual(await drafts(panel), []);
  await lab.shoot(22, 'blue');
  await lab.time('00:22');
  await input.fill('要删掉的');
  await panel.getByRole('button', { name: '删掉这张' }).click();
  await panel.locator('dialog .btn-danger').click();
  await input.waitFor({ state: 'hidden' });
  assert.deepEqual(await drafts(panel), []);
  await lab.shoot(33, 'green');
  await lab.time('00:33');
  await fullscreen(client, '[data-dango-player]');
  const next = await rebuilt(lab);
  await next.time('00:33');
  assert.equal(await next.input.inputValue(), '');
  assert.deepEqual(errors, []);
});

test('方案 C 临时保护写不进去时明示，也不留下更早的旧字', { timeout: 30000 }, async (t) => {
  const lab = await open(t);
  const { panel, input, errors } = lab;
  const warning = panel.getByText('这几个字暂时没有临时保护');
  await input.fill('早一点的字');
  assert.equal(await warning.isVisible(), false);
  assert.equal((await drafts(panel)).length, 1);
  await panel.evaluate(() => {
    const set = Storage.prototype.setItem;
    window.mend = () => (Storage.prototype.setItem = set);
    Storage.prototype.setItem = () => {
      throw new DOMException('full', 'QuotaExceededError');
    };
  });
  await input.pressSequentially('，再多几个');
  await warning.waitFor();
  assert.deepEqual(await drafts(panel), []);
  assert.equal(await input.inputValue(), '早一点的字，再多几个');
  await panel.evaluate(() => window.mend());
  await input.pressSequentially('。');
  await warning.waitFor({ state: 'hidden' });
  assert.equal((await drafts(panel)).length, 1);
  assert.deepEqual(errors, []);
});

test(
  '方案 C 关闭确认框开着时拆掉，取消和放弃照常，等着写的新截图还在',
  { timeout: 30000 },
  async (t) => {
    const lab = await open(t);
    const { client, input, errors } = lab;
    await lose(lab, '删除');
    await lab.shoot(22, 'blue');
    await next(lab.panel).waitFor();
    await fullscreen(client, '[data-dango-player]');
    await close(client);
    await lab.panel.locator('dialog[open]').waitFor();
    const after = await rebuilt(lab);
    assert.equal(await after.input.inputValue(), '文字还在');
    await close(client);
    await after.panel.locator('dialog[open]').waitFor();
    await after.panel.getByRole('button', { name: '取消' }).click();
    await after.panel.locator('dialog').waitFor({ state: 'detached' });
    assert.equal(await after.input.inputValue(), '文字还在');
    await next(after.panel).click();
    await after.panel.locator('dialog .btn-danger').click();
    await after.time('00:22');
    assert.equal(await after.input.inputValue(), '');
    assert.deepEqual(byTime(await lab.rows()), [[22, '']]);
    assert.deepEqual(errors, []);
  },
);
