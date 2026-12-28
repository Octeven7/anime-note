import test from 'node:test';
import assert from 'node:assert/strict';
import {
  suite,
  PREVIEW,
  APPLY,
  button,
  field,
  source,
  shelf,
  gate,
  stock,
  collected,
} from './bangumi-lab.mjs';

const { start, boundOpen } = suite();

test('BGM-P0 解绑后原账号的入口和预览马上消失，不再请求私密收藏', async (t) => {
  const { page, count, site } = await boundOpen(t);
  await page.getByRole('button', { name: /预览(我的收藏|已绑定账号)/ }).click();
  await button(page, '确认导入').waitFor();
  const reads = site.privateReads;
  await button(page, '解除绑定').click();
  await page.getByText('还没有绑定').waitFor();
  assert.equal(await button(page, '确认导入').count(), 0, '旧预览不能再提交');
  assert.equal(await page.getByRole('button', { name: /预览(我的收藏|已绑定账号)/ }).count(), 0);
  assert.equal(await page.getByText('@momo_test').count(), 0);
  assert.equal(site.privateReads, reads);
  assert.equal(count(PREVIEW), 1);
  await field(page).waitFor();
});

test('BGM-P0 预览途中解绑，迟到的私密收藏不能恢复', async (t) => {
  const { page, site, db, user } = await boundOpen(t);
  const slow = gate();
  site.gate = slow.wait;
  await button(page, '预览我的收藏').click();
  await button(page, '正在读取收藏…').waitFor();
  await button(page, '解除绑定').click();
  await page.getByText('还没有绑定').waitFor();
  slow.release();
  await page.waitForTimeout(300);
  assert.equal(await button(page, '确认导入').count(), 0);
  assert.equal(await page.getByRole('alert').count(), 0);
  assert.equal(shelf(db, user), 0);
});

test('BGM-P0 别处解绑后再预览，留在账号来源并给出绑定入口，不改读公开收藏', async (t) => {
  const { page, db, site, calls } = await boundOpen(t);
  db.prepare('DELETE FROM bangumi_connections').run();
  await button(page, '预览我的收藏').click();
  await page.getByText('现在没有绑定 Bangumi 账号').waitFor();
  await button(page, '绑定 Bangumi').waitFor();
  assert.equal(await source(page, /我的全部收藏/).isChecked(), true);
  assert.equal(await button(page, '预览我的收藏').count(), 0);
  assert.equal(site.publicReads, 0);
  assert.deepEqual(
    calls.filter((x) => x.path === PREVIEW).map((x) => x.body),
    [{ authorized: true }],
  );
});

test('BGM-P0 预览途中切换站内账号，不显示前一个账号的内容', async (t) => {
  const { page, site, signIn } = await boundOpen(t);
  const slow = gate();
  site.gate = slow.wait;
  await button(page, '预览我的收藏').click();
  await button(page, '正在读取收藏…').waitFor();
  await signIn('other_user');
  await page.evaluate(() => dispatchEvent(new Event('focus')));
  await page.getByText('还没有绑定').waitFor();
  slow.release();
  await page.waitForTimeout(300);
  assert.equal(await page.getByText('momo_test').count(), 0);
  assert.equal(await button(page, '确认导入').count(), 0);
  assert.equal(await field(page).inputValue(), '');
});

test('BGM-P0 授权失效时引导重新授权，切换来源会清掉旧预览', async (t) => {
  const { page, db } = await boundOpen(t);
  await button(page, '预览我的收藏').click();
  await button(page, '确认导入').waitFor();
  await source(page, /公开收藏/).check();
  assert.equal(await button(page, '确认导入').count(), 0);
  await source(page, /我的全部收藏/).check();
  assert.equal(await button(page, '确认导入').count(), 0);
  await page.route('**' + PREVIEW, (route) =>
    route.fulfill({ status: 401, json: { error: 'Bangumi 授权已过期' } }),
  );
  await button(page, '预览我的收藏').click();
  await page.getByText('Bangumi 授权已经失效').waitFor();
  assert.equal(await button(page, '重新授权').count(), 1);
  assert.equal(db.prepare('SELECT count(*) n FROM bangumi_connections').get().n, 1, '不擅自解绑');
});

test('BGM-P0 确认结果未知时不说没写入，不自动重发，重新预览能核对', async (t) => {
  const { page, db, user, count } = await boundOpen(t);
  await button(page, '预览我的收藏').click();
  // 服务端已经写完，只是回应丢了。
  await page.route('**' + APPLY, async (route) => {
    await route.fetch();
    await route.abort();
  });
  await button(page, '确认导入').click();
  await page.getByText('还不能确认这次导入有没有完成').waitFor();
  assert.equal(await button(page, '确认导入').count(), 0, '原预览不能再提交一次');
  await page.waitForTimeout(200);
  assert.equal(count(APPLY), 1);
  assert.equal(shelf(db, user), 2);
  const ratings = db.prepare('SELECT count(*) n FROM overall_ratings').get().n;
  await button(page, '重新预览').click();
  await page.getByText('2 部已经一样').waitFor();
  assert.equal(count(APPLY), 1);
  assert.equal(db.prepare('SELECT count(*) n FROM overall_ratings').get().n, ratings);
});

test('BGM-P0 预览过期后要重新预览，别的导入占用时保留预览', async (t) => {
  const { page, count } = await boundOpen(t);
  await button(page, '预览我的收藏').click();
  const answer = async (status, code) => {
    await page.unroute('**' + APPLY);
    await page.route('**' + APPLY, (route) =>
      route.fulfill({ status, json: { error: 'x', code } }),
    );
  };
  await answer(409, 'IMPORT_BUSY');
  await button(page, '确认导入').click();
  await page.getByText('另一项导入还没结束').waitFor();
  assert.equal(await button(page, '确认导入').isEnabled(), true);
  await answer(409, 'IMPORT_PREVIEW_STALE');
  await button(page, '确认导入').click();
  await page.getByText('预览已经过期，或本地记录有变化').waitFor();
  assert.equal(await button(page, '确认导入').count(), 0);
  assert.equal(count(APPLY), 2);
});

test('BGM-P0 没有收藏时给出换来源的入口', async (t) => {
  const { page, site } = await boundOpen(t);
  site.items = [];
  await button(page, '预览我的收藏').click();
  await page.getByText('没有可以导入的动画收藏').waitFor();
  assert.equal(await button(page, '确认导入').count(), 0);
  await button(page, '改用公开收藏').click();
  await field(page).waitFor();
});

test('BGM-P0 大量收藏分页读取，冲突和待补录可以筛选翻页', async (t) => {
  const ids = Array.from({ length: 120 }, (_, i) => 1001 + i);
  const { page, db, user, site } = await boundOpen(t, ids);
  site.privateItems = [collected(5001, { private: true, subject: { name: '本站没有的作品' } })];
  const [first] = stock(db, [1001]);
  db.prepare('INSERT INTO collections(user_id,subject_id,status,updated_at) VALUES(?,?,?,?)').run(
    user,
    first,
    'done',
    new Date().toISOString(),
  );
  await button(page, '预览我的收藏').click();
  await page.getByText('@momo_test 的 121 部收藏').waitFor();
  assert.equal(site.privateReads, 3);
  await page.getByText('第 1 / 9 页').waitFor();
  await button(page, '下一页').click();
  await page.getByText('第 2 / 9 页').waitFor();
  await page.getByLabel('逐部查看').selectOption('conflict');
  assert.equal(await page.locator('.bangumi-import-row').count(), 1);
  await page.getByLabel('逐部查看').selectOption('unavailable');
  await page.getByText('本站没有的作品').waitFor();
});

test('BGM-P0 覆盖选择、精确进度和失败作品重试保持原样', async (t) => {
  const { page, db, user, site, calls } = await boundOpen(t);
  const [first] = stock(db, [201]);
  db.prepare('INSERT INTO collections(user_id,subject_id,status,updated_at) VALUES(?,?,?,?)').run(
    user,
    first,
    'done',
    new Date().toISOString(),
  );
  site.episodeFailures.add(202);
  await button(page, '预览我的收藏').click();
  const cover = page.getByLabel('用 Bangumi 的追番状态数据覆盖团子手记数据');
  assert.equal(await cover.isChecked(), false, '默认保留本地');
  assert.equal(await page.getByLabel('导入每一集的精确进度').isChecked(), true);
  await cover.check();
  await button(page, '确认导入').click();
  await page.getByText('1 部作品的精确进度暂未读取').click();
  const status = db.prepare('SELECT status FROM collections WHERE user_id=? AND subject_id=?');
  assert.equal(status.get(user, first).status, 'doing');
  const sent = calls.filter((x) => x.path === APPLY).at(-1).body;
  assert.deepEqual(sent.overwrite, { collection: true });
  assert.equal(sent.exact, true);
  site.episodeFailures.clear();
  await button(page, '重新预览并重试这批进度').click();
  await page.getByText('这次只读取已选的 1 部作品进度').waitFor();
  await button(page, '确认导入').click();
  await page.getByText('导入完成').waitFor();
  assert.deepEqual(calls.filter((x) => x.path === APPLY).at(-1).body.episodeSubjects, [202]);
  assert.equal(db.prepare('SELECT count(*) n FROM episode_progress WHERE watched=1').get().n, 2);
});

test('BGM-P0 公开收藏的推算进度默认不勾选，勾选后才写入', async (t) => {
  const lab = await start(t);
  const { page, db } = lab;
  stock(db, [201]);
  lab.site.items = [collected(201)];
  const user = await lab.signIn('guess_user');
  await lab.open();
  await field(page).fill('momo_test');
  await field(page).press('Enter');
  const guess = page.getByLabel(/标记前几集正篇/);
  assert.equal(await guess.isChecked(), false);
  await guess.check();
  await button(page, '确认导入').click();
  await page.getByText('1 集推算进度').waitFor();
  assert.equal(shelf(db, user), 1);
  await page.getByRole('link', { name: '去书架看看' }).click();
  await page.waitForURL('**/#/library');
});

test('BGM-P0 同步开关默认关闭，逐个开关只改自己那一项', async (t) => {
  const { page, calls } = await boundOpen(t);
  await page.getByText('把记录同步到 Bangumi').click();
  const switches = page.locator('.bgm-sync').getByRole('switch');
  assert.equal(await switches.count(), 3);
  for (let i = 0; i < 3; i++)
    assert.equal(await switches.nth(i).getAttribute('aria-checked'), 'false');
  await page.getByRole('switch', { name: '打分时，同步 Bangumi 当前评分' }).click();
  await page.getByText('已打开：评分').waitFor();
  assert.deepEqual(calls.at(-1).body, { syncRating: true });
  await page.getByText('重新授权会关掉已打开的同步').waitFor();
});
