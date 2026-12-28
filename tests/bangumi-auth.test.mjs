import test from 'node:test';
import assert from 'node:assert/strict';
import { createAdminAccount } from '../server/auth.mjs';
import {
  suite,
  PREVIEW,
  APPLY,
  CONNECT,
  LINK,
  button,
  field,
  shelf,
  gate,
  stock,
  collected,
} from './bangumi-lab.mjs';

const { start, bound } = suite();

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
