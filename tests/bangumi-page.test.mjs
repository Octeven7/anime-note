import test from 'node:test';
import assert from 'node:assert/strict';
import { createAdminAccount } from '../server/auth.mjs';
import {
  suite,
  LINK,
  PREVIEW,
  APPLY,
  CONNECT,
  button,
  field,
  source,
  shelf,
  gate,
  stock,
  collected,
} from './bangumi-lab.mjs';

const { start, bound, boundOpen } = suite();

/* 授权流程 */

test('BGM-P0 连点和连按回车只发一次授权，跳转后保持等待，回站后由用户点预览', async (t) => {
  const lab = await start(t);
  const { page, db, count, calls } = lab;
  stock(db, [201]);
  lab.site.items = [collected(201)];
  const user = await lab.signIn('bind_user');
  await lab.open();
  // 授权页迟迟不出来，正是用户会反复点的时候。
  await page.route('https://bgm.tv/**', async (route) => {
    await new Promise((ok) => setTimeout(ok, 700));
    const state = new URL(route.request().url()).searchParams.get('state');
    await route.fulfill({
      contentType: 'text/html',
      body: `<script>location.replace(${JSON.stringify(lab.origin + '/api/integrations/bangumi/oauth/callback?code=synthetic&state=' + state)})</script>`,
    });
  });
  // 跳转挂起时测试工具读不到页面，由页面自己连点、按回车并记下按钮状态，回站后再核对。
  await button(page, '绑定 Bangumi').evaluate((el) => {
    const seen = [];
    const press = () => {
      el.focus();
      el.click();
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      seen.push(el.disabled);
      sessionStorage.setItem('seen', JSON.stringify(seen));
    };
    setTimeout(() => {
      press();
      press();
      press();
      setInterval(press, 50);
    });
  });

  await page
    .getByText(/已绑定 @momo_test/)
    .first()
    .waitFor();
  const seen = JSON.parse(await page.evaluate(() => sessionStorage.getItem('seen')));
  assert.ok(seen.length > 8, '等待期间一直在点');
  assert.ok(seen.slice(3).every(Boolean), '跳转开始后不能提前恢复');
  assert.equal(count(CONNECT), 1);
  await page.getByText('已绑定 @momo_test。接下来预览收藏').waitFor();
  const read = button(page, '预览我的收藏');
  await read.waitFor();
  assert.equal(await read.evaluate((el) => el === document.activeElement), true, '停在下一步上');
  assert.ok(page.url().endsWith('#/settings/bangumi'), '回跳参数已清理，仍在 Bangumi');
  assert.equal(count(PREVIEW) + count(APPLY), 0, '不自动读取或导入');
  assert.equal(shelf(db, user), 0);
  const link = db.prepare('SELECT * FROM bangumi_connections WHERE user_id=?').get(user);
  assert.deepEqual([link.sync_watched, link.sync_rating, link.sync_collection], [0, 0, 0]);
  assert.ok(await page.getByText('都没有打开').isVisible());

  await page.reload();
  await read.waitFor();
  assert.equal(await page.getByText('接下来预览收藏').count(), 0, '提示只出现一次');
  await page.keyboard.press('Tab');
  await read.click();
  await button(page, '确认导入').click();
  await page.getByText('导入完成，更新了 1 部作品').waitFor();
  assert.equal(shelf(db, user), 1);
  assert.deepEqual(calls.find((x) => x.path === PREVIEW).body, { authorized: true });
});

test('BGM-P0 从授权页后退或恢复缓存页面，可以重新授权并沿用同一次请求', async (t) => {
  const lab = await start(t);
  const { page, count } = lab;
  await lab.signIn('back_user');
  const visits = await lab.consent(null);
  await lab.open();
  await button(page, '绑定 Bangumi').click();
  await page.getByText('合成授权页').waitFor();
  await page.goBack();
  await page.waitForFunction(() =>
    [...document.querySelectorAll('button')].some(
      (x) => x.textContent === '绑定 Bangumi' && !x.disabled,
    ),
  );
  await button(page, '绑定 Bangumi').click();
  await page.getByText('合成授权页').waitFor();
  assert.equal(count(CONNECT), 2);
  assert.equal(visits[0], visits[1]);

  // 浏览器原样恢复页面时不会重新加载，用同样的事件核对等待状态能解除。
  await page.goBack();
  await button(page, '绑定 Bangumi').waitFor();
  const hold = gate();
  await page.route('**' + CONNECT, async (route) => {
    await hold.wait;
    await route.abort();
  });
  await button(page, '绑定 Bangumi').click();
  const waiting = button(page, '正在打开 Bangumi…');
  await waiting.waitFor();
  const before = count(LINK, 'GET');
  await page.evaluate(() =>
    dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })),
  );
  await waiting.waitFor({ state: 'detached' });
  assert.equal(await button(page, '绑定 Bangumi').isEnabled(), true);
  await page.waitForTimeout(100);
  assert.ok(count(LINK, 'GET') > before, '恢复后重新查绑定状态');
  hold.release();
});

test('BGM-P0 取消授权后可以重绑或改用公开收藏，刷新不再提示', async (t) => {
  const lab = await start(t);
  const { page } = lab;
  await lab.signIn('deny_user');
  await lab.consent('error=access_denied&error_description=private-text');
  await lab.open();
  await button(page, '绑定 Bangumi').click();
  await page.getByText('你取消了授权').waitFor();
  assert.equal(await button(page, '绑定 Bangumi').count(), 1, '同一操作只出现一次');
  assert.doesNotMatch(await page.locator('main').innerText(), /BGM_|private-text/);
  await button(page, '改用公开收藏').click();
  await page.waitForFunction(() => document.activeElement?.matches('.bgm-form input'));
  assert.equal(await page.getByText('你取消了授权').count(), 0);
  await page.reload();
  await field(page).waitFor();
  assert.equal(await page.getByText('你取消了授权').count(), 0);
  assert.ok(page.url().endsWith('#/settings/bangumi'));
});

test('BGM-P0 过期、交换失败和陌生原因都有出路，不显示代码和地址参数', async (t) => {
  const lab = await start(t);
  const { page } = lab;
  const user = await lab.signIn('fail_user');
  lab.site.exchangeFails = true;
  await lab.open((await lab.bind(user)).slice(1));
  await page.getByText('Bangumi 没有完成授权确认').waitFor();
  assert.equal(await button(page, '绑定 Bangumi').isEnabled(), true);
  // 同一页面里再次收到回跳，也按新的原因显示。
  for (const [reason, text] of [
    ['BGM_AUTH_EXPIRED', '授权页停留太久'],
    ['BGM_AUTH_SESSION', '登录状态变了'],
    ['private-reason%3Cb%3E', '授权没有完成'],
    ['', '授权没有完成'],
  ]) {
    await lab.open('#/settings?bangumi=failed' + (reason && '&reason=' + reason));
    await page.getByText(text).waitFor();
    assert.doesNotMatch(await page.locator('main').innerText(), /BGM_|private-reason/);
    await page.waitForURL('**/#/settings/bangumi');
  }
});

test('BGM-P0 回跳时没有登录，提示登录，登录后直接回到 Bangumi', async (t) => {
  const lab = await start(t);
  const { page } = lab;
  await lab.signIn('late_user');
  await page.context().clearCookies();
  const back = await page
    .context()
    .request.get(lab.origin + '/api/integrations/bangumi/oauth/callback?code=x&state=y', {
      maxRedirects: 0,
    });
  await lab.open(back.headers().location.slice(1));
  await page.getByText('这个浏览器没有登录团子手记').waitFor();
  await page.getByRole('link', { name: '去登录' }).click();
  await page.waitForURL('**/#/login?next=bangumi');
  await page.getByLabel('用户名').fill('late_user');
  await page.getByLabel('密码', { exact: true }).fill(lab.password);
  await page.keyboard.press('Enter');
  await page.waitForURL('**/#/settings/bangumi');
  await field(page).waitFor();
});

test('BGM-P0 一页已绑定，旧标签页的失败回跳不能盖过真实状态', async (t) => {
  const { page, open } = await bound(t);
  await open('#/settings?bangumi=failed&reason=BGM_AUTH_STATE');
  await page.getByText('现在绑定的是 @momo_test').waitFor();
  assert.equal(await page.getByRole('alert').count(), 0);
  assert.equal(await button(page, '预览我的收藏').isEnabled(), true);
});

test('BGM-P0 旧标签页停在失败提示时，别处绑定成功后回来就更新', async (t) => {
  const lab = await start(t);
  const { page } = lab;
  const user = await lab.signIn('two_tabs');
  await lab.open('#/settings?bangumi=failed&reason=BGM_AUTH_STATE');
  await page.getByText('已经失效或用过了').waitFor();
  await lab.bind(user);
  await page.evaluate(() => dispatchEvent(new Event('focus')));
  await button(page, '预览我的收藏').waitFor();
  assert.equal(await page.getByText('已经失效或用过了').count(), 0);
});

test('BGM-P0 页面没有重新加载就收到成功回跳，也先查最新状态', async (t) => {
  const lab = await start(t);
  const { page } = lab;
  const user = await lab.signIn('same_page');
  await lab.open();
  await page.getByText('还没有绑定').waitFor();
  await lab.bind(user);
  await lab.open('#/settings?bangumi=connected');
  await page.getByText('已绑定 @momo_test。接下来预览收藏').waitFor();
  assert.equal(await page.getByRole('alert').count(), 0);
});

test('BGM-P0 伪造成功参数但没有绑定，不显示已绑定', async (t) => {
  const lab = await start(t);
  await lab.signIn('forged_user');
  await lab.open('#/settings?bangumi=connected');
  await lab.page.getByText('没有查到绑定结果').waitFor();
  assert.equal(await lab.page.getByText('已绑定').count(), 0);
  assert.equal(await button(lab.page, '预览我的收藏').count(), 0);
});

test('BGM-P0 授权正在完成时只提供查看状态，不再发起', async (t) => {
  const lab = await start(t);
  const { page, count } = lab;
  const user = await lab.signIn('busy_user');
  await page.route('**' + CONNECT, (route) =>
    route.fulfill({ status: 409, json: { error: '正在完成', code: 'BGM_AUTH_BUSY' } }),
  );
  await lab.open();
  await button(page, '绑定 Bangumi').click();
  await page.getByText('正在完成授权').waitFor();
  assert.equal(await button(page, '绑定 Bangumi').count(), 0);
  assert.equal(count(CONNECT), 1);
  await lab.bind(user);
  await button(page, '查看绑定状态').click();
  await button(page, '预览我的收藏').waitFor();
  assert.equal(await page.getByText('正在完成授权').count(), 0);
});

test('BGM-P0 授权请求失败或地址不对时恢复按钮，不跳走', async (t) => {
  const lab = await start(t);
  const { page } = lab;
  await lab.signIn('retry_user');
  await lab.open();
  for (const reply of [
    (route) => route.abort(),
    (route) => route.fulfill({ json: { url: 'https://bgm.tv.example.com/oauth/authorize' } }),
  ]) {
    await page.unroute('**' + CONNECT);
    await page.route('**' + CONNECT, reply);
    await button(page, '绑定 Bangumi').click();
    await page.getByText('没有打开授权页').waitFor();
    assert.equal(await button(page, '绑定 Bangumi').isEnabled(), true);
    assert.ok(page.url().startsWith(lab.origin));
  }
});

test('BGM-P0 本站没有配置授权时，公开收藏照常可用', async (t) => {
  const lab = await start(t);
  const { page } = lab;
  await lab.signIn('plain_user');
  await page.route('**' + LINK, (route) =>
    route.fulfill({ json: { enabled: false, connection: null } }),
  );
  await lab.open('#/settings?bangumi=failed&reason=BGM_AUTH_CONFIG');
  await page.getByText('本站暂时不能绑定 Bangumi 账号').waitFor();
  assert.equal(await page.getByRole('radio').count(), 0);
  assert.equal(await field(page).isEnabled(), true);
});

/* 管理后台 */

test('BGM-P0 管理员看得到授权统计，旧接口缺字段时写暂无，普通成员看不到', async (t) => {
  const lab = await start(t);
  const { page, db, origin } = lab;
  const member = await lab.signIn('stats_member');
  await lab.bind(member, 'error=access_denied&error_description=private-text');
  await lab.bind(member);
  await lab.open('#/admin');
  await page.getByText('仅管理员可访问').waitFor();
  const denied = await page.context().request.get(origin + '/api/me/admin/dashboard', {
    headers: { 'X-Expected-User-Id': member },
  });
  assert.equal(denied.status(), 403);

  const password = 'synthetic-admin-pass';
  await createAdminAccount(db, { username: 'stats_admin', displayName: '维护者', password });
  await page.context().request.post(origin + '/api/auth/login', {
    headers: { Origin: origin },
    data: { username: 'stats_admin', password },
  });
  await page.reload();
  const card = page.locator('.ops-auth');
  await card.getByText('收到回跳后的绑定成功率 50.0%').waitFor();
  await card.getByText('没完成的原因').click();
  await card.getByText('用户取消授权').waitFor();
  assert.match(await card.innerText(), /不是人数/);
  const log = page.locator('article', { hasText: '操作记录' }).last();
  await log.getByText('绑定成功').first().waitFor();
  assert.doesNotMatch(await page.locator('main').innerText(), /private-text|state=|access_token/);

  await page.route('**/api/me/admin/dashboard?*', async (route) => {
    const response = await route.fetch();
    const { bangumiOAuth: _, ...old } = await response.json();
    await route.fulfill({ response, json: old });
  });
  await page.reload();
  await card.getByText('暂无统计').waitFor();
});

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
