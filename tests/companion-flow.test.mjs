import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { laboratory, launch, webBundle } from './companion-lab.mjs';
import { LOCAL_USER_ID, getNote, createNote } from '../server/personal.mjs';
import { companionImages, importCompanion } from '../server/companion.mjs';
import { exportPersonal, restorePersonal } from '../server/backup.mjs';
import { openDatabase } from '../server/database.mjs';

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

test(
  'EXT-05 保存尚未返回时继续输入并连截，迟到的保存不得关闭新画面',
  { timeout: 30000 },
  async (t) => {
    const { client, extension, errors } = await laboratory(t, browser, bundle);
    await extension();
    const input = await shot(client, 0, true);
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
    await client.locator('.record .btn-yellow').click();
    await client.waitForFunction(() => !!window.resumeEdit);
    await input.fill('新句');
    await client.evaluate(() => window.shoot(22, 'blue'));
    await client.evaluate(() => window.resumeEdit());
    await client.waitForFunction(() => !ui.busy && data.batches[0].rows.length === 2);
    await client.waitForFunction(async () => (await window.batches())[0].rows[0].text === '新句');
    assert.ok(await input.isVisible());
    assert.equal(await input.inputValue(), '');
    assert.deepEqual(errors, []);
  },
);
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
async function shot(client, index, plugin) {
  await client.evaluate(
    ([i, color]) => window.shoot(i * 11, color),
    [index + 1, ['red', 'green', 'blue'][index]],
  );
  await client.waitForFunction(
    async (n) => (await window.batches())[0]?.rows.length === n,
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
    async (t) => {
      const { client, desktop, extension, site, uploads, db, errors, choice } = await laboratory(
        t,
        browser,
        bundle,
      );
      if (plugin) await extension();
      else await desktop();
      const save = client.locator(plugin ? '.record .btn-yellow' : '.editor .primary');
      for (let i = 0; i < 3; i++) {
        const input = await shot(client, i, plugin);
        await input.fill(texts[i]);
        if (i !== 1) {
          await save.click();
          await client.waitForFunction(() => !ui.busy);
          await client.waitForFunction(
            async ([i, text]) => (await window.batches())[0]?.rows[i]?.text === text,
            [i, texts[i]],
          );
        }
      }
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
      if (plugin) {
        await client.evaluate((id) => DangoSource.finish(id), batch.id);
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
        await client.evaluate((id) => syncBatch(id), batch.id);
      }
      const page = await site(plugin);
      const fields = page.locator('.scene-editor input[aria-label$="描述"]');
      await fields.first().waitFor();
      await client.waitForFunction(async () => !!(await window.batches())[0]?.receipt);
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
      assert.ok(!draft.body && !draft.title && !read().published);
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
      const saved = page.waitForResponse((r) => r.url().endsWith('/publish'));
      await page.getByRole('button', { name: '保存记录', exact: true }).click();
      assert.ok((await saved).ok());
      if (!plugin) await client.evaluate(() => reconcile());
      await client.waitForFunction(async () => !(await window.batches()).length);
      assert.deepEqual(
        read().published.scenes.map((s) => s.text),
        changed,
      );
      assert.equal(read().published.visibility, 'private');
      assert.equal(
        db.prepare('SELECT count(*) n FROM episode_progress WHERE watched=1').get().n,
        1,
      );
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
    },
  );
}
