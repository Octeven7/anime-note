import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { laboratory, launch, webBundle } from './companion-lab.mjs';
import { v3Fixture } from './watchlists-v3-fixture.mjs';
import { exportPersonal } from '../server/backup.mjs';
import { createNote, LOCAL_USER_ID as owner } from '../server/personal.mjs';

// Real page, real service, real confirmation. Synthetic in-memory data only.
let browser, bundle;
before(async () => {
  [browser, bundle] = await Promise.all([launch(), webBundle()]);
});
after(async () => {
  await browser?.close();
});

async function open(t, scenario = 'normal', { mode, width = 1280 } = {}) {
  const fixture = v3Fixture(scenario);
  if (mode) fixture.options.mode = mode;
  const lab = await laboratory(t, browser, bundle, {
    db: fixture.db,
    watchlistOptions: fixture.options,
  });
  const { client: page, origin, db } = lab;
  await page.context().route('**/api/posters/*', (r) => r.fulfill({ status: 404, body: '' }));
  await page.setViewportSize({ width, height: 900 });
  const sent = [];
  page.on('request', (r) => {
    const path = new URL(r.url()).pathname;
    if (r.method() === 'POST' && /backup|receipts/.test(path))
      sent.push({ path, body: r.postDataJSON() });
  });
  await page.goto(origin + '/#/settings/data');
  await page.getByRole('button', { name: '跳过引导' }).click();
  await page.locator('[role=dialog]').waitFor({ state: 'detached' });
  const button = (name, exact = true) => page.getByRole('button', { name, exact });
  const panel = page.getByRole('group', { name: '恢复备份' });
  const count = (table) => db.prepare('SELECT count(*) n FROM ' + table).get().n;
  return {
    ...lab,
    ...fixture,
    page,
    button,
    panel,
    sent,
    count,
    range: (name) => panel.getByRole('radio', { name }),
    confirms: () => sent.filter((r) => r.body.dryRun === false),
    lists: () =>
      db
        .prepare(
          `SELECT w.name,count(i.subject_id) n FROM watchlists w LEFT JOIN watchlist_items i
          ON i.list_id=w.id AND i.removed_at IS NULL WHERE w.deleted_at IS NULL GROUP BY w.id ORDER BY w.name`,
        )
        .all()
        .map((r) => r.name + ':' + r.n),
    async choose(value, name = 'backup.json') {
      await page.getByLabel('选择备份文件').setInputFiles({
        name,
        mimeType: 'application/json',
        buffer: Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)),
      });
    },
    async save(click) {
      const [file] = await Promise.all([page.waitForEvent('download'), click()]);
      return { name: file.suggestedFilename(), text: readFileSync(await file.path(), 'utf8') };
    },
    flat: async () =>
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      ),
  };
}

test('下载：说明备份了什么，有片单时文件里真的有，没有片单时也说清楚', async (t) => {
  const a = await open(t);
  const plain = await a.save(() => a.button('下载个人备份').click());
  assert.equal(JSON.parse(plain.text).version, 2);
  await a.page.getByText('你还没有片单，所以文件里没有片单。').waitFor();
  await a.choose(a.backup);
  await a.range(/恢复全部/).check();
  await a.button('核对内容').click();
  await a.button('确认恢复').click();
  await a.panel.getByText('恢复完成', { exact: true }).waitFor();
  await a.button('完成').click();
  const full = await a.save(() => a.button('下载个人备份').click());
  const file = JSON.parse(full.text);
  assert.equal(file.version, 3);
  assert.equal(file.data.watchlists.length, 2);
  // Compact bytes, as measured by the service. Indentation could push it over a limit.
  assert.equal(full.text, JSON.stringify(file));
  assert.match(full.name, /^团子手记-个人备份-\d{4}-\d\d-\d\d\.json$/);
  await a.page.getByText('笔记 1 篇、追番 1 部、片单 2 张，收录 2 部番').waitFor();
  assert.deepEqual(a.errors, []);
});

test('片单不能导出时明确说明没有包含，文件名也写明', async (t) => {
  const a = await open(t, 'conflict', { mode: 'off', width: 390 });
  const got = await a.save(() => a.button('下载个人备份').click());
  assert.match(got.name, /不含片单\.json$/);
  assert.equal(JSON.parse(got.text).version, 2);
  assert.ok(!('watchlists' in JSON.parse(got.text).data));
  await a.page.getByText('备份已下载，但没有包含片单').waitFor();
  assert.equal(await a.page.getByText('备份已下载，请妥善保管').count(), 0);
  await a.flat();
});

const splitTitle = '分成两份：都下载才算完整，分别恢复，只恢复一份时不说全部完成';
test(splitTitle, { timeout: 90000 }, async (t) => {
  const a = await open(t, 'conflict');
  const { id } = a.db.prepare('SELECT id FROM subjects WHERE bangumi_id=301').get();
  const add = (n) =>
    createNote(a.db, owner, { subjectId: id, scope: 'overall', body: 'a'.repeat(n) });
  const size = () => Buffer.byteLength(JSON.stringify(exportPersonal(a.db, owner)));
  // Personal records alone still fit in one web restore. Together with the lists they do not.
  const cap = 16 * 1024 * 1024,
    long = 19000;
  add(long);
  const one = size();
  add(long);
  const step = size() - one;
  for (let left = Math.floor((cap - size()) / step) - 1; left > 0; left--) add(long);
  while (cap - size() > step + 100) add(long);
  add(Math.min(long, cap - size() - (step - long) - 60));
  assert.ok(cap - size() >= 0 && cap - size() < 200, 'bytes left ' + (cap - size()));

  await a.button('下载个人备份').click();
  await a.page.getByText('内容较多，备份分成了两份。').waitFor({ timeout: 30000 });
  assert.equal(await a.page.getByText(/网页无法恢复/).count(), 0);
  const first = await a.save(() => a.button('下载第 1 份').click());
  await a.page.getByText('还差 1 份没有下载。').waitFor();
  const second = await a.save(() => a.button('下载第 2 份').click());
  await a.page.getByText('两份都已开始下载。').waitFor();
  assert.match(first.name, /2份中的第1份-个人记录\.json$/);
  assert.match(second.name, /2份中的第2份-片单\.json$/);
  const notes = a.count('notes');
  assert.equal(JSON.parse(first.text).data.notes.length, notes);
  assert.equal(JSON.parse(second.text).data.watchlists.length, 1);
  // One more note makes the first part too large for the web page. Say so at download time.
  add(long);
  await a.button('关闭').click();
  await a.button('下载个人备份').click();
  await a.page
    .getByText(/第 1 份：除截图外的备份内容超过 16 MiB，网页无法恢复/)
    .waitFor({ timeout: 30000 });

  const b = await open(t, 'normal', { width: 390 });
  await b.choose(second.text, second.name);
  await b.panel.getByText(/这份文件只有片单/).waitFor();
  await b.button('核对内容').click();
  await b.button('确认恢复').click();
  await b.panel.getByText('片单恢复完成', { exact: true }).waitFor();
  await b.page.getByText('这是两份备份中的一份，还没有全部恢复').waitFor();
  assert.equal(b.count('notes'), 0);
  await b.flat();
  // Only the personal half is left. It uses the older path and never touches lists.
  const lists = b.lists();
  await b.choose(first.text, first.name);
  await b.page.getByText('这份文件不含片单，你现有的片单不会改变。').waitFor();
  await b.button('预检恢复').click();
  await b.button('确认恢复').click({ timeout: 20000 });
  await b.page.getByText('两份备份都已恢复').waitFor({ timeout: 20000 });
  assert.equal(b.count('notes'), notes);
  assert.deepEqual(b.lists(), lists);
  assert.deepEqual([...a.errors, ...b.errors], []);
});

test('恢复范围不预选，恢复全部一次写入，连点只提交一次，不产生站外任务', async (t) => {
  const a = await open(t);
  await a.choose(a.backup);
  for (const name of [/恢复全部/, /只恢复个人记录/, /只恢复片单/])
    assert.equal(await a.range(name).isChecked(), false);
  assert.equal(await a.button('核对内容').isDisabled(), true);
  await a.panel.getByText('来自当前账号').waitFor();
  await a.range(/恢复全部/).check();
  await a.button('核对内容').click();
  await a.panel.getByText(/将新增笔记 1 篇、追番 1 部/).waitFor();
  await a.panel.getByText('将新建 2 张。').waitFor();
  await a.panel.getByText(/本次恢复只写入团子手记，不向 Bangumi 同步/).waitFor();
  await a.panel.getByText(/之前已看的同类章节也会一起同步/).waitFor();
  assert.equal(a.count('notes') + a.count('watchlists'), 0);
  await a.button('确认恢复').dblclick();
  await a.panel.getByText('恢复完成', { exact: true }).waitFor();
  assert.equal(a.confirms().length, 1);
  assert.deepEqual(a.lists(), ['待看:2', '空片单:0']);
  assert.equal(a.count('notes'), 1);
  for (const table of ['bangumi_writes', 'bangumi_collection_jobs', 'restore_sync'])
    assert.equal(a.count(table), 0);
  // The new lists are visible at once.
  await a.panel.getByRole('link', { name: '去看片单' }).click();
  await a.page.getByText('空片单').first().waitFor();
  assert.deepEqual(a.errors, []);
});

test('只恢复个人记录时片单不变，只恢复片单时不上传个人记录', async (t) => {
  const a = await open(t);
  await a.choose(a.backup);
  await a.range(/只恢复个人记录/).check();
  await a.button('核对内容').click();
  await a.button('确认恢复').click();
  await a.panel.getByText('没有恢复片单，现有片单没有改变。').waitFor();
  assert.deepEqual([a.count('notes'), a.count('watchlists')], [1, 0]);

  const b = await open(t);
  await b.choose(b.backup);
  await b.range(/只恢复片单/).check();
  await b.button('核对内容').click();
  await b.panel.getByText(/只恢复片单，不改动追番、笔记和评分/).waitFor();
  await b.button('确认恢复').click();
  await b.panel.getByText('片单恢复完成', { exact: true }).waitFor();
  assert.deepEqual([b.count('notes'), b.count('collections')], [0, 0]);
  assert.equal(b.count('watchlists'), 2);
  assert.ok(!JSON.stringify(b.sent).includes('合成笔记'));
});

test('同名片单不预选、不覆盖，另存的名称重复时不能提交', async (t) => {
  const a = await open(t, 'conflict', { width: 390 });
  await a.choose(a.backup);
  await a.range(/只恢复片单/).check();
  await a.button('核对内容').click();
  await a.panel.getByText('站内已有同名片单，内容不一样。').waitFor();
  const keep = a.panel.getByRole('radio', { name: /保留现有/ }),
    copy = a.panel.getByRole('radio', { name: /另存一张/ });
  assert.deepEqual([await keep.isChecked(), await copy.isChecked()], [false, false]);
  await a.panel.getByText('还有 1 处没有选择。').waitFor();
  assert.equal(await a.button('确认恢复').isDisabled(), true);
  await copy.check();
  const name = a.panel.getByLabel('新片单的名称');
  assert.equal(await name.inputValue(), '待看 (1)');
  for (const bad of ['待看', ' 空片单 ', '', '长'.repeat(25)]) {
    await name.fill(bad);
    assert.equal(await a.button('确认恢复').isDisabled(), true, bad);
  }
  await a.flat();
  await name.fill('从备份找回');
  await a.button('确认恢复').click();
  await a.panel.getByText('片单：新建 1 张，另存 1 张。').waitFor();
  assert.deepEqual(a.lists(), ['从备份找回:2', '待看:0', '空片单:0']);
  assert.deepEqual(a.errors, []);
});

test('名称在核对后被占用时整笔不写，重新核对后仍记得改过的名称', async (t) => {
  const a = await open(t, 'conflict');
  await a.choose(a.backup);
  await a.range(/恢复全部/).check();
  await a.button('核对内容').click();
  await a.panel.getByRole('radio', { name: /另存一张/ }).check();
  await a.panel.getByLabel('新片单的名称').fill('现有 0');
  a.service.handle(
    { userId: owner },
    { op: 'create', write: true, method: 'POST', path: '/api/me/watchlists', listId: null },
    {
      requestId: (await import('node:crypto')).randomUUIDv7(),
      name: '现有 0',
      mascot: 'momo',
      subjectIds: [],
    },
  );
  await a.button('确认恢复').click();
  await a.panel
    .getByRole('alert')
    .getByText(/没有写入任何内容/)
    .waitFor();
  assert.equal(a.count('notes'), 0);
  await a.button('重新核对').click();
  const copy = a.panel.getByRole('radio', { name: /另存一张/ });
  await copy.waitFor();
  assert.equal(await copy.isChecked(), false);
  await copy.check();
  assert.equal(await a.panel.getByLabel('新片单的名称').inputValue(), '现有 0');
  await a.button('确认恢复').click();
  await a.panel.getByText(/另存的名称和站内片单重复/).waitFor();
  assert.deepEqual([a.count('notes'), a.count('watchlists')], [0, 2]);
});

test('缺少资料的番先列出来，用户同意跳过才继续，结果写明跳过多少', async (t) => {
  const a = await open(t, 'missing', { width: 390 });
  await a.choose(a.backup);
  await a.range(/恢复全部/).check();
  await a.button('核对内容').click();
  await a.panel.getByText('有 1 部番因资料缺失或访问受限，暂时无法加入片单。').waitFor();
  await a.panel.getByText('合成动画 303').waitFor();
  assert.equal(await a.button('确认恢复').count(), 0);
  assert.equal(a.sent.filter((r) => r.body.skipMissing).length, 0);
  await a.flat();
  await a.button('跳过这 1 部，继续核对').click();
  await a.panel.getByText('将跳过 1 部番，共 1 处收录。').waitFor();
  assert.deepEqual(a.sent.at(-1).body.skipMissing, [303]);
  await a.button('确认恢复').click();
  await a.panel.getByText(/跳过了 1 部番，共 1 处收录/).waitFor();
  assert.deepEqual(a.lists(), ['待看:1', '空片单:0']);
});

test('核对过期、内容有变化、超出数量上限时不写入，并说明下一步', async (t) => {
  const a = await open(t);
  await a.page.clock.install();
  await a.choose(a.backup);
  await a.range(/恢复全部/).check();
  await a.button('核对内容').click();
  await a.button('确认恢复').waitFor();
  await a.page.clock.fastForward(15 * 60_000 + 1000);
  await a.panel.getByText(/核对已经超过 15 分钟，没有写入任何内容/).waitFor();
  assert.equal(await a.button('确认恢复').count(), 0);
  assert.equal(a.confirms().length, 0);

  const b = await open(t);
  await b.choose(b.backup);
  await b.range(/恢复全部/).check();
  await b.button('核对内容').click();
  await b.button('确认恢复').waitFor();
  const { id } = b.db.prepare('SELECT id FROM subjects WHERE bangumi_id=301').get();
  createNote(b.db, owner, { subjectId: id, scope: 'overall', body: '核对之后写的' });
  await b.button('确认恢复').click();
  await b.panel.getByText(/核对之后站内内容有变化/).waitFor();
  assert.deepEqual([b.count('notes'), b.count('watchlists')], [1, 0]);

  const c = await open(t, 'capacity');
  await c.choose(c.backup);
  await c.range(/恢复全部/).check();
  await c.button('核对内容').click();
  await c.button('确认恢复').click();
  await c.panel.getByText(/会超过片单的数量上限/).waitFor();
  assert.deepEqual([c.count('notes'), c.count('watchlists')], [0, 99]);
  // The range is never changed for the user.
  assert.equal(await c.range(/恢复全部/).isChecked(), true);
});

test('没收到结果时不说成功或失败，核对后确认已恢复，没有重复写入', async (t) => {
  const a = await open(t);
  await a.choose(a.backup);
  await a.range(/恢复全部/).check();
  await a.button('核对内容').click();
  await a.button('确认恢复').waitFor();
  await a.page.route('**/api/me/backup/restore', async (r) => {
    await r.fetch();
    await r.abort();
  });
  await a.page.route('**/api/me/watchlists/receipts', (r) => r.abort());
  await a.button('确认恢复').click();
  await a.panel.getByText('还没确认恢复是否成功。').waitFor({ timeout: 20000 });
  assert.equal(await a.panel.getByText('恢复完成', { exact: true }).count(), 0);
  assert.equal(await a.page.getByLabel('选择备份文件').isDisabled(), false);
  await a.button('核对结果').click();
  await a.panel.getByText(/仍然没有查到结果/).waitFor();
  await a.page.unroute('**/api/me/watchlists/receipts');
  await a.button('核对结果').click();
  await a.panel.getByText('恢复完成', { exact: true }).waitFor();
  assert.equal(a.confirms().length, 1);
  assert.deepEqual([a.count('notes'), a.count('watchlists')], [1, 2]);
});

test('提交途中离开设置页，结果在别的页面也会告知', async (t) => {
  const a = await open(t);
  await a.choose(a.backup);
  await a.range(/恢复全部/).check();
  await a.button('核对内容').click();
  await a.button('确认恢复').waitFor();
  const hold = Promise.withResolvers(),
    seen = Promise.withResolvers();
  await a.page.route('**/api/me/backup/restore', async (r) => {
    seen.resolve();
    await hold.promise;
    await r.continue();
  });
  await a.button('确认恢复').click();
  await seen.promise;
  await a.page.goto(a.origin + '/#/library');
  await a.page.getByRole('navigation', { name: '我的追番内容' }).waitFor();
  hold.resolve();
  await a.page.getByText('备份已恢复完成。').waitFor();
  assert.deepEqual([a.count('notes'), a.count('watchlists')], [1, 2]);
});

test('日常同步没完成的番只能保留现有收藏，暂停时说明怎么处理', async (t) => {
  for (const [scenario, text] of [
    ['pending', /这部番有待完成的日常同步/],
    ['paused', /这部番的已看同步已暂停/],
  ]) {
    const a = await open(t, scenario, { width: 390 });
    await a.choose(a.backup);
    await a.range(/只恢复个人记录/).check();
    await a.button('核对内容').click();
    await a.panel.getByText(text).waitFor();
    assert.equal(await a.panel.getByRole('radio', { name: /使用备份/ }).isDisabled(), true);
    assert.equal(await a.button('确认恢复').isDisabled(), true);
    await a.panel.getByRole('radio', { name: /保留现有/ }).check();
    await a.button('确认恢复').click();
    await a.panel.getByText('个人记录恢复完成', { exact: true }).waitFor();
    assert.equal(a.db.prepare('SELECT status FROM collections').get().status, 'doing');
    assert.equal(a.count('bangumi_watched_retries'), 1);
    await a.flat();
  }
});

test('片单关闭时只能选个人记录，范围不会被自动改掉', async (t) => {
  const a = await open(t, 'off');
  await a.choose(a.backup);
  assert.equal(await a.range(/恢复全部/).isDisabled(), true);
  assert.equal(await a.range(/只恢复片单/).isDisabled(), true);
  assert.equal(await a.range(/只恢复个人记录/).isChecked(), false);
  assert.equal(await a.button('核对内容').isDisabled(), true);
  await a.range(/只恢复个人记录/).check();
  await a.button('核对内容').click();
  await a.button('确认恢复').click();
  await a.panel.getByText('个人记录恢复完成', { exact: true }).waitFor();
  await a.button('完成').click();
  await a.choose(a.archive);
  await a.panel.getByText(/片单暂时不能恢复，请保留文件。/).waitFor();
  assert.equal(await a.button('核对内容').isDisabled(), true);
});

test('别的账号的备份要先确认恢复到哪个账号，覆盖现有内容前再问一次', async (t) => {
  const a = await open(t);
  const other = structuredClone(a.backup);
  const rename = (v) =>
    JSON.parse(JSON.stringify(v).replaceAll('"' + owner + '"', '"someone-else"'));
  await a.choose(rename(other));
  await a.panel.getByText(/备份于.*来自另一个账号/).waitFor();
  await a.panel.getByText(/恢复到 这台设备上的记录/).waitFor();
  await a.range(/恢复全部/).check();
  assert.equal(await a.button('核对内容').isDisabled(), true);
  await a.panel.getByRole('checkbox', { name: /来自另一个账号，我确认/ }).check();
  await a.button('核对内容').click();
  await a.button('确认恢复').click();
  await a.panel.getByText('恢复完成', { exact: true }).waitFor();
  assert.deepEqual(
    a.db
      .prepare('SELECT DISTINCT user_id FROM notes UNION SELECT user_id FROM watchlists')
      .all()
      .map((r) => r.user_id),
    [owner],
  );
  await a.button('完成').click();
  const mine = structuredClone(a.backup);
  mine.data.collections[0].status = 'done';
  await a.choose(mine);
  await a.range(/只恢复个人记录/).check();
  await a.button('核对内容').click();
  await a.panel
    .getByRole('radio', { name: /使用备份/ })
    .first()
    .waitFor();
  if (await a.button('全部使用备份').count()) await a.button('全部使用备份').click();
  else await a.panel.getByRole('radio', { name: /使用备份/ }).check();
  await a.button('确认恢复并覆盖', false).click();
  const dialog = a.page.getByRole('dialog', { name: '覆盖现有内容？' });
  await dialog.getByRole('button', { name: '再看看' }).click();
  assert.equal(a.db.prepare('SELECT status FROM collections').get().status, 'wish');
  await a.button('确认恢复并覆盖', false).click();
  await dialog.getByRole('button', { name: '覆盖并恢复' }).click();
  await a.panel.getByText('个人记录恢复完成', { exact: true }).waitFor();
  assert.equal(a.db.prepare('SELECT status FROM collections').get().status, 'done');
});

test('旧版备份照常恢复，不动片单。损坏的文件说明原因，不进入下一步', async (t) => {
  const a = await open(t, 'conflict');
  const v2 = exportPersonal(v3Fixture('normal').db, owner);
  const before = a.lists();
  await a.choose({
    ...v2,
    data: {
      ...a.backup.data,
      watchlists: undefined,
      subjects: a.backup.data.subjects.filter((s) => s.bangumi_id === 301),
    },
  });
  await a.button('预检恢复').click();
  await a.button('确认恢复').click();
  await a.page.getByText(/仅写入团子手记，未向 Bangumi 同步/).waitFor();
  assert.equal(a.count('notes'), 1);
  assert.deepEqual(a.lists(), before);
  const broken = structuredClone(a.backup);
  broken.data.watchlists[0].subjectIds.push('missing-key');
  for (const value of ['{"format":', broken, { ...a.backup, version: 9 }]) {
    await a.choose(value);
    await a.page.getByRole('alert').first().waitFor();
    assert.equal(await a.panel.count(), 0);
  }
  assert.deepEqual(a.errors, []);
});

test('只用键盘走完恢复，换步骤后焦点跟着走，手机上看得到下一步', async (t) => {
  const a = await open(t, 'conflict', { width: 390 });
  const active = () => a.page.evaluate(() => document.activeElement.getAttribute('aria-label'));
  const key = (k) => a.page.keyboard.press(k);
  // Tab until the wanted control is focused. A lost focus would start over at the page header.
  const reach = async (match, limit = 8) => {
    for (let i = 0; i < limit; i++) {
      await key('Tab');
      const text = await a.page.evaluate(() => {
        const e = document.activeElement;
        return (e.closest('label') ?? e).textContent;
      });
      if (match.test(text)) return;
    }
    assert.fail('not reachable by keyboard: ' + match);
  };
  const top = async () => (await a.panel.boundingBox()).y;
  await a.choose(a.backup);
  await a.panel.waitFor();
  assert.equal(await active(), '恢复备份');
  assert.ok((await top()) > 60 && (await top()) < 200, 'the panel is below the header');
  await reach(/恢复全部|只恢复/);
  await key('Space');
  assert.equal(await a.range(/恢复全部/).isChecked(), true);
  await reach(/核对内容/);
  await key('Enter');
  await a.panel.getByText('还有 1 处没有选择。').waitFor();
  assert.equal(await active(), '恢复备份');
  assert.ok((await top()) > 60, 'the panel is not hidden behind the header');
  await reach(/保留现有/);
  await key('Space');
  await reach(/确认恢复/);
  await key('Enter');
  await a.panel.getByText('片单：新建 1 张，保留现有 1 张。').waitFor();
  assert.equal(await active(), '恢复备份');
  assert.deepEqual(a.lists(), ['待看:0', '空片单:0']);
});

test('自动备份是否含片单以服务端核验结果为准，旧服务没有说明时不当作包含', async (t) => {
  const a = await open(t);
  let extra = {};
  await a.page.route('**/api/me/backup/status', (r) =>
    r.fulfill({
      json: {
        enabled: true,
        file: 'D:/backup/paper-screen-personal.json',
        lastSuccess: '2026-12-20T00:00:00.000Z',
        error: null,
        ...extra,
      },
    }),
  );
  for (const [fields, text] of [
    [{}, /还不能确认自动备份是否包含片单/],
    [{ includesWatchlists: null }, /还不能确认自动备份是否包含片单/],
    [{ includesWatchlists: false, split: false }, /上次自动备份里没有片单/],
    [{ includesWatchlists: true, split: false }, /^已包含片单。$/],
    [{ includesWatchlists: true, split: true }, /恢复前需要先拆开/],
  ]) {
    extra = fields;
    await a.page.reload();
    await a.page.getByText(text).waitFor();
  }
  // The packed file is not a complete restore on its own.
  await a.choose({ format: 'paper-screen-split', version: 1 });
  await a.page
    .getByText(/需要先拆开，再分别恢复/)
    .last()
    .waitFor();
  assert.equal(await a.panel.count(), 0);
});

test('受限作品只显示编号，用户同意后跳过片单关联并保留手记', async (t) => {
  const a = await open(t);
  a.db.exec('UPDATE subjects SET nsfw=1 WHERE bangumi_id=303');
  await a.choose(a.backup);
  await a.range(/恢复全部/).check();
  await a.button('核对内容').click();
  await a.panel.getByText('名称未提供（Bangumi 编号 303）').waitFor();
  assert.equal(await a.panel.getByText(/合成动画 303/).count(), 0);
  assert.equal(await a.button('确认恢复').count(), 0);
  assert.equal(a.count('notes') + a.count('watchlists'), 0);
  await a.button('跳过这 1 部，继续核对').click();
  await a.button('确认恢复').click();
  await a.panel.getByText(/跳过了 1 部番，共 1 处收录/).waitFor();
  assert.deepEqual(a.lists(), ['待看:1', '空片单:0']);
  assert.equal(a.count('notes'), 1);
  assert.equal(a.confirms().length, 1);
  assert.deepEqual(a.confirms()[0].body.skipMissing, [303]);
  await a.flat();
});
