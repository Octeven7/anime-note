import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { laboratory, launch, webBundle } from './companion-lab.mjs';
import {
  LOCAL_USER_ID,
  getNote,
  createNote,
  saveDraft,
  setCollection,
  setEpisode,
} from '../server/personal.mjs';
import { companionImages, importCompanion } from '../server/companion.mjs';
import { exportPersonal, restorePersonal } from '../server/backup.mjs';
import { openDatabase } from '../server/database.mjs';
import { bangumiConnectionService } from '../server/bangumi-connection.mjs';
import { checkFrames } from './frame-proof.mjs';

let browser, bundle;
before(async () => {
  bundle = await webBundle();
  browser = await launch();
});
after(async () => {
  await browser?.close();
});

const texts = ['第一张 · 流星', '第二张 · 音乐响起', '第三张 · 片尾 🎞'];
const times = ['00:11', '00:22', '00:33'];

// waitForFunction inspects the returned Promise itself before it resolves.
// Poll the resolved storage predicate and require an actual boolean true.
async function waitStored(client, predicate, message, arg, timeout = 8000) {
  const until = performance.now() + timeout;
  do {
    if ((await client.evaluate(predicate, arg)) === true) return;
    await delay(25);
  } while (performance.now() < until);
  assert.fail(message);
}

test(
  'NOTE-01 只有截图和时间点，切到同集另一篇手记也不能进回收站',
  { timeout: 30000 },
  async (t) => {
    const { client, db, choice, site, errors } = await laboratory(t, browser, bundle);
    createNote(db, LOCAL_USER_ID, {
      scope: 'episode',
      subjectId: choice.subjectId,
      episodeId: choice.episodeId,
      body: '另一篇手记',
    });
    const note = importCompanion(db, LOCAL_USER_ID, {
      id: crypto.randomUUID(),
      subjectId: choice.subjectId,
      episodeId: choice.episodeId,
      rows: [{ seconds: 20, text: '', image: 'data:image/jpeg;base64,/9j/2Q==' }],
    });
    const page = await site(false, note);
    await page.locator('.scene-editor input').first().waitFor();
    await page.getByText('另一篇手记', { exact: true }).first().waitFor();
    const old = page.locator('article').filter({ hasText: '另一篇手记' });
    await old.getByText('编辑 / 可见性').click();
    await page.locator('textarea').filter({ visible: true }).first().waitFor();
    await page.waitForFunction(() =>
      [...document.querySelectorAll('textarea')].some((x) => x.value === '另一篇手记'),
    );
    assert.equal(
      db.prepare('SELECT deleted_at FROM notes WHERE id=?').get(note.id).deleted_at,
      null,
    );
    assert.equal(companionImages(db, LOCAL_USER_ID, note.id).length, 1);
    assert.deepEqual(errors, []);
  },
);

for (const plugin of [true, false])
  test(
    (plugin ? 'EXT-05' : 'WIN-03') + ' 保存尚未返回时继续输入并连截，迟到的保存不得关闭新画面',
    { timeout: 30000 },
    async (t) => {
      const { client, extension, desktop, errors } = await laboratory(t, browser, bundle);
      if (plugin) await extension();
      else await desktop();
      const input = await shot(client, 0, plugin);
      await input.fill('原句');
      await client.evaluate(() => {
        const edit = DangoSource.editRow;
        let release;
        const pending = new Promise((resolve) => (release = resolve));
        DangoSource.editRow = async (...args) => {
          window.resumeEdit = release;
          await pending;
          return edit(...args);
        };
      });
      await client.locator(plugin ? '.record .btn-yellow' : '.editor .primary').click();
      await client.waitForFunction(() => !!window.resumeEdit);
      await input.fill('新句');
      await client.evaluate(() => window.shoot(22, 'blue'));
      await client.evaluate(() => window.resumeEdit());
      await client.waitForFunction(() => !ui.busy && data.batches[0].rows.length === 2);
      await waitStored(
        client,
        async () => (await window.batches())[0].rows[0].text === '新句',
        '慢写后本机没有保留新句',
      );
      await client.waitForFunction(
        (p) => (p ? ui.record?.row : ui.sel) === data.batches[0].rows[1]?.id,
        plugin,
      );
      assert.ok(await input.isVisible());
      assert.equal(await input.inputValue(), '');
      assert.deepEqual(errors, []);
    },
  );
test('CAP-03 桌面授权失效，自动同步不得上传或删除，重启后可读回', async (t) => {
  const { client, desktop, uploads, db, errors } = await laboratory(t, browser, bundle);
  await desktop();
  const input = await shot(client, 0, false);
  await input.fill('断开前');
  await client.locator('.editor .primary').click();
  await waitStored(
    client,
    async () => !ui.busy && (await window.batches())[0].rows[0].text === '断开前',
    '断开授权前未持久化',
  );
  const [batch] = await client.evaluate(() => window.batches());
  db.exec('DELETE FROM desktop_grants');
  await client.evaluate((id) => syncBatch(id, true), batch.id);
  assert.deepEqual(uploads, []);
  assert.equal(db.prepare('SELECT count(*) n FROM notes').get().n, 0);
  await client.reload();
  await client.waitForFunction(() => data?.batches.length === 1);
  assert.deepEqual(await client.evaluate(() => window.batches()), [batch]);
  assert.deepEqual(errors, []);
});
test('EXT-05 切图时存储失败，保留原文，手动重试后打开下一张', async (t) => {
  const { client, extension, errors } = await laboratory(t, browser, bundle);
  await extension();
  const input = await shot(client, 0, true);
  await input.fill('磁盘写入失败也要留下');
  await client.evaluate(() => {
    const edit = DangoSource.editRow;
    DangoSource.editRow = async () => {
      DangoSource.editRow = edit;
      throw Error('本机存储失败');
    };
  });
  await client.evaluate(() => window.shoot(22, 'blue'));
  await client.getByText('本机存储失败', { exact: false }).first().waitFor();
  assert.equal(await input.inputValue(), '磁盘写入失败也要留下');
  await client.locator('.record .btn-yellow').click();
  await client.waitForFunction(() => ui.record?.row === data.batches[0].rows[1]?.id && !ui.busy);
  assert.equal(await input.inputValue(), '');
  assert.equal(
    await client.evaluate(async () => (await window.batches())[0].rows[0].text),
    '磁盘写入失败也要留下',
  );
  assert.deepEqual(errors, []);
});
// The extension host and its iframe run separately. End playback while the
// editor is open: closing it must not seal the batch before the edit commits.
for (const control of ['Esc', '记录窗收起', '顶栏关闭']) {
  test('EXT-05 片尾浮窗' + control + '前先保存时间和原文，网页只收到一次', async (t) => {
    const { client, dock, site, uploads, errors } = await laboratory(t, browser, bundle);
    const panel = await dock();
    const input = panel.locator('[data-key="rec-text"]');
    await panel.getByRole('button', { name: /点击修改/ }).click();
    const time = panel.locator('[data-key="rec-time"]');
    await time.fill('01:23');
    await time.press('Enter');
    await input.fill('片尾最后一句 🎵');
    await client.evaluate(() => document.querySelector('video').dispatchEvent(new Event('ended')));
    if (control === 'Esc') await input.press('Escape');
    else if (control === '记录窗收起') await panel.getByRole('button', { name: /收起/ }).click();
    else await client.getByRole('button', { name: '关闭浮窗' }).click();
    await client.waitForFunction(() => window.opened.length > 0);
    const [batch] = await client.evaluate(() => window.batches());
    assert.equal(batch.sealed, true);
    assert.equal(batch.rows[0].text, '片尾最后一句 🎵', '封存时描述丢失');
    assert.equal(batch.rows[0].seconds, 83);
    assert.equal(await client.locator('iframe').isVisible(), control !== '顶栏关闭');
    const page = await site(true);
    const field = page.locator('.scene-editor input[aria-label$="描述"]').first();
    await field.waitFor();
    assert.equal(await field.inputValue(), '片尾最后一句 🎵');
    assert.equal(uploads.length, 1);
    assert.deepEqual(uploads[0].rows, batch.rows);
    assert.deepEqual(errors, []);
  });
}
test('EXT-05 片尾浮窗关闭写入失败可在原处重试，不能提前同步', async (t) => {
  const { client, dock, errors } = await laboratory(t, browser, bundle);
  const panel = await dock();
  const input = panel.locator('[data-key="rec-text"]');
  await input.fill('还没写入本机');
  await panel.evaluate(() => {
    const edit = DangoSource.editRow;
    DangoSource.editRow = async () => {
      DangoSource.editRow = edit;
      throw Error('测试写入失败');
    };
  });
  await client.evaluate(() => document.querySelector('video').dispatchEvent(new Event('ended')));
  await client.getByRole('button', { name: '关闭浮窗' }).click();
  await panel.waitForFunction(
    () => window.parent.opened.length || document.querySelector('[role=alert]'),
  );
  assert.equal(await client.evaluate(() => window.opened.length), 0, '写入失败却已经开始同步');
  assert.ok(!(await client.evaluate(() => window.batches()))[0].sealed);
  await panel.getByRole('alert').filter({ hasText: '测试写入失败' }).waitFor();
  assert.equal(await input.inputValue(), '还没写入本机');
  await input.fill('重试前又补了一句');
  await panel.locator('.record .btn-yellow').click();
  await client.waitForFunction(() => window.opened.length > 0);
  const [batch] = await client.evaluate(() => window.batches());
  assert.equal(batch.rows[0].text, '重试前又补了一句');
  assert.equal(batch.sealed, true);
  assert.deepEqual(errors, []);
});

test('EXT-05 片尾浮窗中文输入法取消选词时不收起，非法时间不得丢稿', async (t) => {
  const { client, dock, errors } = await laboratory(t, browser, bundle);
  const panel = await dock();
  const input = panel.locator('[data-key="rec-text"]');
  await input.fill('中文还在输入');
  await input.dispatchEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true });
  assert.equal(await input.isVisible(), true);
  await panel.getByRole('button', { name: /点击修改/ }).click();
  const time = panel.locator('[data-key="rec-time"]');
  await time.fill('01:67');
  await time.press('Enter');
  await input.press('Escape');
  await panel.getByRole('alert').waitFor();
  assert.equal(await input.inputValue(), '中文还在输入');
  const [batch] = await client.evaluate(() => window.batches());
  assert.equal(batch.rows[0].seconds, 11);
  assert.equal(batch.rows[0].text, '');
  assert.deepEqual(errors, []);
});
test('EXT-05 片尾浮窗关闭时慢写，继续打字再截图不能串帧或提前同步', async (t) => {
  const { client, dock, errors } = await laboratory(t, browser, bundle);
  const panel = await dock();
  const input = panel.locator('[data-key="rec-text"]');
  await input.fill('第一稿');
  await panel.evaluate(() => {
    const edit = DangoSource.editRow;
    DangoSource.editRow = async (...args) => {
      DangoSource.editRow = edit;
      await new Promise((resolve) => (window.resumeEdit = resolve));
      return edit(...args);
    };
  });
  await client.getByRole('button', { name: '关闭浮窗' }).click();
  await panel.waitForFunction(() => !!window.resumeEdit);
  await input.fill('第一帧的最终稿');
  await client.evaluate(() => window.shoot(22, 'blue'));
  const [batch] = await client.evaluate(() => window.batches());
  const second = batch.rows[1].id;
  await panel.waitForFunction(
    (id) => new URLSearchParams(location.hash.slice(1)).get('record') === id,
    batch.id + ':' + second,
  );
  await client.evaluate(() => document.querySelector('video').dispatchEvent(new Event('ended')));
  await panel.evaluate(() => window.resumeEdit());
  await panel.waitForFunction((id) => ui.record?.row === id && !!ui.recordDraft, second);
  assert.equal(await input.inputValue(), '');
  assert.equal(await client.evaluate(() => window.opened.length), 0);
  await input.fill('新一帧');
  await input.press('Escape');
  await client.waitForFunction(() => window.opened.length > 0);
  const [saved] = await client.evaluate(() => window.batches());
  assert.deepEqual(
    saved.rows.map((r) => [r.seconds, r.text]),
    [
      [11, '第一帧的最终稿'],
      [22, '新一帧'],
    ],
  );
  assert.equal(await client.evaluate(() => window.opened.length), 1);
  assert.deepEqual(errors, []);
});

test('EXT-05 片尾浮窗上一帧的迟到关闭通知不影响新一帧', async (t) => {
  const { client, dock, errors } = await laboratory(t, browser, bundle);
  const panel = await dock();
  const input = panel.locator('[data-key="rec-text"]');
  await input.fill('第一帧');
  await panel.evaluate(() => {
    const send = DangoSource.toDock;
    DangoSource.toDock = (type, ...args) => {
      if (type !== 'record-done') return send(type, ...args);
      window.deliver = () => send(type, ...args);
      DangoSource.toDock = send;
    };
  });
  await panel.locator('.record .btn-yellow').click();
  await panel.waitForFunction(() => !!window.deliver);
  await client.evaluate(() => window.shoot(22, 'blue'));
  await input.fill('第二帧');
  // Use a subsequent message from the same frame as a delivery barrier.
  await panel.evaluate(
    () =>
      new Promise((resolve) => {
        const done = (e) => {
          if (e.data !== 'delivered') return;
          parent.removeEventListener('message', done);
          resolve();
        };
        parent.addEventListener('message', done);
        window.deliver();
        parent.postMessage('delivered', location.origin);
      }),
  );
  assert.equal(
    await client.evaluate(async () => dangoDock.isRecording((await window.batches())[0].id)),
    true,
  );
  await client.evaluate(() => document.querySelector('video').dispatchEvent(new Event('ended')));
  await input.press('Escape');
  await client.waitForFunction(() => window.opened.length > 0);
  const [batch] = await client.evaluate(() => window.batches());
  assert.deepEqual(
    batch.rows.map((r) => r.text),
    ['第一帧', '第二帧'],
  );
  assert.deepEqual(errors, []);
});
// BUG-24. The next capture used to retire the draft before its textarea left the page.
// Log each typed character with the frame on screen, then compare with what was stored.
async function logTyping(panel, stateDelay = 0) {
  await panel.evaluate((ms) => {
    window.typed = [];
    document.addEventListener(
      'input',
      (e) => {
        if (e.target.dataset.key !== 'rec-text') return;
        window.typed.push([document.querySelector('.time-chip').textContent, e.data]);
      },
      true,
    );
    const state = DangoSource.state;
    DangoSource.state = async () => {
      const result = await state();
      await new Promise((done) => setTimeout(done, ms));
      return result;
    };
  }, stateDelay);
}
async function assertTyped(client, panel, text) {
  const typed = await panel.evaluate(() => window.typed);
  assert.equal(typed.map(([, ch]) => ch).join(''), text, '有字没有进输入框');
  const [batch] = await client.evaluate(() => window.batches());
  const stored = batch.rows.map((r) => r.text);
  const shown = ['00:11', '00:22', '00:33', '00:44'].slice(0, stored.length).map((time) =>
    typed
      .filter(([at]) => at === time)
      .map(([, ch]) => ch)
      .join(''),
  );
  assert.deepEqual(stored, shown, '本机文字与打字时看到的画面对不上');
  assert.ok(stored[0] && stored.at(-1), '打字没有跨过切换');
}
test('EXT-05 连截时不停打字，每个字都留在当时看到的那一帧', { timeout: 30000 }, async (t) => {
  const { client, dock, errors } = await laboratory(t, browser, bundle);
  const panel = await dock();
  const input = panel.locator('[data-key="rec-text"]');
  await logTyping(panel, 60);
  await input.focus();
  const text = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const typing = client.keyboard.type(text, { delay: 15 });
  for (const [seconds, color] of [
    [22, 'blue'],
    [33, 'green'],
    [44, 'orange'],
  ]) {
    await delay(200);
    await client.evaluate(([s, c]) => window.shoot(s, c), [seconds, color]);
  }
  await typing;
  await panel.waitForFunction(() => document.querySelector('.time-chip')?.textContent === '00:44');
  await input.press('Escape');
  await input.waitFor({ state: 'hidden' });
  await assertTyped(client, panel, text);
  assert.deepEqual(errors, []);
});
test('EXT-05 保存还没写完就再截，切换时继续打字不丢也不串', { timeout: 30000 }, async (t) => {
  const { client, dock, errors } = await laboratory(t, browser, bundle);
  const panel = await dock();
  const input = panel.locator('[data-key="rec-text"]');
  await logTyping(panel, 60);
  await input.focus();
  await client.keyboard.type('first');
  await panel.evaluate(() => {
    const edit = DangoSource.editRow;
    DangoSource.editRow = async (...args) => {
      DangoSource.editRow = edit;
      await new Promise((resolve) => (window.resumeEdit = resolve));
      return edit(...args);
    };
  });
  await input.press('Control+Enter');
  await panel.waitForFunction(() => !!window.resumeEdit);
  const before = await panel.evaluate(() => location.hash);
  await client.evaluate(() => window.shoot(22, 'blue'));
  await panel.waitForFunction((hash) => location.hash !== hash, before);
  const typing = client.keyboard.type('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ', { delay: 12 });
  await delay(60);
  await panel.evaluate(() => window.resumeEdit());
  await typing;
  await panel.waitForFunction(
    () => !ui.busy && document.querySelector('.time-chip')?.textContent === '00:22',
  );
  await input.press('Escape');
  await input.waitFor({ state: 'hidden' });
  await assertTyped(client, panel, 'first0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ');
  assert.deepEqual(errors, []);
});
// CDP drives the browser's own composition, unlike a synthetic isComposing event.
async function compose(client, panel) {
  await panel.evaluate(() => {
    window.compositions = [];
    for (const type of ['compositionstart', 'compositionend'])
      document.addEventListener(type, (e) => window.compositions.push([type, e.data]), true);
  });
  const cdp = await client.context().newCDPSession(client);
  return {
    type: (text) =>
      cdp.send('Input.imeSetComposition', {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      }),
    commit: (text) => cdp.send('Input.insertText', { text }),
  };
}
for (const phase of ['组字时再截', '上一帧慢写时开始组字'])
  test('EXT-05 ' + phase + '，选完词才切换，拼音不留在任何一帧', { timeout: 30000 }, async (t) => {
    const { client, dock, errors } = await laboratory(t, browser, bundle);
    const panel = await dock();
    const input = panel.locator('[data-key="rec-text"]');
    const ime = await compose(client, panel);
    await input.focus();
    await client.keyboard.insertText('开头');
    const slow = phase !== '组字时再截';
    if (slow) {
      await panel.evaluate(() => {
        const edit = DangoSource.editRow;
        DangoSource.editRow = async (...args) => {
          DangoSource.editRow = edit;
          await new Promise((resolve) => (window.resumeEdit = resolve));
          return edit(...args);
        };
      });
      await client.evaluate(() => window.shoot(22, 'blue'));
      await panel.waitForFunction(() => !!window.resumeEdit);
    }
    const field = await input.elementHandle();
    await ime.type('liu');
    await ime.type("liu'xing");
    if (slow) await panel.evaluate(() => window.resumeEdit());
    else await client.evaluate(() => window.shoot(22, 'blue'));
    await delay(400);
    assert.deepEqual(
      await panel.evaluate(() => window.compositions.map(([type]) => type)),
      ['compositionstart'],
      '组字被打断',
    );
    assert.ok(await field.evaluate((el) => el.isConnected), '组字时输入框被换掉');
    assert.equal(await panel.locator('.time-chip').innerText(), '00:11');
    assert.equal(await input.inputValue(), "开头liu'xing");
    await ime.commit('流星');
    await panel.waitForFunction(
      () => document.querySelector('.time-chip')?.textContent === '00:22',
    );
    assert.equal(await input.inputValue(), '');
    await ime.type('yin');
    await ime.commit('音乐');
    await input.press('Escape');
    await input.waitFor({ state: 'hidden' });
    const [batch] = await client.evaluate(() => window.batches());
    assert.deepEqual(
      batch.rows.map((r) => r.text),
      ['开头流星', '音乐'],
    );
    assert.deepEqual(errors, []);
  });
for (const gone of ['封存', '删除'])
  test(
    'EXT-05 组字时批次被' + gone + '，不打断组字，写不进时提示并保留原文',
    { timeout: 30000 },
    async (t) => {
      const { client, dock, errors } = await laboratory(t, browser, bundle);
      const panel = await dock();
      const input = panel.locator('[data-key="rec-text"]');
      const ime = await compose(client, panel);
      await input.focus();
      await client.keyboard.insertText('开头');
      const field = await input.elementHandle();
      await ime.type("liu'xing");
      const [batch] = await client.evaluate(() => window.batches());
      // The worker only accepts a delete from the extension's own pages.
      if (gone === '删除') await panel.evaluate((id) => DangoSource.deleteBatch(id), batch.id);
      else
        await client.evaluate((id) => chrome.runtime.sendMessage({ type: 'finish', id }), batch.id);
      await panel.waitForFunction(() => !new URLSearchParams(location.hash.slice(1)).has('record'));
      await delay(300);
      assert.ok(await field.evaluate((el) => el.isConnected), '组字时输入框被换掉');
      assert.equal(await input.inputValue(), "开头liu'xing");
      await ime.commit('流星');
      await panel
        .getByRole('alert')
        .filter({ hasText: gone === '删除' ? '已不在这台电脑上' : '记录已进入同步' })
        .waitFor();
      // Memory is not enough. Wait out the toast and redraws, then look at the page itself.
      await delay(500);
      await panel.evaluate(() => refresh());
      assert.equal(await input.isVisible(), true, '原文不可见');
      assert.equal(await input.inputValue(), '开头流星');
      assert.equal(await panel.evaluate(() => ui.recordDraft?.text), '开头流星');
      assert.equal(await panel.evaluate(() => ui.busy), '');
      const left = await client.evaluate(() => window.batches());
      // Nothing may write the old caption back into a sealed or deleted batch.
      if (gone === '删除') assert.deepEqual(left, []);
      else assert.deepEqual([left[0].sealed, left[0].rows], [true, batch.rows]);
      assert.deepEqual(errors, []);
    },
  );
// Leave the panel holding text its own row can no longer take.
async function lose(lab, panel, gone, text) {
  const { client } = lab;
  const input = panel.locator('[data-key="rec-text"]');
  const [batch] = await client.evaluate(() => window.batches());
  if (text) await input.fill(text);
  if (gone === '删除') await panel.evaluate((id) => DangoSource.deleteBatch(id), batch.id);
  else await client.evaluate((id) => chrome.runtime.sendMessage({ type: 'finish', id }), batch.id);
  return batch;
}
const byTime = (list) =>
  list.flatMap((b) => b.rows.map((r) => [r.seconds, r.text])).sort((x, y) => x[0] - y[0]);
for (const gone of ['封存', '删除'])
  test(
    'EXT-05 批次被' + gone + '后原文可复制，放弃后进入连截的最后一张',
    { timeout: 30000 },
    async (t) => {
      const lab = await laboratory(t, browser, bundle);
      const { client, dock, errors } = lab;
      const panel = await dock();
      const input = panel.locator('[data-key="rec-text"]');
      const old = await lose(lab, panel, gone, '没存上的\n第二行 🎵');
      const copy = panel.getByRole('button', { name: '复制文字' });
      await copy.waitFor();
      for (const [seconds, color] of [
        [22, 'blue'],
        [33, 'green'],
      ])
        await client.evaluate(([s, c]) => window.shoot(s, c), [seconds, color]);
      await panel.getByRole('button', { name: /写新截图/ }).waitFor();
      assert.equal(await input.isVisible(), true);
      assert.equal(await input.inputValue(), '没存上的\n第二行 🎵');
      assert.equal(await panel.locator('.record-shot').count(), 0);
      // Selecting by hand must survive a redraw too.
      await input.focus();
      await input.press('Control+A');
      await panel.evaluate(() => refresh());
      assert.equal(
        await input.evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd)),
        '没存上的\n第二行 🎵',
      );
      await copy.click();
      await panel.getByRole('button', { name: '已复制' }).waitFor();
      await client.evaluate(() => {
        const box = document.createElement('textarea');
        box.id = 'paste';
        document.body.append(box);
        box.focus();
      });
      await client.keyboard.press('Control+V');
      assert.equal(await client.locator('#paste').inputValue(), '没存上的\n第二行 🎵');
      await panel.getByRole('button', { name: /写新截图/ }).click();
      await panel.waitForFunction(
        () => document.querySelector('.time-chip')?.textContent === '00:33',
      );
      assert.equal(await input.inputValue(), '');
      assert.equal(await panel.locator('dialog[open]').count(), 0, '复制过还要再确认');
      await input.fill('最新一张');
      await panel.locator('.record .btn-yellow').click();
      await input.waitFor({ state: 'hidden' });
      await client.reload();
      const saved = await client.evaluate(() => window.batches());
      assert.deepEqual(byTime(saved), [
        ...(gone === '删除' ? [] : [[11, '']]),
        [22, ''],
        [33, '最新一张'],
      ]);
      const kept = saved.find((b) => b.id === old.id);
      if (gone === '删除') assert.equal(kept, undefined, '已删除的批次被恢复');
      else assert.deepEqual([kept.sealed, kept.rows], [true, old.rows], '已封存的批次被改写');
      assert.deepEqual(errors, []);
    },
  );
test(
  'EXT-05 没复制就放弃要先确认，取消后原文还在，关浮窗也不会丢',
  { timeout: 30000 },
  async (t) => {
    const lab = await laboratory(t, browser, bundle);
    const { client, dock, errors } = lab;
    const panel = await dock();
    const input = panel.locator('[data-key="rec-text"]');
    await lose(lab, panel, '删除', '还没复制');
    await panel.getByRole('button', { name: '放弃文字' }).click();
    await panel.getByRole('button', { name: '取消' }).click();
    assert.equal(await input.inputValue(), '还没复制');
    await client.evaluate(() => window.shoot(22, 'blue'));
    await panel.getByRole('button', { name: /写新截图/ }).waitFor();
    await client.getByRole('button', { name: '关闭浮窗' }).click();
    await panel.locator('dialog[open]').waitFor();
    assert.equal(await client.locator('iframe').isVisible(), true);
    assert.equal(await input.inputValue(), '还没复制');
    await panel.locator('dialog .btn-danger').click();
    await client.locator('iframe').waitFor({ state: 'hidden' });
    assert.deepEqual(byTime(await client.evaluate(() => window.batches())), [[22, '']]);
    assert.deepEqual(errors, []);
  },
);
for (const gone of ['封存', '删除'])
  test(
    'EXT-05 没有未保存的字时批次被' + gone + '，再截直接进入新一帧',
    { timeout: 30000 },
    async (t) => {
      const lab = await laboratory(t, browser, bundle);
      const { client, dock, errors } = lab;
      const panel = await dock();
      const input = panel.locator('[data-key="rec-text"]');
      await lose(lab, panel, gone);
      await input.waitFor({ state: 'hidden' });
      await client.evaluate(() => window.shoot(22, 'blue'));
      await panel.waitForFunction(
        () => document.querySelector('.time-chip')?.textContent === '00:22',
      );
      assert.equal(await panel.getByRole('button', { name: '复制文字' }).count(), 0);
      await input.fill('照常记');
      await input.press('Escape');
      await input.waitFor({ state: 'hidden' });
      assert.deepEqual(byTime(await client.evaluate(() => window.batches())).at(-1), [
        22,
        '照常记',
      ]);
      assert.deepEqual(errors, []);
    },
  );
for (const trouble of ['读取报错', '一次读空'])
  test(
    'EXT-05 写入失败又' + trouble + '，不能当成已删除，原地重试后进入新一帧',
    { timeout: 30000 },
    async (t) => {
      const { client, dock, errors } = await laboratory(t, browser, bundle);
      const panel = await dock();
      const input = panel.locator('[data-key="rec-text"]');
      await input.fill('先别丢');
      await panel.evaluate((trouble) => {
        const { editRow, state } = DangoSource;
        DangoSource.editRow = async () => {
          DangoSource.editRow = editRow;
          // Every read fails, or only the first one after the write comes back empty.
          DangoSource.state = async () => {
            if (trouble === '读取报错') throw Error('测试读取失败');
            DangoSource.state = state;
            return { ...(await state()), batches: [] };
          };
          window.recover = () => (DangoSource.state = state);
          throw Error('测试写入失败');
        };
      }, trouble);
      await client.evaluate(() => window.shoot(22, 'blue'));
      const note = panel.getByText('还没存上', { exact: false });
      await note.waitFor();
      await delay(2800);
      assert.equal(await note.isVisible(), true, '失败提示没有留到重试成功');
      assert.equal(await input.inputValue(), '先别丢');
      assert.equal(await input.isEditable(), true);
      assert.equal(await panel.getByRole('button', { name: '复制文字' }).count(), 0);
      await input.fill('先别丢，补一句');
      await panel.evaluate(() => window.recover());
      await panel.locator('.record .btn-yellow').click();
      await panel.waitForFunction(
        () => !ui.busy && document.querySelector('.time-chip')?.textContent === '00:22',
      );
      assert.equal(await input.inputValue(), '');
      assert.equal(await note.count(), 0);
      await input.fill('第二张');
      await input.press('Escape');
      await input.waitFor({ state: 'hidden' });
      assert.deepEqual(byTime(await client.evaluate(() => window.batches())), [
        [11, '先别丢，补一句'],
        [22, '第二张'],
      ]);
      assert.deepEqual(errors, []);
    },
  );
test('EXT-05 新截图暂时读不到，可以重新读取，不说成已删除', { timeout: 30000 }, async (t) => {
  const { client, dock, errors } = await laboratory(t, browser, bundle);
  const panel = await dock();
  const input = panel.locator('[data-key="rec-text"]');
  await input.press('Escape');
  await input.waitFor({ state: 'hidden' });
  await panel.evaluate(() => {
    const { state } = DangoSource;
    DangoSource.state = async () => {
      throw Error('测试读取失败');
    };
    window.recover = () => (DangoSource.state = state);
  });
  await client.evaluate(() => window.shoot(22, 'blue'));
  const again = panel.getByRole('button', { name: '重新读取' });
  await again.click();
  await again.waitFor();
  assert.equal(await panel.getByText('已不在这台电脑上').count(), 0);
  await panel.evaluate(() => window.recover());
  await again.click();
  await input.fill('读到了');
  await input.press('Escape');
  await input.waitFor({ state: 'hidden' });
  assert.deepEqual(byTime(await client.evaluate(() => window.batches())), [
    [11, ''],
    [22, '读到了'],
  ]);
  assert.deepEqual(errors, []);
});
test('EXT-05 截图前发出的旧状态晚到，不能撤掉新一帧的输入框', { timeout: 30000 }, async (t) => {
  const { client, dock, errors } = await laboratory(t, browser, bundle);
  const panel = await dock();
  const input = panel.locator('[data-key="rec-text"]');
  await panel.evaluate(() => {
    const state = DangoSource.state;
    DangoSource.state = async () => {
      DangoSource.state = state;
      const old = await state();
      await new Promise((resolve) => (window.deliverOld = resolve));
      return old;
    };
    void refresh();
  });
  await panel.waitForFunction(() => !!window.deliverOld);
  await client.evaluate(() => window.shoot(22, 'blue'));
  await panel.waitForFunction(() => document.querySelector('.time-chip')?.textContent === '00:22');
  await input.focus();
  await client.keyboard.type('new');
  await panel.evaluate(async () => {
    window.deliverOld();
    await new Promise((done) => setTimeout(done, 50));
  });
  await client.keyboard.type('frame');
  assert.equal(await input.inputValue(), 'newframe');
  await input.press('Escape');
  await input.waitFor({ state: 'hidden' });
  const [batch] = await client.evaluate(() => window.batches());
  assert.deepEqual(
    batch.rows.map((r) => r.text),
    ['', 'newframe'],
  );
  assert.deepEqual(errors, []);
});
async function miniEditor(lab) {
  const { client, desktop } = lab;
  await desktop();
  await client.getByRole('button', { name: '收成迷你条' }).click();
  await client.evaluate(() => window.shoot(11, 'red'));
  const input = client.locator('[data-key="strip"]');
  await input.waitFor();
  return input;
}
for (const action of ['Enter', '失焦']) {
  test('WIN-03 迷你条' + action + '写入失败必须提示、保留原文，重试后片尾只上传一次', async (t) => {
    const lab = await laboratory(t, browser, bundle);
    const { client, uploads, errors } = lab;
    const input = await miniEditor(lab);
    await input.fill('第一稿');
    await client.evaluate(() => {
      window.emit({ type: 'ended', previous: 'fixture' });
      const edit = DangoSource.editRow;
      DangoSource.editRow = async () => {
        window.rejected = true;
        DangoSource.editRow = edit;
        throw Error('本机存储失败');
      };
    });
    if (action === 'Enter') await input.press('Enter');
    else await input.blur();
    await client.waitForFunction(() => window.rejected);
    assert.equal(await client.getByRole('alert').count(), 1, '迷你条静默吞掉了保存失败');
    assert.equal(await input.inputValue(), '第一稿');
    assert.equal((await client.evaluate(() => window.batches()))[0].rows[0].text, '');
    assert.deepEqual(uploads, []);
    await input.fill('重试时补写的名场面');
    await input.press('Enter');
    await client.waitForFunction(() => window.opened.length === 1);
    assert.equal(uploads.length, 1);
    assert.equal(uploads[0].rows[0].text, '重试时补写的名场面');
    assert.deepEqual(errors, []);
  });
}
test('WIN-03 迷你条慢写中连截，上一帧只写一次且保留新一帧', async (t) => {
  const lab = await laboratory(t, browser, bundle);
  const { client, errors } = lab;
  const input = await miniEditor(lab);
  await input.fill('第一帧');
  await client.evaluate(() => {
    const edit = DangoSource.editRow;
    window.editCalls = 0;
    const slow = new Promise((resolve) => (window.releaseEdit = resolve));
    DangoSource.editRow = async (...args) => {
      window.editCalls++;
      await slow;
      return edit(...args);
    };
  });
  await input.press('Enter');
  await client.waitForFunction(() => window.editCalls > 0);
  await client.evaluate(() => window.shoot(22, 'blue'));
  await client.waitForFunction(() => data.batches[0]?.rows.length === 2);
  await client.evaluate(() => window.releaseEdit());
  await client.waitForFunction(() => ui.strip?.row === data.batches[0].rows[1].id);
  assert.equal(await client.evaluate(() => window.editCalls), 1, '慢写和连截重复提交了第一帧');
  await input.fill('第二帧');
  await input.press('Escape');
  await input.waitFor({ state: 'hidden' });
  assert.deepEqual(
    (await client.evaluate(() => window.batches()))[0].rows.map((r) => r.text),
    ['第一帧', '第二帧'],
  );
  assert.deepEqual(errors, []);
});

async function inlineEditor(lab, fullscreen = false) {
  const { client, extension } = lab;
  await extension();
  await client.evaluate(async (fullscreen) => {
    // A player with no dock falls back to the standalone closed shadow editor.
    delete window.dangoDock;
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (options) {
      return attach.call(this, { ...options, mode: 'open' });
    };
    const video = document.querySelector('video');
    if (fullscreen)
      Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: video });
    await window.shoot(11, 'red');
    if (fullscreen) {
      video.dispatchEvent(new Event('ended'));
      delete document.fullscreenElement;
      document.dispatchEvent(new Event('fullscreenchange'));
    }
  }, fullscreen);
  const input = client.getByPlaceholder('记下此刻的想法');
  await input.waitFor();
  return input;
}
test('EXT-05 备用编辑框原生全屏片尾延后编辑，慢写时继续输入不能漏同步', async (t) => {
  const lab = await laboratory(t, browser, bundle);
  const { client, errors } = lab;
  const input = await inlineEditor(lab, true);
  await input.fill('退出全屏后补写');
  await client.evaluate(() => {
    const send = chrome.runtime.sendMessage;
    chrome.runtime.sendMessage = async (msg) => {
      if (msg.type !== 'edit') return send(msg);
      chrome.runtime.sendMessage = send;
      await new Promise((resolve) => (window.resumeEdit = resolve));
      return send(msg);
    };
  });
  await input.press('Escape');
  await client.waitForFunction(() => !!window.resumeEdit);
  await input.fill('最后补上的一句');
  assert.equal(await client.evaluate(() => window.opened.length), 0);
  await client.evaluate(() => window.resumeEdit());
  await input.waitFor({ state: 'hidden' });
  await client.waitForFunction(() => window.opened.length === 1);
  assert.equal((await client.evaluate(() => window.batches()))[0].rows[0].text, '最后补上的一句');
  assert.deepEqual(errors, []);
});

for (const action of ['Escape', '关闭']) {
  test('EXT-05 备用编辑框片尾' + action + '先存时间与描述，再打开网页', async (t) => {
    const lab = await laboratory(t, browser, bundle);
    const { client, site, uploads, errors } = lab;
    const input = await inlineEditor(lab);
    await client.getByRole('spinbutton').fill('83');
    await input.fill('备用框的名场面');
    await client.evaluate(() => document.querySelector('video').dispatchEvent(new Event('ended')));
    if (action === 'Escape') await input.press('Escape');
    else await client.getByRole('button', { name: '关闭', exact: true }).click();
    await client.waitForFunction(() => window.opened.length === 1);
    const [batch] = await client.evaluate(() => window.batches());
    assert.equal(batch.rows[0].text, '备用框的名场面');
    assert.equal(batch.rows[0].seconds, 83);
    const page = await site(true);
    const field = page.locator('.scene-editor input[aria-label$="描述"]').first();
    await field.waitFor();
    assert.equal(await field.inputValue(), '备用框的名场面');
    assert.equal(uploads.length, 1);
    assert.deepEqual(errors, []);
  });
}
test('EXT-05 备用编辑框取消中文候选、非法时间都不能丢字', async (t) => {
  const lab = await laboratory(t, browser, bundle);
  const { client, errors } = lab;
  const input = await inlineEditor(lab);
  await input.fill('中文候选');
  await input.dispatchEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true });
  assert.ok(await input.isVisible(), '输入法取消选词却关闭了备用框');
  await client.getByRole('spinbutton').fill('360000');
  await input.press('Escape');
  assert.equal(await input.inputValue(), '中文候选');
  assert.equal((await client.evaluate(() => window.batches()))[0].rows[0].seconds, 11);
  assert.deepEqual(errors, []);
});
test('EXT-05 备用编辑框连截时写失败保留两帧，补写重试再片尾同步', async (t) => {
  const lab = await laboratory(t, browser, bundle);
  const { client, errors } = lab;
  const input = await inlineEditor(lab);
  await input.fill('第一帧未完成');
  await client.evaluate(() => {
    const send = chrome.runtime.sendMessage;
    chrome.runtime.sendMessage = async (msg) => {
      if (msg.type !== 'edit') return send(msg);
      chrome.runtime.sendMessage = send;
      return { error: '本机存储失败' };
    };
    return window.shoot(22, 'blue');
  });
  assert.equal(await input.inputValue(), '第一帧未完成');
  assert.equal((await client.evaluate(() => window.batches()))[0].rows.length, 2);
  await client.evaluate(() => document.querySelector('video').dispatchEvent(new Event('ended')));
  await input.fill('第一帧重试');
  await client.getByRole('button', { name: '保存修改' }).click();
  await client.waitForFunction(() =>
    [...document.querySelectorAll('div')].some(
      (el) => el.shadowRoot?.querySelector('input[type=number]')?.value === '22',
    ),
  );
  assert.equal(await client.evaluate(() => window.opened.length), 0);
  await input.fill('第二帧');
  await input.press('Escape');
  await client.waitForFunction(() => window.opened.length === 1);
  assert.deepEqual(
    (await client.evaluate(() => window.batches()))[0].rows.map((r) => r.text),
    ['第一帧重试', '第二帧'],
  );
  assert.deepEqual(errors, []);
});

test('NOTE-01 纯图草稿直接关窗再打开，保留原截图、待同步回执，不误报已看', async (t) => {
  const { client, extension, site, db, uploads, errors } = await laboratory(t, browser, bundle);
  await extension();
  const input = await shot(client, 0, true);
  await input.press('Escape');
  await client.getByRole('button', { name: /看完了，同步|同步到手记/ }).click();
  const page = await site(true);
  const field = page.locator('.scene-editor input[aria-label$="描述"]').first();
  await field.waitFor();
  await waitStored(client, async () => !!(await window.batches())[0]?.receipt, '纯图手记没有回执');
  const [batch] = await client.evaluate(() => window.batches());
  const id = batch.receipt.noteId;
  const deletes = [];
  page.on('request', (r) => {
    if (r.method() === 'DELETE') deletes.push(r.url());
  });
  await page.getByRole('button', { name: '关闭记录页' }).click();
  await field.waitFor({ state: 'hidden' });
  const reopened = await site(false, { id, subjectId: batch.binding.subjectId });
  const second = reopened.locator('.scene-editor input[aria-label$="描述"]').first();
  await second.waitFor();
  assert.equal(await second.inputValue(), '');
  assert.deepEqual(deletes, []);
  assert.equal(db.prepare('SELECT deleted_at FROM notes WHERE id=?').get(id).deleted_at, null);
  assert.equal(db.prepare('SELECT count(*) n FROM episode_progress').get().n, 0);
  assert.equal(companionImages(db, LOCAL_USER_ID, id)[0].image, batch.rows[0].image);
  assert.deepEqual(await client.evaluate(() => window.batches()), [batch]);
  assert.equal(uploads.length, 1);
  assert.deepEqual(errors, []);
});
async function shot(client, index, plugin) {
  await client.evaluate(
    ([i, color]) => window.shoot(i * 11, color),
    [index + 1, ['red', 'green', 'blue'][index]],
  );
  await waitStored(
    client,
    async (n) => (await window.batches())[0]?.rows.length === n,
    '截图未落盘',
    index + 1,
  );
  await client
    .waitForFunction(
      ([plugin, n]) => {
        const last = data?.batches[0]?.rows[n];
        return last && (plugin ? ui.record?.row : ui.sel) === last.id;
      },
      [plugin, index],
    )
    .catch(async (e) => {
      console.error(
        'capture',
        index,
        await client.evaluate(() => [location.hash, document.body.innerText.slice(-240)]),
      );
      throw e;
    });
  return client.locator(plugin ? '[data-key="rec-text"]' : '[data-key="text"]');
}
for (const plugin of [false, true]) {
  test(
    (plugin ? 'EXT-05 插件浮窗' : 'WIN-03 桌面编辑器') +
      ' → CAP-03/04/05 三次截图、同步、网页保存、清理和恢复',
    { timeout: 60000 },
    (t) => journey(t, plugin),
  );
}

// Break the same pipeline deliberately. A timeout or an unrelated error cannot pass these tests.
for (const [fault, reason] of [
  ['旧值覆盖', /主动保存或直接切图后原句丢失/],
  ['误写正文', /名场面描述写入了标题或正文/],
  ['清理未生效', /保存后本机副本仍未清理/],
]) {
  test('负对照 · ' + fault + ' 必须被跨端断言拦住', async (t) => {
    await assert.rejects(journey(t, fault === '清理未生效', fault), {
      code: 'ERR_ASSERTION',
      message: reason,
    });
  });
}
test('CAP-03 插件预选账号不符，网页明确提示并保留原批，重试不上传', async (t) => {
  const { choice, client, extension, site, uploads, errors, db } = await laboratory(
    t,
    browser,
    bundle,
  );
  choice.account = 'other';
  await extension();
  const field = await shot(client, 0, true);
  await field.fill('属于原账号');
  await client.locator('.record .btn-yellow').click();
  await client.getByRole('button', { name: /看完了，同步|同步到手记/ }).click();
  const page = await site(true);
  const message = page.getByRole('status').filter({ hasText: /切回.*账号/ });
  await message.waitFor();
  await page.evaluate(() =>
    window.addEventListener('message', (e) => {
      if (e.data?.channel === 'dango-response' && e.data.type === 'read')
        window.retryDenied = !!e.data.error;
    }),
  );
  await message.getByRole('button', { name: '重试' }).click();
  await page.waitForFunction(() => window.retryDenied);
  await message.waitFor();
  const [batch] = await client.evaluate(() => window.batches());
  assert.equal(batch.binding.account, 'other');
  assert.equal(batch.rows[0].text, '属于原账号');
  assert.ok(!batch.receipt);
  assert.deepEqual(uploads, []);
  assert.equal(db.prepare('SELECT count(*) n FROM notes').get().n, 0);
  assert.deepEqual(errors, []);
});
test('CAP-03 旧版回执是唯一账号凭据，手记失效后换号仍不能导入，切回原账号可重试', async (t) => {
  const { client, extension, site, uploads, db, choice, errors, signIn } = await laboratory(
    t,
    browser,
    bundle,
    { invite: true },
  );
  const owner = await signIn('reader_a');
  await extension();
  const input = await shot(client, 0, true);
  await input.fill('原账号的截图');
  await client.locator('.record .btn-yellow').click();
  await client.getByRole('button', { name: /看完了，同步|同步到手记/ }).click();
  await client.waitForFunction(() => window.opened.length);
  // Before account binding, the extension only recorded the user in the receipt.
  await client.evaluate(
    async ({ owner, subjectId }) => {
      const [batch] = await window.batches();
      delete batch.binding.account;
      batch.receipt = { noteId: 'note_aaa', subjectId, account: owner };
      await chrome.storage.local.set({ ['batch:' + batch.id]: batch });
    },
    { owner, subjectId: choice.subjectId },
  );
  const missing = await site(true, { id: 'note_aaa', subjectId: choice.subjectId });
  await waitStored(client, async () => !(await window.batches())[0].receipt, '未清除失效回执');
  await missing.close();
  const other = await signIn('reader_b');
  assert.notEqual(other, owner);
  const wrong = await site(true);
  await wrong
    .getByText(/切回.*账号/)
    .or(wrong.locator('.scene-editor').first())
    .first()
    .waitFor();
  assert.equal(uploads.length, 0, '失效回执丢了原账号，记录被重传给另一人');
  assert.equal(db.prepare('SELECT count(*) n FROM notes').get().n, 0);
  await wrong
    .getByRole('status')
    .filter({ hasText: /切回.*账号/ })
    .waitFor();
  await wrong.close();
  assert.equal(await signIn('reader_a'), owner);
  const original = await site(true);
  await original.locator('.scene-editor input').first().waitFor();
  await waitStored(
    client,
    async () => !!(await window.batches())[0].receipt,
    '切回原账号后回执未落盘',
  );
  const [batch] = await client.evaluate(() => window.batches());
  assert.equal(batch.receipt.account, owner);
  assert.equal(uploads.length, 1);
  assert.equal(getNote(db, owner, batch.receipt.noteId).draft.scenes[0].text, '原账号的截图');
  assert.throws(() => getNote(db, other, batch.receipt.noteId), { status: 404 });
  assert.deepEqual(errors, []);
});
test('CAP-03 旧版未选集入口未登录不读批次，登录后只允许原账号整理', async (t) => {
  const { client, extension, site, uploads, errors, signIn, origin } = await laboratory(
    t,
    browser,
    bundle,
    { invite: true },
  );
  await extension();
  await shot(client, 0, true);
  await client.evaluate(async (origin) => {
    const [batch] = await window.batches();
    delete batch.binding;
    batch.meta = { title: '未选集片名', raw: '未选集片名', key: '' };
    await chrome.storage.local.set({ ['batch:' + batch.id]: batch });
    window.opened.push(origin + '/#/companion?' + batch.id);
  }, origin);
  const guest = await site(true);
  await guest.locator('.companion-page a[href="#/login"]').waitFor();
  assert.doesNotMatch(await guest.locator('.companion-page').innerText(), /未选集片名/);
  await guest.close();
  await signIn('reader_a');
  const first = await site(true);
  await first
    .getByText(/未选集片名/)
    .first()
    .waitFor();
  await first.close();
  await signIn('reader_b');
  const second = await site(true);
  await second
    .locator('.companion-page')
    .getByText(/切回.*账号|未选集片名/)
    .first()
    .waitFor();
  assert.doesNotMatch(await second.locator('.companion-page').innerText(), /未选集片名/);
  assert.equal(uploads.length, 0);
  assert.deepEqual(errors, []);
});

test('CAP-04 回执冲突或缺失账号不能替另一人清理本机记录', async (t) => {
  const { client, extension, errors } = await laboratory(t, browser, bundle);
  await extension();
  await shot(client, 0, true);
  const results = await client.evaluate(async () => {
    const [batch] = await window.batches();
    const key = 'batch:' + batch.id;
    const sender = {
      tab: { id: 2 },
      frameId: 0,
      url: location.origin + '/#/subject/' + batch.binding.subjectId + '?watchBatch=' + batch.id,
    };
    const ack = { type: 'ack', id: batch.id, noteId: 'note_abc', saved: true };
    const outcomes = [];
    for (const msg of [
      ack,
      { ...ack, account: 'other' },
      { type: 'noteSaved', account: 'other', noteId: ack.noteId },
      { type: 'noteMissing', account: 'other', noteId: ack.noteId },
      { type: 'read', id: batch.id, account: 'other' },
    ]) {
      const original = structuredClone(batch);
      original.sealed = true;
      if (msg.account) {
        original.binding.account = 'owner';
        original.receipt = { account: 'other', noteId: ack.noteId };
      }
      await chrome.storage.local.set({ [key]: original });
      const reply = await window.dispatchToWorker(msg, sender);
      const [remaining] = await window.batches();
      outcomes.push({
        unchanged: JSON.stringify(remaining) === JSON.stringify(original),
        returned: !!reply.batch,
      });
    }
    return outcomes;
  });
  for (const result of results) assert.deepEqual(result, { unchanged: true, returned: false });
  assert.deepEqual(errors, []);
});

test('CAP-03 片尾自动同步展示去向，丢回执后换号零上传，原账号重试只有一篇', async (t) => {
  const { client, extension, site, uploads, db, errors, signIn } = await laboratory(
    t,
    browser,
    bundle,
    { invite: true },
  );
  const owner = await signIn('reader_a');
  await extension();
  const input = await shot(client, 0, true);
  await input.fill('片尾未收回执');
  await client.locator('.record .btn-yellow').click();
  await waitStored(
    client,
    async () => (await window.batches())[0]?.rows[0].text === '片尾未收回执',
    '片尾前未落盘',
  );
  await client.evaluate(async () =>
    chrome.runtime.sendMessage({ type: 'finish', id: (await window.batches())[0].id }),
  );
  await client.context().route(
    '**/api/me/companion',
    async (route) => {
      const res = await route.fetch({ maxRedirects: 0 });
      await route.fulfill({
        status: 503,
        json: { error: res.status() === 201 ? '测试丢回执' : '测试未能建立草稿' },
      });
    },
    { times: 1 },
  );
  const first = await site(true);
  await first
    .getByText(/测试丢回执/)
    .first()
    .waitFor();
  const note = db.prepare('SELECT id,user_id FROM notes').get();
  assert.equal(note.user_id, owner);
  assert.equal(uploads.length, 1);
  assert.match(await first.locator('.companion-upload').innerText(), /reader_a/);
  assert.equal((await client.evaluate(() => window.batches()))[0].receipt, undefined);
  await first.close();
  await signIn('reader_b');
  const wrong = await site(true);
  await wrong
    .getByRole('status')
    .filter({ hasText: /切回.*账号/ })
    .waitFor();
  assert.equal(uploads.length, 1);
  assert.equal(await wrong.locator('.companion-upload img').count(), 0);
  const popup = client.context().waitForEvent('page');
  await wrong.getByRole('link', { name: '切换账号' }).click();
  const settings = await popup;
  await settings.getByRole('button', { name: '跳过引导', exact: true }).click();
  await settings.getByRole('button', { name: '退出登录', exact: true }).click();
  await settings.getByRole('link', { name: '去登录' }).first().waitFor();
  await wrong.evaluate(() => window.dispatchEvent(new Event('focus')));
  await wrong.getByRole('link', { name: '登录原账号' }).waitFor();
  assert.equal(uploads.length, 1);
  await signIn('reader_a');
  await settings.close();
  await wrong.evaluate(() => window.dispatchEvent(new Event('focus')));
  await wrong.locator('.scene-editor input').first().waitFor();
  await waitStored(
    client,
    async (id) => (await window.batches())[0]?.receipt?.noteId === id,
    '原账号未取得同一篇手记的回执',
    note.id,
  );
  assert.equal(uploads.length, 2);
  assert.deepEqual(uploads[1], uploads[0]);
  assert.equal(db.prepare('SELECT count(*) n FROM notes').get().n, 1);
  assert.equal(getNote(db, owner, note.id).draft.scenes[0].text, '片尾未收回执');
  assert.deepEqual(errors, []);
});
// Recreate a sealed pre-validation batch in the real client store, then restart.
async function legacyTimes(lab, plugin) {
  const { client, choice } = lab;
  if (plugin) await lab.extension();
  else await lab.desktop();
  await client.evaluate(
    async ({ plugin, choice, texts }) => {
      const batch = {
        id: crypto.randomUUID(),
        site: location.origin,
        binding: { ...choice, account: 'local' },
        owner: 'local',
        sealed: true,
        tab: 1,
        rows: [360000, 22, 999999].map((seconds, i) => {
          const canvas = document.createElement('canvas');
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = ['red', 'blue', 'green'][i];
          ctx.fillRect(0, 0, 100, 100);
          return {
            id: crypto.randomUUID(),
            seconds,
            text: texts[i],
            image: canvas.toDataURL('image/jpeg'),
          };
        }),
      };
      const storage = plugin ? chrome.storage.local : local;
      await storage.set({ ['batch:' + batch.id]: batch });
    },
    { plugin, choice, texts },
  );
  await client.reload();
  await client.waitForFunction(
    (plugin) => (plugin || connected) && data?.batches.length === 1,
    plugin,
  );
  const [original] = await client.evaluate(() => window.batches());
  assert.throws(
    () =>
      importCompanion(lab.db, LOCAL_USER_ID, {
        id: original.id,
        rows: original.rows,
        subjectId: choice.subjectId,
        episodeId: choice.episodeId,
      }),
    /无效的时间点/,
  );
  return original;
}

for (const plugin of [false, true]) {
  const title = 'CAP-02 旧批次时间' + (plugin ? '插件' : '桌面');
  test(title + ' · 仅改越界行，取消、非法输入、写入失败均无损，重启后可同步', async (t) => {
    const lab = await laboratory(t, browser, bundle);
    const { client, site, uploads, db, errors } = lab;
    const original = await legacyTimes(lab, plugin);
    const stored = () => client.evaluate(async () => (await window.batches())[0]);
    const queue = client.getByRole('button', { name: /待同步/ }).first();
    await queue.click();
    const repair = client.getByRole('button', { name: '修正时间', exact: true });
    assert.equal(await repair.count(), 1, '旧记录在待同步中没有纠正入口');
    await repair.click();
    const dialog = client.getByRole('dialog', { name: '修正时间' });
    const inputs = dialog.getByRole('textbox');
    assert.equal(await inputs.count(), 2);
    await inputs.first().fill('00:11');
    await dialog.getByRole('button', { name: '取消' }).click();
    assert.deepEqual(await stored(), original);
    await repair.click();
    await inputs.first().fill('00:11');
    await inputs.last().fill('360000');
    const save = dialog.getByRole('button', { name: '保存时间' });
    await save.click();
    await dialog.getByRole('alert').filter({ hasText: /时间/ }).waitFor();
    assert.deepEqual(await stored(), original);
    await inputs.last().fill('99:59:59');
    await client.evaluate((plugin) => {
      const storage = plugin ? chrome.storage.local : local;
      const set = storage.set;
      storage.set = async () => {
        storage.set = set;
        throw Error('本机写入失败');
      };
    }, plugin);
    await save.click();
    await dialog
      .getByRole('alert')
      .filter({ hasText: /本机写入失败/ })
      .waitFor();
    assert.deepEqual(await stored(), original);
    assert.equal(await inputs.first().inputValue(), '00:11');
    await save.click();
    await dialog.waitFor({ state: 'hidden' });
    const expected = structuredClone(original);
    expected.rows[0].seconds = 11;
    expected.rows[2].seconds = 359999;
    assert.deepEqual(await stored(), expected);
    assert.deepEqual(uploads, []);
    assert.equal(await client.evaluate(() => window.opened.length), 0);
    await client.reload();
    await client.waitForFunction(
      (plugin) => (plugin || connected) && data?.batches.length === 1,
      plugin,
    );
    assert.deepEqual(await stored(), expected);
    await queue.click();
    assert.equal(await repair.count(), 0);
    if (plugin) assert.equal(await client.getByText('未收到回执', { exact: true }).count(), 1);
    await client
      .getByRole('button', { name: plugin ? '重试同步' : '重试上传', exact: true })
      .click();
    const page = await site(plugin);
    const fields = page.locator('.scene-editor input[aria-label$="描述"]');
    await fields.first().waitFor();
    await waitStored(client, async () => !!(await window.batches())[0]?.receipt, '修正后没有回执');
    assert.equal(uploads.length, 1);
    assert.equal(uploads[0].id, original.id);
    assert.deepEqual(uploads[0].rows, expected.rows);
    const noteId = (await stored()).receipt.noteId;
    const scenes = getNote(db, LOCAL_USER_ID, noteId).draft.scenes;
    assert.deepEqual(
      scenes.map((s) => s.time),
      ['00:11', '00:22', '99:59:59'],
    );
    assert.deepEqual(await fields.evaluateAll((nodes) => nodes.map((el) => el.value)), texts);
    assert.deepEqual(
      companionImages(db, LOCAL_USER_ID, noteId).map((i) => i.image),
      original.rows.map((r) => r.image),
    );
    assert.deepEqual(errors, []);
  });

  test(title + ' · 旧入口重试不上传，两次修正只有第一次能写入', async (t) => {
    const lab = await laboratory(t, browser, bundle);
    const { client, uploads, errors } = lab;
    const original = await legacyTimes(lab, plugin);
    const replies = await client.evaluate(
      async ({ plugin, batch }) => {
        const { id, rows } = batch;
        if (plugin) {
          const open = await chrome.runtime.sendMessage({ type: 'open', id });
          const read = await window.dispatchToWorker(
            { type: 'read', id, account: 'local' },
            {
              tab: { id: 2 },
              frameId: 0,
              url: location.origin + '/#/subject/' + batch.binding.subjectId + '?watchBatch=' + id,
            },
          );
          if (!open.error?.includes('修正时间') || !read.error?.includes('修正时间') || read.batch)
            throw Error('旧网页仍能拿到无效记录');
        } else await syncBatch(id);
        const submit = (seconds) => {
          const changes = [rows[0], rows[2]].map((row) => ({
            mark: row.id,
            previous: row.seconds,
            seconds,
          }));
          const msg = { type: 'repairTimes', id, changes };
          return plugin ? chrome.runtime.sendMessage(msg) : dispatch(msg);
        };
        return Promise.all([submit(0), submit(5)]);
      },
      { plugin, batch: original },
    );
    assert.ok(replies[0].ok && replies[1].error);
    original.rows[0].seconds = original.rows[2].seconds = 0;
    assert.deepEqual(await client.evaluate(() => window.batches()), [original]);
    assert.deepEqual(uploads, []);
    assert.equal(await client.evaluate(() => window.opened.length), 0);
    assert.deepEqual(errors, []);
  });

  test(title + ' · 拒绝过期修正、正常行改写、不完整修正和已有回执', async (t) => {
    const lab = await laboratory(t, browser, bundle);
    const { client, uploads, errors } = lab;
    const original = await legacyTimes(lab, plugin);
    const changes = original.rows.map((row, i) => ({
      mark: row.id,
      previous: row.seconds,
      seconds: i + 1,
    }));
    const [a, valid, b] = changes;
    const attempt = (changes) =>
      client.evaluate(
        async ({ plugin, changes, id }) => {
          const msg = { type: 'repairTimes', id, changes };
          return plugin ? chrome.runtime.sendMessage(msg) : dispatch(msg);
        },
        { plugin, changes, id: original.id },
      );
    for (const edits of [
      [a],
      [a, a],
      [a, valid, b],
      [a, { ...b, seconds: 360000 }],
      [a, { ...b, previous: 0 }],
    ]) {
      assert.ok((await attempt(edits)).error, '不可接受无效或过期修正');
      assert.deepEqual(await client.evaluate(() => window.batches()), [original]);
    }
    original.receipt = { account: 'local', noteId: 'note_abc' };
    await client.evaluate(
      ({ plugin, original }) =>
        (plugin ? chrome.storage.local : local).set({ ['batch:' + original.id]: original }),
      { plugin, original },
    );
    assert.ok((await attempt([a, b])).error);
    assert.deepEqual(await client.evaluate(() => window.batches()), [original]);
    assert.deepEqual(uploads, []);
    assert.deepEqual(errors, []);
  });
}

for (const large of [false, true])
  test(
    large
      ? 'RISK-17 120 张截图网页分批恢复、重复导入与冲突保留'
      : 'RISK-17 普通账号下载并在网页恢复超过 17 MiB 的陪看图片，中断可重试',
    { timeout: 120000 },
    async (t) => {
      const src = await laboratory(t, browser, bundle, { invite: true });
      const owner = await src.signIn('source_a');
      const frames = await src.client.evaluate((large) => {
        const canvas = document.createElement('canvas');
        const size = large ? 405 : 600;
        canvas.width = canvas.height = size;
        const ctx = canvas.getContext('2d');
        const pixels = ctx.createImageData(size, size);
        let seed = 42;
        return Array.from({ length: large ? 120 : 50 }, (_, frame) => {
          for (let i = 0; i < pixels.data.length; i++)
            pixels.data[i] =
              i % 4 === 3 ? 255 : (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 24;
          ctx.putImageData(pixels, 0, 0);
          ctx.fillStyle = 'white';
          ctx.fillRect(0, 0, 115, 48);
          ctx.font = 'bold 32px monospace';
          ctx.fillStyle = 'black';
          ctx.fillText('#' + (frame + 1), 8, 36);
          return canvas.toDataURL('image/jpeg', 0.93);
        });
      }, large);
      assert.equal(new Set(frames).size, frames.length);
      const batches = frames.slice(0, large ? 5 : 2).map((_, k) => ({
        id: crypto.randomUUID(),
        subjectId: src.choice.subjectId,
        episodeId: src.choice.episodeId,
        rows: Array.from({ length: large ? 24 : 25 }, (_, i) => ({
          seconds: k * 100 + i,
          text: '截图 ' + k + '-' + i + ' 🐱',
          image: frames[k * (large ? 24 : 25) + i],
        })),
      }));
      const ids = batches.map((b) => importCompanion(src.db, owner, b).id);
      await src.client.goto(src.origin + '/#/settings/data');
      await src.client.getByRole('button', { name: '跳过引导', exact: true }).click();
      const download = src.client.waitForEvent('download', { timeout: 20000 });
      await src.client.getByRole('button', { name: '下载个人备份' }).click();
      const file = await (await download).path();
      assert.ok(statSync(file).size > 17 * 1024 * 1024);

      const dst = await laboratory(t, browser, bundle, { invite: true });
      const { client, db, origin } = dst;
      const account = await dst.signIn('reader_a');
      // Both catalogs contain BGM 101 but have distinct local subject keys.
      assert.notEqual(src.choice.subjectId, dst.choice.subjectId);
      const expected = batches.map((b) => ({ ...b, subjectId: dst.choice.subjectId }));
      await client.goto(origin + '/#/settings/data');
      await client.getByRole('button', { name: '跳过引导', exact: true }).click();
      const choose = client.getByLabel('选择备份文件');
      await choose.setInputFiles(file);
      const preflight = client.getByRole('button', { name: '预检恢复' });
      await client.waitForFunction(() => /预检恢复|网页恢复最多/.test(document.body.innerText));
      assert.equal(await preflight.count(), 1, '大备份被网页文件选择器拒绝');
      let parts = 0;
      await client.route('**/api/me/backup/parts', async (route) => {
        if (++parts === 2) return route.abort();
        await route.fallback();
      });
      const count = () => db.prepare('SELECT count(*) n FROM notes WHERE user_id=?').get(account).n;
      await preflight.click();
      await client
        .getByText(/无法连接|上传中断/)
        .first()
        .waitFor();
      assert.equal(count(), 0);
      assert.ok(parts >= 2);
      await client.unroute('**/api/me/backup/parts');
      await preflight.click();
      const confirm = client.getByRole('button', { name: '确认恢复', exact: true });
      await confirm.waitFor({ timeout: 20000 });
      assert.equal(count(), 0);
      const cancelled = client.waitForResponse(
        (r) => r.url().endsWith('/backup/parts') && r.request().postDataJSON().cancel,
      );
      await client
        .locator('.restore-plan')
        .getByRole('button', { name: '取消', exact: true })
        .click();
      assert.ok((await cancelled).ok());
      assert.equal(count(), 0);
      await choose.setInputFiles(file);
      await preflight.click();
      await confirm.waitFor({ timeout: 20000 });
      await confirm.click();
      await client
        .getByText(/恢复完成/)
        .first()
        .waitFor({ timeout: 20000 });
      assert.equal(count(), batches.length);
      for (const [k, id] of ids.entries()) {
        const note = getNote(db, account, id);
        assert.equal(note.draft.visibility, 'private');
        assert.deepEqual(
          note.draft.scenes.map((s) => s.text),
          batches[k].rows.map((r) => r.text),
        );
        const images = companionImages(db, account, id);
        assert.equal(images.length, batches[k].rows.length);
        checkFrames(expected[k], note, images);
        {
          const decoded = await client.evaluate(
            async ({ sources, size }) => {
              for (const src of sources) {
                const image = new Image();
                image.src = src;
                await image.decode();
                if (image.naturalWidth !== size || image.naturalHeight !== size) return false;
              }
              return true;
            },
            { sources: images.map((row) => row.image), size: large ? 405 : 600 },
          );
          assert.equal(decoded, true, '恢复后的 JPEG 尺寸与原帧不一致');
        }
        assert.deepEqual(
          note.draft.scenes.map((s) => s.time),
          batches[k].rows.map((r) => new Date(r.seconds * 1000).toISOString().slice(14, 19)),
        );
        assert.ok(
          images.every(
            (row, i) =>
              row.image === batches[k].rows[i].image &&
              row.sceneId === note.draft.scenes[i].sceneId,
          ),
        );
        assert.equal(importCompanion(db, account, batches[k]).id, id);
      }
      if (large) {
        const id = ids[0];
        saveDraft(db, account, id, {
          expectedVersion: getNote(db, account, id).version,
          body: '恢复后补写，保留本地',
        });
        await client.reload();
        await choose.setInputFiles(file);
        await preflight.click();
        await client.getByRole('radio', { name: /保留现有/ }).check({ timeout: 20000 });
        await confirm.click();
        await client
          .getByText(/恢复完成/)
          .first()
          .waitFor({ timeout: 20000 });
        assert.equal(getNote(db, account, id).draft.body, '恢复后补写，保留本地');
        for (const [k, n] of ids.entries()) {
          checkFrames(expected[k], getNote(db, account, n), companionImages(db, account, n));
          assert.deepEqual(
            companionImages(db, account, n).map((i) => i.image),
            batches[k].rows.map((r) => r.image),
          );
          assert.equal(importCompanion(db, account, batches[k]).id, n);
        }
      }
      assert.equal(count(), batches.length);
      for (const role of ['backup_guest', 'backup_admin']) {
        const other = await dst.signIn(role);
        if (role === 'backup_admin')
          db.prepare("UPDATE users SET role='admin' WHERE id=?").run(other);
        for (const id of ids)
          for (const path of ['notes/' + id, 'companion/' + id + '/images']) {
            const response = await client.context().request.get(origin + '/api/me/' + path, {
              headers: { Origin: origin, 'X-Expected-User-Id': other },
              maxRedirects: 0,
            });
            assert.equal(response.status(), 404);
          }
      }
      assert.deepEqual([...src.errors, ...dst.errors], []);
    },
  );

async function journey(t, plugin, fault) {
  const { client, desktop, extension, site, uploads, db, errors, choice } = await laboratory(
    t,
    browser,
    bundle,
  );
  if (plugin) await extension(true);
  else await desktop(!fault);
  if (fault === '误写正文')
    db.exec(`
        CREATE TEMP TRIGGER misplaced AFTER INSERT ON companion_batches BEGIN
          UPDATE note_drafts SET body=json_extract(scenes,'$[0].text'),
            scenes=json_set(scenes,'$[0].text','') WHERE note_id=NEW.note_id;
        END`);
  const save = client.locator(plugin ? '.record .btn-yellow' : '.editor .primary');
  for (let i = 0; i < 3; i++) {
    const input = await shot(client, i, plugin);
    await input.fill(texts[i]);
    if (i !== 1) {
      await save.click();
      await client.waitForFunction(() => !ui.busy);
      await waitStored(
        client,
        async ([i, text]) => (await window.batches())[0]?.rows[i]?.text === text,
        '主动保存后原文未写入本机',
        [i, texts[i]],
      );
    }
  }
  if (fault === '旧值覆盖')
    await client.evaluate(async () => {
      const [batch] = await window.batches();
      await DangoSource.editRow(batch.id, batch.rows[0].id, batch.rows[0].seconds, '');
    });
  const [batch] = await client.evaluate(() => window.batches());
  assert.deepEqual(
    batch.rows.map((r) => r.text),
    texts,
    '主动保存或直接切图后原句丢失',
  );
  assert.deepEqual(
    batch.rows.map((r) => r.seconds),
    [11, 22, 33],
  );
  const shots = batch.rows.map((r) => r.image);
  assert.ok(shots.every((s) => s.startsWith('data:image/jpeg;base64,')));
  assert.equal(new Set(shots).size, 3);
  assert.equal(batch.binding.episodeId, choice.episodeId);
  assert.equal(batch.binding.subjectId, choice.subjectId);
  if (plugin) {
    await client.getByRole('button', { name: /看完了，同步|同步到手记/ }).click();
  } else {
    await client.evaluate(() => (window.dropReply = true));
    await client.getByText('看完了，同步', { exact: true }).click();
    await client.waitForFunction(() => !window.dropReply && syncing.size === 0);
    assert.equal(db.prepare('SELECT count(*) n FROM notes').get().n, 1);
    await client.reload();
    await client.waitForFunction(() => connected && data?.batches.length === 1);
    assert.deepEqual(
      await client.evaluate(async () => (await window.batches())[0].rows.map((r) => r.text)),
      texts,
    );
    await client
      .getByRole('button', { name: /待同步/ })
      .first()
      .click();
    await client.getByRole('button', { name: '重试上传', exact: true }).click();
  }
  const page = await site(plugin);
  const fields = page.locator('.scene-editor input[aria-label$="描述"]');
  await fields.first().waitFor();
  await waitStored(client, async () => !!(await window.batches())[0]?.receipt, '没有收到导入回执');
  const noteId = await client.evaluate(async () => (await window.batches())[0].receipt.noteId);
  if (plugin)
    assert.equal(
      await client.evaluate(async () => (await window.batches())[0].binding.account),
      'local',
    );
  assert.equal(uploads.length, plugin ? 1 : 2);
  for (const u of uploads) {
    assert.equal(u.id, batch.id);
    assert.deepEqual(u.rows, batch.rows);
  }
  const read = () => getNote(db, LOCAL_USER_ID, noteId);
  const draft = read().draft;
  assert.equal(draft.visibility, 'private');
  assert.ok(!draft.body && !draft.title, '名场面描述写入了标题或正文');
  assert.ok(!read().published);
  assert.deepEqual(
    draft.scenes.map((s) => s.text),
    texts,
  );
  assert.deepEqual(
    draft.scenes.map((s) => s.time),
    times,
  );
  assert.equal(db.prepare('SELECT count(*) n FROM episode_progress').get().n, 0);
  assert.deepEqual(await fields.evaluateAll((els) => els.map((el) => el.value)), texts);
  const images = companionImages(db, LOCAL_USER_ID, noteId);
  assert.deepEqual(
    images.map((i) => i.sceneId),
    draft.scenes.map((s) => s.sceneId),
  );
  assert.deepEqual(
    images.map((i) => i.image),
    shots,
  );
  const changed = [...texts];
  changed[1] += '（网页补记）';
  const written = page.waitForResponse(
    (r) => r.url().endsWith('/draft') && r.request().method() === 'PUT',
  );
  await fields.nth(1).fill(changed[1]);
  assert.ok((await written).ok());
  assert.equal(read().draft.scenes[1].text, changed[1]);
  assert.ok(!read().published);
  assert.equal(await client.evaluate(async () => (await window.batches()).length), 1);
  const publish = page.getByRole('button', { name: '保存记录', exact: true });
  await page.route(
    '**/publish',
    (route) => route.fulfill({ status: 503, json: { error: '保存失败，请重试' } }),
    { times: 1 },
  );
  const failed = page.waitForResponse((r) => r.url().endsWith('/publish'));
  await publish.click();
  assert.equal((await failed).status(), 503);
  await page
    .getByText(/保存失败|请重试|暂时无法/)
    .first()
    .waitFor();
  if (!plugin) await client.evaluate(() => reconcile());
  assert.ok(!read().published);
  assert.equal(await client.evaluate(async () => (await window.batches()).length), 1);
  assert.equal(db.prepare('SELECT count(*) n FROM episode_progress').get().n, 0);
  const saved = page.waitForResponse((r) => r.url().endsWith('/publish'));
  if (fault === '清理未生效')
    await client.evaluate(() => {
      chrome.storage.local.remove = async () => {
        window.removalAttempted = true;
      };
    });
  await page.getByRole('button', { name: '没保存上，重试', exact: true }).click();
  assert.ok((await saved).ok());
  if (!plugin) await client.evaluate(() => reconcile());
  if (fault === '清理未生效') await client.waitForFunction(() => window.removalAttempted);
  await waitStored(
    client,
    async () => !(await window.batches()).length,
    '保存后本机副本仍未清理',
    undefined,
    fault === '清理未生效' ? 200 : 8000,
  );
  assert.deepEqual(
    read().published.scenes.map((s) => s.text),
    changed,
  );
  assert.equal(read().published.visibility, 'private');
  assert.equal(db.prepare('SELECT count(*) n FROM episode_progress WHERE watched=1').get().n, 1);
  await page.reload();
  await fields.first().waitFor();
  assert.deepEqual(await fields.evaluateAll((els) => els.map((el) => el.value)), changed);
  const restored = openDatabase(':memory:');
  try {
    restorePersonal(restored, exportPersonal(db, LOCAL_USER_ID), { userId: LOCAL_USER_ID });
    const note = importCompanion(restored, LOCAL_USER_ID, uploads[0]);
    assert.equal(note.id, noteId);
    assert.deepEqual(
      note.draft.scenes.map((s) => s.text),
      changed,
    );
    assert.deepEqual(
      companionImages(restored, LOCAL_USER_ID, noteId).map((i) => i.image),
      shots,
    );
    assert.equal(restored.prepare('SELECT count(*) n FROM notes').get().n, 1);
  } finally {
    restored.close();
  }
  assert.deepEqual(errors, []);
}

for (const plugin of [true, false])
  test(
    'CAP-05 ' +
      (plugin ? '插件' : '桌面') +
      ' 25 张满批再截，重启后两批各自重试，逐图核对归属和回执',
    { timeout: 60000 },
    async (t) => {
      const lab = await laboratory(t, browser, bundle);
      const { client, site, uploads, db, errors } = lab;
      if (plugin) await lab.extension();
      else await lab.desktop();
      await client.evaluate(() => DangoSource.setFocus(true));
      for (let i = 1; i <= 26; i++) {
        await client.evaluate((n) => window.shoot(n, 'rgb(' + n * 9 + ',0,80)'), i);
        await waitStored(
          client,
          async (n) => (await window.batches()).flatMap((b) => b.rows).length === n,
          '连截丢失 ' + i,
          i,
        );
      }
      const batches = await client.evaluate(() => window.batches());
      batches.sort((a, b) => b.rows.length - a.rows.length);
      assert.deepEqual(
        batches.map((b) => b.rows.length),
        [25, 1],
      );
      assert.equal(new Set(batches.flatMap((b) => b.rows.map((r) => r.image))).size, 26);
      assert.deepEqual(
        batches.flatMap((b) => b.rows.map((r) => r.seconds)),
        Array.from({ length: 26 }, (_, i) => i + 1),
      );
      for (const b of batches) {
        assert.equal(b.binding.episodeId, lab.choice.episodeId);
        await client.evaluate(
          async ([id, plugin]) => {
            const storage = plugin ? chrome.storage.local : local;
            const key = 'batch:' + id;
            const row = (await storage.get(key))[key];
            row.sealed = true;
            await storage.set({ [key]: row });
          },
          [b.id, plugin],
        );
      }
      for (let i = 0; i < 2; i++) {
        await client.reload();
        await client.waitForFunction((p) => (p || connected) && data?.batches.length === 2, plugin);
        await client
          .getByRole('button', { name: /待同步/ })
          .first()
          .click();
        await client
          .getByRole('button', { name: plugin ? '重试同步' : '重试上传', exact: true })
          .first()
          .click();
        const page = await site(plugin);
        await page.locator('.scene-editor input').first().waitFor();
        await waitStored(
          client,
          async (n) => (await window.batches()).filter((b) => b.receipt).length === n,
          '回执不完整',
          i + 1,
        );
        await page.close();
      }
      assert.equal(uploads.length, 2);
      const stored = await client.evaluate(() => window.batches());
      for (const original of batches) {
        const local = stored.find((b) => b.id === original.id);
        assert.deepEqual(local.rows, original.rows);
        assert.deepEqual(
          companionImages(db, LOCAL_USER_ID, local.receipt.noteId).map((x) => x.image),
          original.rows.map((x) => x.image),
        );
      }
      assert.equal(db.prepare('SELECT count(*) n FROM notes').get().n, 2);
      assert.deepEqual(errors, []);
    },
  );

test(
  'RISK-14 访客注册前可读隐私说明，举报公开感想和回复不上传浏览器信息，管理员复核并回信',
  { timeout: 45000 },
  async (t) => {
    const { client, origin, db, choice, signIn, errors } = await laboratory(t, browser, bundle, {
      invite: true,
      communityEnabled: true,
    });
    await client.goto(origin + '/#/login');
    await client.locator('.login-brand').getByRole('link', { name: '隐私说明' }).waitFor();
    await client.locator('.site-footer').getByRole('link', { name: '隐私说明' }).click();
    await client.getByRole('heading', { name: '隐私说明' }).waitFor();
    await client.setViewportSize({ width: 375, height: 812 });
    assert.equal(
      await client.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    for (const word of ['草稿', '截图', '备份', 'Bangumi', '举报', '邮箱'])
      assert.ok((await client.locator('main').innerText()).includes(word), word);
    const { publishNote } = await import('../server/personal.mjs');
    const { addReply } = await import('../server/community.mjs');
    const admin = await signIn('review_admin');
    db.prepare("update users set role='admin' where id=?").run(admin);
    const a = await signIn('audit_owner');
    const n = createNote(db, a, {
      subjectId: choice.subjectId,
      scope: 'overall',
      visibility: 'public',
      body: '公开演练原文',
    });
    publishNote(db, a, n.id, { expectedVersion: n.version, score: 8, spoiler: false });
    addReply(db, a, n.id, { body: '公开演练回复' });
    await signIn('audit_reader');
    await client.goto(origin + '/?reader#/subject/' + choice.subjectId);
    await client.getByRole('button', { name: '跳过引导' }).click();
    await client.getByRole('button', { name: /查看回复，共 1/ }).click();
    for (const type of ['感想', '回复']) {
      await client.getByRole('button', { name: '举报' + type, exact: true }).click();
      const dialog = client.getByRole('dialog');
      assert.equal(await dialog.getByRole('checkbox').count(), 0);
      await dialog.getByRole('textbox').fill(type + '处理测试');
      const sent = client.waitForRequest(
        (r) => r.method() === 'POST' && r.url().endsWith('/api/me/feedback'),
      );
      await dialog.getByRole('button', { name: '提交举报' }).click();
      const body = (await sent).postDataJSON();
      assert.equal(body.kind, 'report');
      assert.doesNotMatch(JSON.stringify(body), /公开演练|appVersion|page|userAgent/);
      await dialog.getByText(/收到了/).waitFor();
      await dialog.getByRole('button', { name: '关闭', exact: true }).click();
    }
    await signIn('review_admin');
    await client.setViewportSize({ width: 1280, height: 800 });
    await client.goto(origin + '/?admin#/admin/messages');
    await client.getByRole('button', { name: '跳过引导' }).click();
    const card = client.locator('.admin-feedback').filter({ hasText: '回复处理测试' });
    await card.getByText('公开演练回复', { exact: true }).waitFor();
    await card.getByRole('button', { name: '隐藏这条评论' }).click();
    await card.getByText(/已不可见|已隐藏/).waitFor();
    await card.getByRole('textbox').fill('已核实并隐藏');
    await card.getByRole('button', { name: '回复并标为已处理' }).click();
    await card.waitFor({ state: 'hidden' });
    assert.equal(db.prepare('SELECT count(*) n FROM hidden_replies').get().n, 1);
    await signIn('audit_reader');
    await client.goto(origin + '/?history#/catalog');
    await client.locator('.site-footer').getByRole('button', { name: '反馈', exact: true }).click();
    await client.getByText('我的反馈', { exact: true }).click();
    await client.getByText('已核实并隐藏', { exact: false }).waitFor();
    assert.deepEqual(errors, []);
  },
);

// Keep UI actions separate from the SQL/API readbacks.
async function openSubject(lab, role) {
  const { client, origin, choice } = lab;
  const user = await lab.signIn(role);
  await client.goto(origin + '/?login=' + role + '#/subject/' + choice.subjectId);
  await client.getByRole('button', { name: '跳过引导', exact: true }).click();
  return user;
}
test(
  'RATE-01 详情和总评两处实际点星，保存中重复点击不多写，关窗刷新仍是同一分数',
  { timeout: 45000 },
  async (t) => {
    const lab = await laboratory(t, browser, bundle, { invite: true });
    const { client, db, choice, errors } = lab;
    const user = await openSubject(lab, 'rating_user');
    const path = '/api/me/subjects/' + choice.subjectId + '/ratings';
    const scores = () =>
      db
        .prepare(
          'SELECT score FROM overall_ratings WHERE user_id=? AND subject_id=? ORDER BY rowid',
        )
        .all(user, choice.subjectId)
        .map((x) => x.score);
    const star = (parent, n) =>
      parent.getByRole('button', { name: '评为 ' + n + ' 分', exact: true });
    const side = client.locator('.detail-side');
    const dialog = client.getByRole('dialog');
    const sent = [];
    let release;
    const hold = new Promise((resolve) => {
      release = resolve;
    });
    await client.route('**' + path, async (route) => {
      if (route.request().method() === 'POST') {
        sent.push(route.request().postDataJSON().score);
        if (sent.length === 1) await hold;
      }
      await route.fallback();
    });
    async function rate(parent, n) {
      const response = client.waitForResponse(
        (r) => r.url().endsWith(path) && r.request().method() === 'POST',
      );
      await star(parent, n).click();
      if (n === 1) {
        try {
          await parent.getByText('正在保存分数…').waitFor();
          assert.ok(await star(parent, 9).isDisabled());
          await star(parent, 9).evaluate((el) => el.click());
        } finally {
          release();
        }
      }
      assert.equal((await response).status(), 201);
      await parent.locator('button[aria-pressed=true][aria-label="评为 ' + n + ' 分"]').waitFor();
      assert.deepEqual(scores(), sent);
    }
    await rate(side, 1);
    await client.locator('.detail-actions').getByRole('button', { name: '写总评' }).click();
    await rate(dialog, 10);
    await dialog.getByRole('button', { name: '关闭记录页' }).click();
    await client.reload();
    await side.locator('button[aria-pressed=true][aria-label="评为 10 分"]').waitFor();
    assert.deepEqual(sent, [1, 10]);
    assert.deepEqual(scores(), [1, 10]);
    assert.deepEqual(errors, []);
  },
);
test(
  'RISK-14 举报回复提交后丢回执，原表单重试后读者与管理员各只见一条',
  { timeout: 45000 },
  async (t) => {
    const lab = await laboratory(t, browser, bundle, { invite: true, communityEnabled: true });
    const { client, db, choice, signIn, errors, origin } = lab;
    const { publishNote } = await import('../server/personal.mjs');
    const { addReply } = await import('../server/community.mjs');
    const admin = await signIn('retry_admin');
    db.prepare("UPDATE users SET role='admin' WHERE id=?").run(admin);
    const owner = await signIn('retry_author');
    const n = createNote(db, owner, {
      subjectId: choice.subjectId,
      scope: 'overall',
      visibility: 'public',
      body: '公开感想',
    });
    publishNote(db, owner, n.id, { expectedVersion: n.version, score: 8, spoiler: false });
    addReply(db, owner, n.id, { body: '待核实回复' });
    await client.setViewportSize({ width: 360, height: 800 });
    await client.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    const reader = await openSubject(lab, 'retry_reader');
    await client.getByRole('button', { name: /查看回复，共 1/ }).click();
    const dialog = client.getByRole('dialog');
    const reason = '核对这条回复的内容';
    await client.getByRole('button', { name: '举报回复', exact: true }).click();
    const input = dialog.getByRole('textbox');
    await input.fill(reason);
    const replies = [];
    await client.route(origin + '/api/me/feedback', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      const response = await route.fetch({ maxRedirects: 0 });
      replies.push(await response.json());
      if (replies.length === 1) return route.abort('failed');
      await route.fulfill({ response });
    });
    const rows = () =>
      db
        .prepare(
          'SELECT f.id FROM feedback f JOIN feedback_reports r ON r.feedback_id=f.id WHERE f.user_id=? AND r.reply_id IS NOT NULL',
        )
        .all(reader);
    await dialog.getByRole('button', { name: '提交举报' }).click();
    const alert = dialog.getByRole('alert');
    await alert.waitFor();
    assert.equal(rows().length, 1);
    assert.equal(await input.inputValue(), reason);
    const message = await alert.innerText();
    await client.setViewportSize({ width: 390, height: 844 });
    await input.press('Control+Enter');
    await dialog.getByText(/收到了/).waitFor();
    assert.equal(rows().length, 1);
    assert.deepEqual(
      replies.map((r) => r.id),
      [rows()[0].id, rows()[0].id],
    );
    assert.match(message, /未能确认/);
    await dialog.getByText('查看我的反馈', { exact: true }).click();
    await dialog.getByText(reason, { exact: true }).waitFor();
    assert.equal(await dialog.getByText(reason, { exact: true }).count(), 1);
    await signIn('retry_admin');
    await client.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
    await client.setViewportSize({ width: 1280, height: 800 });
    await client.goto(origin + '/?admin#/admin/messages');
    await client.getByRole('button', { name: '跳过引导' }).click();
    const card = client.locator('.admin-feedback').filter({ hasText: reason });
    await card.getByText('待核实回复', { exact: true }).waitFor();
    assert.equal(await card.count(), 1);
    assert.deepEqual(errors, []);
  },
);

test('RISK-14 网页举报后作者改版，旧举报不展示新稿，不得误撤新版本', async (t) => {
  const lab = await laboratory(t, browser, bundle, { invite: true, communityEnabled: true });
  const { client, db, choice, signIn, errors } = lab;
  const { publishNote } = await import('../server/personal.mjs');
  const owner = await signIn('version_author');
  const admin = await signIn('version_admin');
  db.prepare("UPDATE users SET role='admin' WHERE id=?").run(admin);
  const n = createNote(db, owner, {
    subjectId: choice.subjectId,
    scope: 'overall',
    visibility: 'public',
    body: '第一版可见原文',
  });
  const first = publishNote(db, owner, n.id, {
    expectedVersion: n.version,
    score: 8,
    spoiler: false,
  });
  await openSubject(lab, 'version_reader');
  await client.getByRole('button', { name: '举报感想', exact: true }).click();
  const form = client.getByRole('dialog');
  await form.getByRole('textbox').fill('只举报第一版内容');
  await form.getByRole('button', { name: '提交举报' }).click();
  await form.getByText(/收到了/).waitFor();
  const revision = () => db.prepare('SELECT revision_id FROM feedback_reports').get().revision_id;
  assert.equal(revision(), first.published.id);
  const edited = saveDraft(db, owner, n.id, {
    expectedVersion: first.version,
    body: '第二版重新发布',
    visibility: 'public',
  });
  const second = publishNote(db, owner, n.id, {
    expectedVersion: edited.version,
    score: 8,
    spoiler: false,
  });
  assert.notEqual(second.published.id, revision());
  await signIn('version_admin');
  await client.goto(lab.origin + '/?admin#/admin/messages');
  await client.getByRole('button', { name: '跳过引导' }).click();
  const card = client.locator('.admin-feedback').filter({ hasText: '只举报第一版内容' });
  await card.getByText(/原内容已不可见或版本已变更/).waitFor();
  assert.doesNotMatch(await card.innerText(), /第一版可见原文|第二版重新发布/);
  assert.equal(await card.getByRole('button', { name: /转为私密/ }).count(), 0);
  await signIn('version_reader');
  await client.goto(lab.origin + '/?again#/subject/' + choice.subjectId);
  await client.getByText('第二版重新发布', { exact: true }).first().waitFor();
  assert.equal(revision(), first.published.id);
  assert.deepEqual(errors, []);
});

test(
  'NOTE-01 网页手写与插件纯图跨集，待同步补描述、正文、保存后重新读回',
  { timeout: 45000 },
  async (t) => {
    const lab = await laboratory(t, browser, bundle, { invite: true, secondEpisode: true });
    const { client, choice, db, extension, site, errors } = lab;
    const user = await openSubject(lab, 'writer_b');
    await client
      .getByRole('navigation', { name: '作品内容' })
      .getByRole('button', { name: '章节' })
      .click();
    await client.locator('button.row-action[aria-label="记录第 1 话"]').click();
    await client.getByLabel('感想正文').fill('第一话网页正文');
    await client.getByRole('button', { name: '添加', exact: true }).click();
    await client.getByLabel('名场面 1 时间').fill('00:23');
    await client.getByLabel('名场面 1 描述').fill('第一话手写画面');
    const save = async (page) => {
      const done = page.waitForResponse((r) => r.url().endsWith('/publish'));
      await page.getByRole('button', { name: '保存记录', exact: true }).click();
      assert.ok((await done).ok());
    };
    await save(client);
    const firstId = db
      .prepare('SELECT id FROM notes WHERE user_id=? AND episode_id=?')
      .get(user, 'bgm-episode-102').id;
    const original = getNote(db, user, firstId);
    assert.equal(original.draft.scenes[0].text, '第一话手写画面');
    assert.equal(original.draft.scenes[0].time, '00:23');
    assert.equal(original.draft.body, '第一话网页正文');
    choice.episodeId = 'bgm-episode-103';
    choice.label = '测试动画 · 第 2 话';
    const watched = () =>
      db
        .prepare('SELECT watched FROM episode_progress WHERE user_id=? AND episode_id=?')
        .get(user, choice.episodeId)?.watched ?? 0;
    assert.equal(watched(), 0);
    await extension();
    const input = await shot(client, 0, true);
    await input.press('Escape');
    await client.getByRole('button', { name: /看完了，同步|同步到手记/ }).click();
    const page = await site(true);
    const desc = page.getByLabel('名场面 1 描述');
    await desc.waitFor();
    await waitStored(client, async () => !!(await window.batches())[0]?.receipt, '缺陪看回执');
    const [batch] = await client.evaluate(() => window.batches());
    const id = batch.receipt.noteId;
    assert.equal(watched(), 0);
    assert.equal(await desc.inputValue(), '');
    assert.equal(getNote(db, user, id).draft.body, '');
    await desc.fill('第二话补写描述');
    await page.getByLabel('感想正文').fill('第二话独立正文');
    await save(page);
    await waitStored(client, async () => !(await window.batches()).length, '保存后未清理');
    assert.equal(watched(), 1);
    const reopened = await site(false, { id, subjectId: choice.subjectId });
    assert.equal(await reopened.getByLabel('名场面 1 描述').inputValue(), '第二话补写描述');
    assert.equal(await reopened.getByLabel('感想正文').inputValue(), '第二话独立正文');
    assert.deepEqual(getNote(db, user, firstId), original);
    const backup = exportPersonal(db, user).data;
    assert.equal(backup.notes.length, 2);
    assert.equal(backup.companionBatches.length, 1);
    const draft = backup.drafts.find((n) => n.note_id === id);
    assert.equal(draft.body, '第二话独立正文');
    const [scene] = JSON.parse(draft.scenes);
    assert.equal(scene.text, '第二话补写描述');
    const [picture] = JSON.parse(backup.companionBatches[0].images);
    assert.equal(picture.sceneId, scene.sceneId);
    assert.ok(picture.image === batch.rows[0].image);
    assert.deepEqual(errors, []);
  },
);

test('网页恢复只写站内，旧同步无法重试，手机重复恢复也不外发', async (t) => {
  let outbound = 0;
  const { client, db, origin, signIn, choice, errors } = await laboratory(t, browser, bundle, {
    invite: true,
    bangumiOptions: {
      clientId: 'test',
      clientSecret: 'test',
      encryptionKey: 'ab'.repeat(32),
      fetchImpl: async () => {
        outbound++;
        throw new Error('unexpected sync');
      },
    },
  });
  const owner = await signIn('restore_test');
  setCollection(db, owner, choice.subjectId, { status: 'wish' });
  db.prepare(
    "INSERT INTO bangumi_connections(user_id,bangumi_id,username,credentials,expires_at,sync_collection) VALUES(?,42,'test','opaque',0,1)",
  ).run(owner);
  db.prepare(
    "INSERT INTO restore_sync(user_id,subject_id,batch,target,payload,result) VALUES(?,?,'old',42,?,'读回未确认')",
  ).run(owner, choice.subjectId, JSON.stringify({ collection: 'wish' }));
  const saved = () => db.prepare('SELECT * FROM restore_sync WHERE user_id=?').all(owner);
  const original = saved();
  const backup = exportPersonal(db, owner);
  await client.goto(origin + '/#/settings/data');
  await client.getByRole('button', { name: '跳过引导', exact: true }).click();
  const button = (name) => client.getByRole('button', { name, exact: true });
  const select = async () => {
    await client.getByLabel('选择备份文件').setInputFiles({
      name: 'backup.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(backup)),
    });
    await button('预检恢复').click();
  };
  backup.data.collections[0].status = 'done';
  await select();
  await client.getByText(/本次恢复只写入团子手记/).waitFor();
  assert.equal(await button('重试未确认项').count(), 0);
  await client.getByRole('radio', { name: /使用备份/ }).check();
  await button('确认恢复并覆盖 1 项').click();
  await button('覆盖并恢复').click();
  await client.getByText(/仅写入团子手记，未向 Bangumi 同步/).waitFor();
  assert.equal(exportPersonal(db, owner).data.collections[0].status, 'done');
  await client.setViewportSize({ width: 360, height: 800 });
  await select();
  await client.getByText(/本次恢复只写入团子手记/).waitFor();
  const result = client.waitForResponse((r) => r.url().endsWith('/backup/restore'));
  await button('确认恢复').click();
  assert.equal((await (await result).json()).pending, 0);
  const request = client.context().request;
  const headers = { Origin: origin, 'X-Expected-User-Id': owner };
  const url = origin + '/api/me/backup/sync';
  // A daily task arriving after preview must also be rejected for old clients.
  backup.data.collections[0].status = 'wish';
  const restore = async (payload) =>
    request.post(origin + '/api/me/backup/restore', { headers, data: { backup, ...payload } });
  const plan = await (await restore({ dryRun: true })).json();
  assert.equal(plan.conflicts.length, 1);
  db.prepare(
    "INSERT INTO bangumi_collection_jobs(user_id,subject_id,request_id,retry_at) VALUES(?,?,'daily',?)",
  ).run(owner, choice.subjectId, Date.now() + 3600000);
  const denied = await restore({ dryRun: false, token: plan.token, choices: '1' });
  assert.equal(denied.status(), 409);
  assert.equal((await denied.json()).code, 'WL_DAILY_PENDING');
  await select();
  await client.getByText(/这部番有待完成的日常同步/).waitFor();
  assert.equal(await client.getByRole('radio', { name: /使用备份/ }).isDisabled(), true);
  assert.equal(await button('确认恢复').isDisabled(), true);
  await client.getByRole('radio', { name: /保留现有/ }).check();
  const kept = client.waitForResponse((r) => r.url().endsWith('/backup/restore'));
  await button('确认恢复').click();
  assert.equal((await (await kept).json()).pending, 0);
  assert.equal(exportPersonal(db, owner).data.collections[0].status, 'done');
  assert.equal(
    db.prepare('SELECT request_id FROM bangumi_collection_jobs WHERE user_id=?').get(owner)
      .request_id,
    'daily',
  );
  setEpisode(db, owner, choice.subjectId, choice.episodeId, { watched: true });
  db.prepare(
    "INSERT INTO bangumi_watched_retries(user_id,episode_id,request_id,retry_at) VALUES(?,?,'paused',NULL)",
  ).run(owner, choice.episodeId);
  await select();
  await client.getByText(/已看同步已暂停/).waitFor();
  assert.equal(await client.getByRole('radio', { name: /使用备份/ }).isDisabled(), true);
  assert.equal(
    await client.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    true,
  );
  await client.getByRole('radio', { name: /保留现有/ }).check();
  const paused = client.waitForResponse((r) => r.url().endsWith('/backup/restore'));
  await button('确认恢复').click();
  assert.equal((await (await paused).json()).pending, 0);
  assert.equal(
    db.prepare('SELECT retry_at FROM bangumi_watched_retries WHERE user_id=?').get(owner).retry_at,
    null,
  );
  assert.equal((await (await request.get(url, { headers })).json()).enabled, false);
  assert.equal((await request.post(url, { headers, data: { batch: 'old' } })).status(), 410);
  assert.deepEqual(saved(), original);
  assert.equal(outbound, 0);
  assert.deepEqual(errors, []);
});

test('AUTH-05 私密截图与正文，普通用户和管理员都不能通过页面、导出或直接读取取得', async (t) => {
  const lab = await laboratory(t, browser, bundle, { invite: true, communityEnabled: true });
  const { db, client, choice, origin, signIn, errors } = lab;
  const owner = await signIn('protected_owner');
  const secret = '私密画面-' + crypto.randomUUID();
  const photo = await client.evaluate(() =>
    document.createElement('canvas').toDataURL('image/jpeg'),
  );
  const note = importCompanion(db, owner, {
    id: crypto.randomUUID(),
    subjectId: choice.subjectId,
    episodeId: choice.episodeId,
    rows: [{ seconds: 17, text: secret, image: photo }],
  });
  const original = saveDraft(db, owner, note.id, {
    expectedVersion: getNote(db, owner, note.id).version,
    body: '未公开正文' + secret,
  });
  const get = async (path, user) =>
    client.context().request.get(origin + '/api/me/' + path, {
      headers: { Origin: origin, 'X-Expected-User-Id': user },
      maxRedirects: 0,
    });
  for (const admin of [false, true]) {
    const user = await signIn(admin ? 'isolated_admin' : 'isolated_reader');
    if (admin) db.prepare("UPDATE users SET role='admin' WHERE id=?").run(user);
    await client.goto(origin + '/?role=' + user + '#/notes');
    await client.getByRole('button', { name: '跳过引导' }).click();
    await client.getByLabel('搜索笔记正文').waitFor();
    assert.ok(!(await client.locator('main').innerText()).includes(secret));
    for (const path of ['notes/' + note.id, 'companion/' + note.id + '/images']) {
      assert.equal((await get(path, user)).status(), 404);
    }
    for (const path of ['backup', 'notes', ...(admin ? ['admin/dashboard'] : [])]) {
      const res = await get(path, user);
      assert.equal(res.status(), 200, path);
      const body = await res.text();
      for (const needle of [secret, photo, note.id]) assert.ok(!body.includes(needle), path);
    }
  }
  assert.deepEqual(getNote(db, owner, note.id), original);
  const same = await signIn('protected_owner');
  const back = await get('companion/' + note.id + '/images', same);
  assert.equal(back.status(), 200);
  assert.ok((await back.json())[0].image === photo);
  assert.deepEqual(errors, []);
});

test('只看过番外且同步暂停时，章节页允许手动补同步，成功后不再显示无效入口', async (t) => {
  const sent = [];
  const options = {
    clientId: 'test',
    clientSecret: 'test',
    encryptionKey: 'ab'.repeat(32),
    fetchImpl: async (url, opts) => {
      if (url.endsWith('/access_token'))
        return Response.json({ access_token: 'demo', expires_in: 3600 });
      if (url.endsWith('/v0/me')) return Response.json({ id: 42, username: 'demo' });
      if (opts.method === 'PATCH' && url.endsWith('/episodes')) {
        sent.push(JSON.parse(opts.body));
        return new Response(null, { status: 204 });
      }
      if (url.includes('/episodes?'))
        return Response.json({ total: 1, data: [{ episode: { id: 102 }, type: 2 }] });
      throw Error('unexpected sync');
    },
  };
  const { client, db, origin, signIn, choice, errors } = await laboratory(t, browser, bundle, {
    invite: true,
    bangumiOptions: options,
  });
  const owner = await signIn('paused_extra');
  const service = bangumiConnectionService(db, { ...options, origin });
  const state = new URL(service.start(owner, 'session').url).searchParams.get('state');
  await service.callback(owner, 'session', new URLSearchParams({ state, code: 'test' }), () => {});
  service.setPreferences(owner, { syncWatched: true });
  db.prepare('UPDATE episodes SET type=1 WHERE id=?').run(choice.episodeId);
  setEpisode(db, owner, choice.subjectId, choice.episodeId, { watched: true });
  db.prepare(
    "INSERT INTO bangumi_watched_retries(user_id,episode_id,request_id,retry_at) VALUES(?,?,'sp',NULL)",
  ).run(owner, choice.episodeId);
  await client.setViewportSize({ width: 390, height: 844 });
  await client.goto(origin + '/#/subject/' + choice.subjectId);
  const button = (name) => client.getByRole('button', { name, exact: true });
  await button('跳过引导').click();
  await button('章节').click();
  const sync = button('同步已看进度到 Bangumi');
  await sync.waitFor({ timeout: 5000 });
  await button('显示特别篇').press('Enter', { timeout: 3000 });
  assert.equal(
    await client.evaluate(() => document.activeElement.closest('label')?.textContent.trim()),
    '包含特别篇 / OP / ED',
  );
  assert.equal(await client.getByRole('checkbox', { name: /包含特别篇/ }).isChecked(), true);
  assert.deepEqual(sent, []);
  await sync.press('Enter');
  await client.getByText('已向 Bangumi 同步 1 集。', { exact: true }).waitFor();
  await sync.waitFor({ state: 'hidden', timeout: 5000 });
  assert.deepEqual(sent, [{ episode_id: [102], type: 2 }]);
  assert.equal(service.pendingWatched(owner, choice.episodeId), false);
  assert.deepEqual(errors, []);
});
