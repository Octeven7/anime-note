import test from 'node:test';
import assert from 'node:assert/strict';
import {
  suite,
  LINK,
  PREVIEW,
  APPLY,
  button,
  field,
  source,
  gate,
  stock,
  collected,
} from './bangumi-lab.mjs';

const { start } = suite();

/* 导入流程 */

test('BGM-P0 来源写错时就地提示、不发请求，写对的几种都能预览', async (t) => {
  const lab = await start(t);
  const { page, count, calls } = lab;
  stock(lab.db, [201]);
  lab.site.items = [collected(201)];
  await lab.signIn('input_user');
  await lab.open('#/settings?section=bangumi-import');
  await page.waitForFunction(() => document.activeElement?.matches('.bgm-form input'));
  await page.keyboard.press('Enter');
  await page.getByText('先填 Bangumi 个人主页链接').waitFor();
  for (const [value, text] of [
    ['团子大家族', '不能使用昵称'],
    ['https://bgm.tv/subject/400602', '番剧页面'],
    ['https://bgm.tv/anime/list/sai/collect', '收藏列表的链接'],
  ]) {
    await field(page).fill(value);
    await page.getByText(text).waitFor();
    await button(page, '预览收藏').click();
    assert.equal(await field(page).inputValue(), value);
    assert.equal(await field(page).getAttribute('aria-invalid'), 'true');
    assert.equal(await field(page).evaluate((el) => el === document.activeElement), true);
  }
  assert.equal(count(PREVIEW), 0);
  for (const value of [
    '12345',
    'example_user',
    '@example_user',
    'https://bangumi.tv/user/a_b/?x=1',
  ]) {
    await field(page).fill(' ' + value + ' ');
    await page.keyboard.press('Enter');
    await button(page, '确认导入').waitFor();
    assert.deepEqual(calls.at(-1).body, { username: value });
  }
  assert.equal(count(PREVIEW), 4);
  assert.equal(count(APPLY), 0);
});

test('BGM-P0 超时、断开和外站异常后保留输入，由用户重新预览', async (t) => {
  const lab = await start(t);
  const { page, count } = lab;
  stock(lab.db, [201]);
  lab.site.items = [collected(201)];
  await lab.signIn('retry_reader');
  await lab.open();
  await field(page).fill('momo_test');
  const replies = [
    [504, 'BGM_READ_TIMEOUT', '没能及时读完'],
    [502, 'BGM_READ_NETWORK', '连不上 Bangumi'],
    [502, 'BGM_READ_UPSTREAM', '暂时没有返回收藏'],
    [502, 'BGM_PAGE_MISSING', '读到一半中断了'],
    [502, undefined, '没有读完收藏'],
    [409, undefined, '读取时有变化'],
    [409, 'IMPORT_BUSY', '还没结束'],
  ];
  let sent = 0;
  for (const [status, code, text] of replies) {
    await page.unroute('**' + PREVIEW);
    await page.route('**' + PREVIEW, (route) =>
      route.fulfill({ status, json: { error: 'private-upstream 502', code } }),
    );
    await button(page, sent ? '重新预览' : '预览收藏').click();
    sent++;
    await page.getByRole('alert').filter({ hasText: text }).waitFor();
    assert.equal(await field(page).inputValue(), 'momo_test');
    assert.equal(await source(page, /公开收藏/).isChecked(), true);
    assert.equal(await button(page, '确认导入').count(), 0, '不能确认不完整的结果');
    assert.doesNotMatch(await page.locator('main').innerText(), /private|BGM_|IMPORT_|\b50\d\b/);
    await page.waitForTimeout(60);
    assert.equal(count(PREVIEW), sent, '不自动重发');
  }
  await page.unroute('**' + PREVIEW);
  await button(page, '重新预览').click();
  await button(page, '确认导入').waitFor();
});

test('BGM-P0 找不到用户时提示在输入框旁，限流时按服务端给的时间等待', async (t) => {
  const lab = await start(t);
  const { page, count } = lab;
  await lab.signIn('limit_user');
  await lab.open();
  const answer = async (status, json, headers = {}) => {
    await page.unroute('**' + PREVIEW);
    await page.route('**' + PREVIEW, (route) => route.fulfill({ status, json, headers }));
  };
  await answer(422, { error: 'x', code: 'BGM_USER_MISSING' });
  await field(page).fill('nobody');
  await button(page, '预览收藏').click();
  await page.locator('.bgm-field-error', { hasText: '没有找到这个 Bangumi 用户' }).waitFor();
  await page.waitForFunction(() => document.activeElement?.matches('.bgm-form input'));
  await answer(429, { error: 'x', code: 'BGM_THROTTLED' }, { 'Retry-After': '2' });
  await button(page, '预览收藏').click();
  await page.getByText('Bangumi 暂时限制了读取').waitFor();
  const wait = page.getByRole('button', { name: /秒后可以重新预览/ });
  assert.equal(await wait.isDisabled(), true);
  await field(page).press('Enter');
  assert.equal(count(PREVIEW), 2, '等待时间内回车也不发');
  await button(page, '重新预览').waitFor();
  assert.equal(await button(page, '重新预览').isEnabled(), true);
});

test('BGM-P0 读得慢时有提示，期间不能重复提交', async (t) => {
  const lab = await start(t);
  const { page, count, site } = lab;
  stock(lab.db, [201]);
  site.items = [collected(201)];
  const slow = gate();
  site.gate = slow.wait;
  await lab.signIn('slow_user');
  await page.clock.install();
  await lab.open();
  await field(page).fill('momo_test');
  await field(page).press('Enter');
  await page.getByText('正在读取 Bangumi 收藏，收藏较多时可能需要一些时间').waitFor();
  assert.equal(await button(page, '正在读取收藏…').isDisabled(), true);
  assert.equal(await source(page, /我的全部收藏/).isDisabled(), true);
  await page.clock.fastForward(35_000);
  await page.getByText('仍在读取收藏，请稍候').waitFor();
  assert.doesNotMatch(await page.locator('#bangumi-import').innerText(), /\d+ ?[%页秒]/);
  assert.equal(count(PREVIEW), 1);
  slow.release();
  await button(page, '确认导入').waitFor();
  assert.equal(count(PREVIEW), 1);
});

test('BGM-P0 查不到绑定状态时公开收藏照常导入，重试后恢复', async (t) => {
  const lab = await start(t);
  const { page } = lab;
  stock(lab.db, [201]);
  lab.site.items = [collected(201)];
  await lab.signIn('offline_user');
  await page.route('**' + LINK, (route) => route.abort());
  await lab.open('#/settings?bangumi=connected');
  await page.getByText('暂时查不到绑定状态').waitFor();
  assert.equal(await page.getByText('已绑定').count(), 0);
  await field(page).fill('momo_test');
  await button(page, '预览收藏').click();
  await button(page, '确认导入').waitFor();
  await page.unroute('**' + LINK);
  await button(page, '重试').click();
  await page.getByText('还没有绑定').waitFor();
  assert.equal(await button(page, '确认导入').count(), 1, '公开预览不受影响');
});

test('BGM-P0 本机模式只有公开收藏，仍可预览和导入', async (t) => {
  const lab = await start(t, false);
  const { page, db } = lab;
  stock(db, [201]);
  lab.site.items = [collected(201)];
  await lab.open();
  await page.getByText('本机模式不能绑定 Bangumi 账号').waitFor();
  assert.equal(await page.getByRole('radio').count(), 0);
  await field(page).fill('12345');
  await field(page).press('Enter');
  await button(page, '确认导入').click();
  await page.getByText('导入完成，更新了 1 部作品').waitFor();
  assert.equal(db.prepare('SELECT count(*) n FROM collections').get().n, 1);
});
