import { describe, test } from 'node:test';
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

// 各用例有自己的服务、内存库和浏览器上下文，在同一个浏览器里并发，不多开浏览器进程。
describe('Bangumi 绑定与导入', { concurrency: 3 }, () => {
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
    assert.deepEqual(calls.find((x) => x.path === PREVIEW).body, {
      authorized: true,
      bindingVersion: await lab.version(),
    });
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
    // 重查完才能再点，trial 会等到可点为止。
    await button(page, '绑定 Bangumi').click({ trial: true });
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

  /* 多台设备：同一站内账号的两个独立登录会话。旧页面的请求都由页面自己发出。 */

  const OTHER = { id: 84, username: 'other_test' };
  const CHANGED = 'Bangumi 绑定信息已变化，请确认当前账号后重新操作';
  const refocus = (page) => page.evaluate(() => dispatchEvent(new Event('focus')));
  const prefs = (db, user) => {
    const row = db.prepare('SELECT * FROM bangumi_connections WHERE user_id=?').get(user);
    return row && [row.bangumi_id, row.sync_watched, row.sync_rating, row.sync_collection];
  };
  const rows = (db) =>
    ['collections', 'overall_ratings', 'episode_progress', 'notes', 'bangumi_private_subjects'].map(
      (name) => db.prepare(`SELECT count(*) n FROM ${name}`).get().n,
    );
  const sent = (lab, path, method = 'POST') =>
    lab.calls.filter((x) => x.path === path && x.method === method).map((x) => x.body);
  /** A 有一部私密收藏，B 有另一部。 */
  async function twoAccounts(t) {
    const lab = await boundOpen(t);
    stock(lab.db, [301, 302]);
    lab.site.shelves = {
      momo_test: [collected(301, { private: true })],
      other_test: [collected(302, { private: true, subject: { name: 'B 的私密作品' } })],
    };
    return lab;
  }

  for (const [action, path, method] of [
    ['sync', LINK, 'PUT'],
    ['unlink', LINK, 'DELETE'],
    ['connect', CONNECT, 'POST'],
    ['preview', PREVIEW, 'POST'],
  ])
    test('BGM-P0 别处换绑后，旧页面的操作停下来重查，不落到新账号：' + action, async (t) => {
      const lab = await twoAccounts(t);
      const { page, db, user, site, phone } = lab;
      const old = await lab.version();
      if (action === 'sync') await page.getByText('把记录同步到 Bangumi').click();
      await phone.bind(OTHER);
      const before = prefs(db, user);
      assert.equal(before[0], 84);
      assert.ok(await page.getByText('已绑定 @momo_test').first().isVisible(), '旧页面还显示 A');
      if (action === 'sync')
        await page.getByRole('switch', { name: '打分时，同步 Bangumi 当前评分' }).click();
      else
        await button(
          page,
          { unlink: '解除绑定', connect: '重新授权', preview: '预览我的收藏' }[action],
        ).click();
      await page.getByText(CHANGED).waitFor();
      await page.getByText('已绑定 @other_test').first().waitFor();
      await page.waitForTimeout(200);
      const bodies = sent(lab, path, method);
      assert.equal(bodies.length, 1, '不自动重发');
      assert.equal(bodies[0].bindingVersion, old, '带的是用户看到的那份版本');
      assert.notEqual(await lab.version(), old);
      assert.deepEqual(prefs(db, user), before, '新账号的绑定和同步没动');
      assert.deepEqual(site.reads, [], '没读任何私密收藏');
      assert.equal(shelf(db, user), 0);
      assert.equal(await page.getByText('momo_test').count(), 0);
      assert.equal(await page.getByRole('alert').count(), 1, '同一件事只提示一次');
      assert.ok(page.url().startsWith(lab.origin));
      // 用户看过 B 再点，才对 B 生效。
      if (action === 'unlink') {
        await button(page, '解除绑定').click();
        await page.getByText('还没有绑定').waitFor();
        assert.equal(prefs(db, user), undefined);
      }
      if (action === 'preview') {
        await button(page, '重新预览').click();
        await page.getByText('@other_test 的 3 部收藏').waitFor();
        assert.deepEqual(site.reads, ['other_test']);
      }
    });

  for (const [name, change] of [
    ['换成 B', (phone) => phone.bind(OTHER)],
    ['解绑后绑回同一个 A', async (phone) => (await phone.unlink(), await phone.bind())],
    ['同一个 A 连续重新授权', (phone) => phone.bind()],
  ])
    test('BGM-P0 预览 A 后别处' + name + '，旧预览不能写入', async (t) => {
      const lab = await twoAccounts(t);
      const { page, db, phone, site } = lab;
      const old = await lab.version();
      await button(page, '预览我的收藏').click();
      await button(page, '确认导入').waitFor();
      await change(phone);
      const before = rows(db);
      await button(page, '确认导入').click();
      await page.getByText('Bangumi 绑定信息已变化，这次没有导入。请确认当前账号').waitFor();
      await page.waitForFunction(
        () => ![...document.querySelectorAll('button')].some((x) => /正在/.test(x.textContent)),
      );
      await page.waitForTimeout(200);
      assert.deepEqual(rows(db), before, '零写入');
      const bodies = sent(lab, APPLY);
      assert.equal(bodies.length, 1);
      assert.equal(bodies[0].bindingVersion, old);
      assert.equal(await button(page, '确认导入').count(), 0);
      assert.equal(sent(lab, PREVIEW).length, 1, '不自动重新读取');
      // 用户重新预览后，用的是新版本，可以正常导入。
      await button(page, '重新预览').click();
      await button(page, '确认导入').click();
      await page.getByText('导入完成').waitFor();
      assert.equal(site.reads.length, 2);
      assert.equal(sent(lab, APPLY)[1].bindingVersion, await lab.version());
      assert.notEqual(await lab.version(), old);
    });

  test('BGM-P0 换绑后回到旧页面，预览、选项和结果一起作废，并说明现在是谁', async (t) => {
    const lab = await twoAccounts(t);
    const { page, phone } = lab;
    await button(page, '预览我的收藏').click();
    await page.getByLabel('用 Bangumi 的逐集状态覆盖冲突的本地进度').check();
    await phone.bind(OTHER);
    await refocus(page);
    await page.getByText('现在绑定的是 @other_test。请确认后重新操作').waitFor();
    assert.equal(await button(page, '确认导入').count(), 0);
    assert.equal(await page.getByText('momo_test').count(), 0);
    assert.equal(sent(lab, PREVIEW).length, 1);
    await button(page, '预览我的收藏').click();
    await page.getByText('B 的私密作品').waitFor();
    assert.equal(
      await page.getByLabel('用 Bangumi 的逐集状态覆盖冲突的本地进度').isChecked(),
      false,
      '不沿用上一个账号的覆盖选择',
    );
    // 导入结果也只属于当时那份绑定。
    await button(page, '确认导入').click();
    await page.getByText('导入完成').waitFor();
    await phone.bind();
    await refocus(page);
    await page.getByText('之前的预览已经作废').waitFor();
    assert.equal(await page.getByText('导入完成').count(), 0);
  });

  test('BGM-P0 操作被拦下后绑定又在别处变化，提示跟着更新，不留上一次的说法', async (t) => {
    const lab = await twoAccounts(t);
    const { page, phone } = lab;
    await phone.bind(OTHER);
    await button(page, '解除绑定').click();
    await page.getByText(CHANGED).waitFor();
    await phone.bind({ id: 42, username: 'momo_test' });
    await refocus(page);
    await page.getByText('现在绑定的是 @momo_test').waitFor();
    assert.equal(await page.getByRole('alert').count(), 0);
    await phone.unlink();
    await button(page, '预览我的收藏').click();
    await page.getByText('现在没有绑定 Bangumi 账号').waitFor();
    await phone.bind(OTHER);
    await refocus(page);
    await button(page, '预览我的收藏').waitFor();
    assert.equal(await page.getByText('现在没有绑定 Bangumi 账号').count(), 0);
  });

  test('BGM-P0 按下时是 A、松开时已换成 B，这一下不会解绑 B', async (t) => {
    const lab = await twoAccounts(t);
    const { page, db, user, phone } = lab;
    await phone.bind(OTHER);
    const box = await button(page, '解除绑定').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await refocus(page);
    await page.getByText('已绑定 @other_test').first().waitFor();
    const now = await button(page, '解除绑定').boundingBox();
    await page.mouse.move(now.x + now.width / 2, now.y + now.height / 2);
    await page.mouse.up();
    await page.waitForTimeout(200);
    assert.equal(sent(lab, LINK, 'DELETE').length, 0);
    assert.equal(prefs(db, user)[0], 84);
  });

  test('BGM-P0 查不到最新绑定时，不能改绑定、读私密收藏或确认旧预览', async (t) => {
    const lab = await twoAccounts(t);
    const { page, db } = lab;
    await page.getByText('把记录同步到 Bangumi').click();
    await button(page, '预览我的收藏').click();
    await button(page, '确认导入').waitFor();
    const old = await lab.version();
    await page.route('**' + LINK, (route) => route.abort());
    await refocus(page);
    await page.getByText('暂时查不到最新的绑定状态').waitFor();
    assert.equal(await button(page, '确认导入').count(), 0);
    const before = lab.calls.length;
    for (const name of ['重新预览', '重新授权', '解除绑定']) {
      assert.equal(await button(page, name).isDisabled(), true, name);
      await button(page, name).evaluate((el) => el.click());
    }
    for (const el of await page.locator('.bgm-sync').getByRole('switch').all())
      assert.equal(await el.isDisabled(), true);
    assert.equal(lab.calls.length, before);
    assert.deepEqual(rows(db)[0], 0);
    // 公开收藏不依赖绑定，仍然可用；查到同一份绑定后，私密预览可以接着确认。
    assert.equal(await source(page, /公开收藏/).isEnabled(), true);
    await page.unroute('**' + LINK);
    await button(page, '重试').click();
    await button(page, '确认导入').waitFor();
    assert.equal(await lab.version(), old);
  });

  test('BGM-P0 迟到的旧状态和旧回应都不能盖过新账号', async (t) => {
    const lab = await twoAccounts(t);
    const { page, db, user, phone } = lab;
    await page.getByText('把记录同步到 Bangumi').click();
    const late = gate();
    let held = 0;
    await page.route('**' + LINK, async (route) => {
      const method = route.request().method();
      // 第一次查询和开关的回应都已由服务端给出 A，只是拖到最后才到。
      if (held && method === 'GET') return route.continue();
      held++;
      const reply = await route.fetch();
      if (method === 'GET' || method === 'PUT') await late.wait;
      await route.fulfill({ response: reply }).catch(() => {});
    });
    const put = page.waitForRequest((x) => x.method() === 'PUT');
    await refocus(page);
    await page.getByRole('switch', { name: '打分时，同步 Bangumi 当前评分' }).click();
    await put;
    await page.waitForTimeout(150);
    assert.deepEqual(prefs(db, user), [42, 0, 1, 0], '当时确实是对 A 操作');
    await phone.bind(OTHER);
    await refocus(page);
    await page.getByText('已绑定 @other_test').first().waitFor();
    late.release();
    await page.waitForTimeout(400);
    assert.equal(await page.getByText('momo_test').count(), 0);
    assert.ok(await page.getByText('都没有打开').isVisible(), '显示的是 B 的开关');
    assert.deepEqual(prefs(db, user), [84, 0, 0, 0]);
    assert.equal(sent(lab, LINK, 'PUT').length, 1);
  });

  /* 授权与同步设置 */

  async function authorize(lab) {
    await lab.consent('code=synthetic');
    await button(lab.page, '重新授权').click();
    await lab.page.getByText('接下来预览收藏').waitFor();
  }
  const switches = async (page) => {
    await page.getByText('把记录同步到 Bangumi').click();
    const all = await page.locator('.bgm-sync').getByRole('switch').all();
    return Promise.all(all.map((x) => x.getAttribute('aria-checked')));
  };
  for (const on of [
    [1, 1, 1],
    [0, 1, 0],
  ])
    test('BGM-P1 同一账号重新授权，保留同步开关 ' + on.join(''), async (t) => {
      const lab = await bound(t);
      lab.db
        .prepare('UPDATE bangumi_connections SET sync_collection=?,sync_watched=?,sync_rating=?')
        .run(...on);
      await lab.open();
      const old = await (await button(lab.page, '重新授权').waitFor(), lab.version());
      await authorize(lab);
      assert.equal(sent(lab, CONNECT)[0].bindingVersion, old);
      assert.notEqual(await lab.version(), old);
      assert.deepEqual(
        await switches(lab.page),
        on.map((x) => String(!!x)),
      );
    });

  test('BGM-P1 换账号、解绑后重绑同一账号，同步开关都从关闭开始', async (t) => {
    const lab = await bound(t);
    const { page, db, user, site } = lab;
    const all = 'UPDATE bangumi_connections SET sync_collection=1,sync_watched=1,sync_rating=1';
    db.prepare(all).run();
    await lab.open();
    await page.getByText('重新授权同一账号会保留同步设置。换账号或解绑后，需要重新打开').waitFor();
    site.account = OTHER;
    await authorize(lab);
    assert.deepEqual(prefs(db, user), [84, 0, 0, 0]);
    assert.deepEqual(await switches(page), ['false', 'false', 'false']);
    db.prepare(all).run();
    await page.reload();
    await page.getByText('已打开：').waitFor();
    await button(page, '解除绑定').click();
    await button(page, '绑定 Bangumi').click();
    await page.getByText('接下来预览收藏').waitFor();
    assert.deepEqual(sent(lab, CONNECT).at(-1), { bindingVersion: null });
    assert.deepEqual(prefs(db, user), [84, 0, 0, 0]);
    assert.deepEqual(await switches(page), ['false', 'false', 'false']);
  });

  test('BGM-P1 已看进度的说明随收藏同步变化，打开前就能看到会不会新增收藏', async (t) => {
    const lab = await boundOpen(t);
    const { page } = lab;
    await page.getByText('把记录同步到 Bangumi').click();
    await page.getByText('只同步已经在 Bangumi 收藏的作品').waitFor();
    await page.getByRole('switch', { name: '同步收藏状态到 Bangumi' }).click();
    await page.getByText('未收藏的作品可能先加入 Bangumi 私密收藏，再同步观看进度').waitFor();
    assert.equal(await page.getByText('只同步已经在 Bangumi 收藏的作品').count(), 0);
    await page.getByRole('switch', { name: /标记已看/ }).click();
    await page.getByText('打分、发送总评或同步已看进度时').waitFor();
  });

  test('BGM-P0 令牌正常续期不影响已经打开的预览', async (t) => {
    const lab = await twoAccounts(t);
    const { page, db } = lab;
    await button(page, '预览我的收藏').click();
    await button(page, '确认导入').waitFor();
    const old = db.prepare('SELECT credentials FROM bangumi_connections').get().credentials;
    db.prepare('UPDATE bangumi_connections SET expires_at=1').run();
    await button(page, '确认导入').click();
    await page.getByText('导入完成').waitFor();
    assert.notEqual(
      db.prepare('SELECT credentials FROM bangumi_connections').get().credentials,
      old,
    );
    await refocus(page);
    await page.waitForTimeout(200);
    assert.ok(await page.getByText('导入完成').isVisible(), '续期不算换绑');
  });

  for (const kind of ['revoked', 'renewFails'])
    test('BGM-P1 Bangumi 授权失效只引导重新授权，不退出团子手记：' + kind, async (t) => {
      const lab = await twoAccounts(t);
      const { page, db, site, user } = lab;
      site[kind] = true;
      if (kind === 'renewFails') db.prepare('UPDATE bangumi_connections SET expires_at=1').run();
      await button(page, '预览我的收藏').click();
      await page.getByText('Bangumi 授权已失效，请重新授权后继续').waitFor();
      await page.waitForTimeout(200);
      assert.equal(await button(page, '重新授权').count(), 1);
      assert.equal(sent(lab, PREVIEW).length, 1);
      assert.equal(site.publicReads, 0, '不改读公开收藏');
      assert.equal(prefs(db, user)[0], 42, '不解绑');
      assert.equal(await source(page, /我的全部收藏/).isChecked(), true);
      const session = await page.context().request.get(lab.origin + '/api/auth/session');
      assert.equal((await session.json()).user.id, user);
      assert.doesNotMatch(await page.locator('main').innerText(), /private|去登录|BGM_/);
      // 用户可以自己改用公开收藏，也可以重新授权后继续。
      await source(page, /公开收藏/).check();
      await field(page).fill('momo_test');
      await button(page, '预览收藏').click();
      await button(page, '确认导入').waitFor();
      site[kind] = false;
      await source(page, /我的全部收藏/).check();
      await authorize(lab);
      await button(page, '预览我的收藏').click();
      await button(page, '确认导入').waitFor();
    });

  /* 导入任务与迟到响应 */

  test('BGM-P0 读取私密收藏途中解绑，马上就能预览公开收藏，旧读取不会冒出来', async (t) => {
    const lab = await twoAccounts(t);
    const { page, site } = lab;
    const slow = gate();
    site.privateGate = slow.wait;
    await button(page, '预览我的收藏').click();
    await button(page, '正在读取收藏…').waitFor();
    while (!site.reads.length) await page.waitForTimeout(20);
    // 服务端解绑时会中止旧读取。让解绑的回应晚到，旧读取的 409 一定先回来，页面不能当成别处换绑。
    await page.route('**' + LINK, async (route) => {
      if (route.request().method() !== 'DELETE') return route.continue();
      const response = await route.fetch();
      await new Promise((ok) => setTimeout(ok, 300));
      await route.fulfill({ response });
    });
    await button(page, '解除绑定').click();
    await page.getByText('还没有绑定').waitFor();
    assert.equal(await page.getByRole('alert').count(), 0, '自己解绑不算绑定异常');
    await field(page).fill('momo_test');
    await button(page, '预览收藏').click();
    await page.getByText('@momo_test 的 2 部公开收藏').waitFor();
    slow.release();
    await page.waitForTimeout(300);
    assert.ok(await page.getByText('@momo_test 的 2 部公开收藏').isVisible());
    assert.equal(await page.getByText('测试动画 301').count(), 0);
    await button(page, '确认导入').click();
    await page.getByText('导入完成，更新了 2 部作品').waitFor();
    assert.equal('bindingVersion' in sent(lab, APPLY)[0], false, '公开收藏沿用原来的请求');
  });

  test('BGM-P0 读取 A 途中换绑 B 并读取 B，A 的响应最后才到也不覆盖', async (t) => {
    const lab = await twoAccounts(t);
    const { page, site, phone } = lab;
    // 服务端已经给出 A 的预览，只是回应拖在路上。
    const slow = gate();
    let held = false;
    await page.route('**' + PREVIEW, async (route) => {
      if (held) return route.continue();
      held = true;
      const response = await route.fetch();
      await slow.wait;
      await route.fulfill({ response }).catch(() => {});
    });
    await button(page, '预览我的收藏').click();
    while (!site.reads.length) await page.waitForTimeout(20);
    await page.waitForTimeout(100);
    await phone.bind(OTHER);
    await refocus(page);
    await page.getByText('已绑定 @other_test').first().waitFor();
    await button(page, '预览我的收藏').click();
    await page.getByText('@other_test 的 3 部收藏').waitFor();
    slow.release();
    await page.waitForTimeout(300);
    assert.ok(await page.getByText('@other_test 的 3 部收藏').isVisible());
    assert.equal(await page.getByText('momo_test').count(), 0);
    assert.equal(await button(page, '确认导入').isEnabled(), true);
  });

  test('BGM-P0 服务端给出别的绑定版本时，页面不展示这份预览', async (t) => {
    const lab = await twoAccounts(t);
    const { page } = lab;
    await page.route('**' + PREVIEW, async (route) => {
      const response = await route.fetch();
      const { bindingVersion: _, ...old } = await response.json();
      await route.fulfill({ response, json: old });
    });
    await button(page, '预览我的收藏').click();
    await page.getByText(CHANGED).waitFor();
    assert.equal(await button(page, '确认导入').count(), 0);
    assert.equal(await page.getByText('测试动画 301').count(), 0);
  });

  test('BGM-P0 确认导入途中换绑，旧数据不写入，也不重发', async (t) => {
    const lab = await twoAccounts(t);
    const { page, db, site, phone } = lab;
    await button(page, '预览我的收藏').click();
    await button(page, '确认导入').waitFor();
    const slow = gate();
    site.episodeGate = slow.wait;
    const before = rows(db);
    await button(page, '确认导入').click();
    await button(page, '正在导入…').waitFor();
    await phone.bind(OTHER);
    await refocus(page);
    await page.getByText('绑定变化前确认的导入还在处理').waitFor();
    assert.equal(await page.getByText('momo_test').count(), 0);
    assert.equal(await button(page, '解除绑定').isDisabled(), true);
    slow.release();
    await page.getByText('Bangumi 绑定信息已变化，这次没有导入').waitFor();
    await page.waitForTimeout(200);
    assert.deepEqual(rows(db), before);
    assert.equal(sent(lab, APPLY).length, 1);
    assert.equal(await button(page, '重新预览').isEnabled(), true);
  });

  test('BGM-P0 导入已写完、回应迟到时又换绑，如实说已完成，不列出原账号内容', async (t) => {
    const lab = await twoAccounts(t);
    const { page, db, user, phone } = lab;
    await button(page, '预览我的收藏').click();
    const late = gate();
    await page.route('**' + APPLY, async (route) => {
      const response = await route.fetch();
      await late.wait;
      await route.fulfill({ response });
    });
    await button(page, '确认导入').click();
    while (!shelf(db, user)) await page.waitForTimeout(20);
    await phone.bind(OTHER);
    await refocus(page);
    await page.getByText('已绑定 @other_test').first().waitFor();
    late.release();
    await page.getByText('绑定变化前确认的导入已经完成，更新了 3 部作品').waitFor();
    assert.equal(await page.getByText('momo_test').count(), 0);
    assert.equal(await page.getByText('还不能确认').count(), 0);
    assert.equal(sent(lab, APPLY).length, 1);
  });

  test('BGM-P0 公开预览不受换绑影响，照常确认', async (t) => {
    const lab = await twoAccounts(t);
    const { page, db, user, phone } = lab;
    await source(page, /公开收藏/).check();
    await field(page).fill('someone');
    await button(page, '预览收藏').click();
    await button(page, '确认导入').waitFor();
    await phone.bind(OTHER);
    await refocus(page);
    await page.getByText('已绑定 @other_test').first().waitFor();
    assert.equal(await field(page).inputValue(), 'someone');
    await button(page, '确认导入').click();
    await page.getByText('导入完成，更新了 2 部作品').waitFor();
    assert.equal(shelf(db, user), 2);
    assert.deepEqual(sent(lab, PREVIEW), [{ username: 'someone' }]);
  });

  test('BGM-P0 服务重启后旧版本失效，提示后重新操作即可恢复', async (t) => {
    const lab = await twoAccounts(t);
    const { page, db, user } = lab;
    await button(page, '预览我的收藏').click();
    await button(page, '确认导入').waitFor();
    const old = await lab.version();
    lab.restart();
    await button(page, '确认导入').click();
    await page.getByText('这次没有导入').waitFor();
    assert.equal(shelf(db, user), 0);
    await button(page, '重新预览').click();
    await button(page, '确认导入').click();
    await page.getByText('导入完成').waitFor();
    assert.notEqual(await lab.version(), old);
    lab.restart();
    await button(page, '解除绑定').click();
    await page.getByText(CHANGED).waitFor();
    assert.equal(prefs(db, user)[0], 42);
    await button(page, '解除绑定').click();
    await page.getByText('还没有绑定').waitFor();
  });

  test('BGM-P0 别的导入占用时，手上的预览和选择都还在', async (t) => {
    const lab = await twoAccounts(t);
    const { page } = lab;
    await button(page, '预览我的收藏').click();
    const cover = page.getByLabel('用 Bangumi 的逐集状态覆盖冲突的本地进度');
    await cover.check();
    await page.route('**' + PREVIEW, (route) =>
      route.fulfill({ status: 409, json: { error: 'x', code: 'IMPORT_BUSY' } }),
    );
    await button(page, '重新预览').click();
    await page.getByText('上一次读取或导入还没结束').waitFor();
    assert.equal(await cover.isChecked(), true);
    assert.equal(await page.getByText('授权已失效').count(), 0);
    await button(page, '确认导入').click();
    await page.getByText('导入完成').waitFor();
  });

  /* 解绑和确认私密导入互斥。解绑请求停在到达服务端之前，等待期间的点击都由页面自己处理。 */

  async function holdUnlink(page) {
    const { wait, release } = gate();
    const arrived = gate();
    await page.route('**' + LINK, async (route) => {
      if (route.request().method() !== 'DELETE') return route.continue();
      arrived.release();
      await wait;
      await route.continue();
    });
    return { arrived: arrived.wait, release };
  }
  async function previewed(t) {
    const lab = await twoAccounts(t);
    await button(lab.page, '预览我的收藏').click();
    await button(lab.page, '确认导入').waitFor();
    return { ...lab, before: rows(lab.db) };
  }

  async function revisit(page) {
    for (const tab of ['preferences', 'bangumi']) {
      const link = page.locator(`a[href="#/settings/${tab}"]`);
      await link.first().click();
      await page.locator(`a[href="#/settings/${tab}"][aria-current=page]`).waitFor();
    }
    await page.locator('.bgm-source').waitFor();
  }

  test('BGM-P1 切换分区后解绑完成，无需再次聚焦就显示未绑定', async (t) => {
    const lab = await previewed(t);
    const { page, db, user, before } = lab;
    const held = await holdUnlink(page);
    try {
      await button(page, '解除绑定').click();
      await held.arrived;
      await revisit(page);
    } finally {
      held.release();
    }
    await page.getByText('还没有绑定').waitFor({ timeout: 4000 });
    assert.equal(sent(lab, LINK, 'DELETE').length, 1);
    assert.equal(prefs(db, user), undefined);
    assert.equal(sent(lab, APPLY).length, 0);
    assert.deepEqual(rows(db), before);
  });

  test('BGM-P1 切换分区后解绑中不能重新读取私密收藏或再解绑', async (t) => {
    const lab = await previewed(t);
    const { page, db, before } = lab;
    const held = await holdUnlink(page);
    try {
      await button(page, '解除绑定').click();
      await held.arrived;
      await revisit(page);
      await revisit(page);
      assert.equal(await button(page, '预览我的收藏').isDisabled(), true);
      assert.equal(await button(page, '正在解除…').isDisabled(), true);
      assert.equal(await button(page, '确认导入').count(), 0);
      assert.equal(sent(lab, PREVIEW).length, 1);
    } finally {
      held.release();
    }
    await page.getByText('还没有绑定').waitFor();
    assert.equal(sent(lab, APPLY).length, 0);
    assert.deepEqual(rows(db), before);
  });

  for (const rebind of [false, true])
    test(
      'BGM-P1 切换分区后导入中不能解绑，返回后显示' + (rebind ? '换绑导致导入失败' : '完成结果'),
      async (t) => {
        const lab = await previewed(t);
        const { page, db, user, before, site, phone } = lab;
        const slow = gate();
        site.episodeGate = slow.wait;
        try {
          await button(page, '确认导入').click();
          await button(page, '正在导入…').waitFor();
          await revisit(page);
          assert.equal(await button(page, '解除绑定').isDisabled(), true);
          assert.equal(await button(page, '预览我的收藏').isDisabled(), true);
          assert.equal(await button(page, '确认导入').count(), 0);
          if (rebind) await phone.bind(OTHER);
        } finally {
          slow.release();
        }
        if (rebind) {
          await page.getByText('Bangumi 绑定信息已变化，这次没有导入').waitFor();
          await page.getByText('已绑定 @other_test').first().waitFor();
          assert.deepEqual(rows(db), before);
        } else {
          await page.getByText('导入完成，更新了 3 部作品').waitFor();
          assert.equal(shelf(db, user), 3);
        }
        await button(page, '解除绑定').click({ trial: true });
        assert.equal(sent(lab, APPLY).length, 1);
        assert.equal(sent(lab, LINK, 'DELETE').length, 0);
        assert.equal(prefs(db, user)[0], rebind ? 84 : 42);
      },
    );

  test('BGM-P1 切换分区后解绑和重查均断网，重试只查状态', async (t) => {
    const lab = await previewed(t);
    const { page, db, user, before } = lab;
    const held = gate(),
      arrived = gate();
    let offline = false;
    await page.route('**' + LINK, async (route) => {
      if (route.request().method() === 'DELETE') {
        arrived.release();
        await held.wait;
        await route.fetch();
        offline = true;
      }
      return offline ? route.abort() : route.continue();
    });
    try {
      await button(page, '解除绑定').click();
      await arrived.wait;
      await revisit(page);
    } finally {
      held.release();
    }
    await page.getByText('还不能确认有没有解除绑定').waitFor();
    assert.equal(await button(page, '预览我的收藏').isDisabled(), true);
    offline = false;
    await button(page, '重试').click();
    await page.getByText('还没有绑定').waitFor();
    assert.equal(prefs(db, user), undefined);
    assert.equal(sent(lab, LINK, 'DELETE').length, 1);
    assert.equal(sent(lab, APPLY).length, 0);
    assert.deepEqual(rows(db), before);
  });

  test('BGM-P1 切换分区时导入已写入但断网，返回后提示核对且不重发', async (t) => {
    const lab = await previewed(t);
    const { page, db, user } = lab;
    const held = gate(),
      saved = gate();
    await page.route('**' + APPLY, async (route) => {
      await route.fetch();
      saved.release();
      await held.wait;
      await route.abort();
    });
    try {
      await button(page, '确认导入').click();
      await saved.wait;
      await page.locator('a[href="#/settings/preferences"]').first().click();
      await page.locator('.bgm-source').waitFor({ state: 'detached' });
    } finally {
      held.release();
    }
    await page.locator('a[href="#/settings/bangumi"]').first().click();
    await page.getByText('还不能确认这次导入有没有完成').waitFor();
    assert.equal(await button(page, '确认导入').count(), 0);
    assert.equal(sent(lab, APPLY).length, 1);
    assert.equal(shelf(db, user), 3);
  });

  test('BGM-P1 切换分区后再切换站内账号，旧操作和提示不跟过去', async (t) => {
    const lab = await previewed(t);
    const { page, signIn } = lab;
    const held = await holdUnlink(page);
    const reply = page.waitForResponse(
      (r) => r.request().method() === 'DELETE' && r.url().endsWith(LINK),
    );
    try {
      await button(page, '解除绑定').click();
      await held.arrived;
      await revisit(page);
      await signIn('other_user');
      await refocus(page);
      await page.getByText('还没有绑定').waitFor();
      assert.equal(await button(page, '绑定 Bangumi').isEnabled(), true);
    } finally {
      held.release();
    }
    await reply;
    await revisit(page);
    await page.getByText('还没有绑定').waitFor();
    assert.equal(await page.getByText(/momo_test/).count(), 0);
    assert.equal(await page.getByRole('alert').count(), 0);
    assert.equal(await button(page, '绑定 Bangumi').isEnabled(), true);
    assert.equal(sent(lab, APPLY).length, 0);
  });

  test('BGM-P1 解绑还没到服务端时，鼠标和键盘都不能再确认旧预览', async (t) => {
    const lab = await previewed(t);
    const { page, db, user, before } = lab;
    const held = await holdUnlink(page);
    // 留住解绑前那个按钮，核对它即使还能被触发也不会提交。
    const confirm = await button(page, '确认导入').elementHandle();
    await button(page, '解除绑定').click();
    await held.arrived;
    await button(page, '正在解除…').waitFor();
    assert.equal(await button(page, '确认导入').count(), 0, '旧预览已经收起');
    await confirm.evaluate((el) => {
      el.focus();
      el.click();
    });
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    await page.waitForTimeout(300);
    assert.equal(sent(lab, APPLY).length, 0);
    assert.deepEqual(rows(db), before);
    held.release();
    await page.getByText('还没有绑定').waitFor();
    await page.waitForTimeout(200);
    assert.equal(sent(lab, APPLY).length, 0);
    assert.equal(sent(lab, LINK, 'DELETE').length, 1);
    assert.equal(prefs(db, user), undefined);
    assert.deepEqual(rows(db), before);
  });

  for (const first of ['解除绑定', '确认导入'])
    test('BGM-P1 同一瞬间连点解绑和确认，只有先点的生效：' + first, async (t) => {
      const lab = await previewed(t);
      const { page, db, user, before } = lab;
      // 在同一段脚本里连点，页面来不及重画，按钮禁用起不了作用，只能靠入口拦。
      await page.evaluate((first) => {
        const find = (text) =>
          [...document.querySelectorAll('button')].find((x) => x.textContent === text);
        const unlink = find('解除绑定'),
          confirm = find('确认导入');
        const order = first === '解除绑定' ? [unlink, confirm] : [confirm, unlink];
        for (let i = 0; i < 3; i++) order.forEach((x) => x.click());
      }, first);
      if (first === '解除绑定') {
        await page.getByText('还没有绑定').waitFor();
        await page.waitForTimeout(200);
        assert.equal(sent(lab, APPLY).length, 0);
        assert.equal(sent(lab, LINK, 'DELETE').length, 1);
        assert.deepEqual(rows(db), before);
      } else {
        await page.getByText('导入完成，更新了 3 部作品').waitFor();
        await page.waitForTimeout(200);
        assert.equal(sent(lab, APPLY).length, 1);
        assert.equal(sent(lab, LINK, 'DELETE').length, 0);
        assert.equal(prefs(db, user)[0], 42);
        assert.equal(shelf(db, user), 3);
      }
    });

  test('BGM-P1 先确认导入时不能解绑，导入写完后再解绑，数据保留', async (t) => {
    const lab = await previewed(t);
    const { page, db, user, site } = lab;
    const slow = gate();
    site.episodeGate = slow.wait;
    const unlink = await button(page, '解除绑定').elementHandle();
    await button(page, '确认导入').click();
    await button(page, '正在导入…').waitFor();
    // 导入提示和解绑按钮可能分两次渲染。保持导入暂停，等解绑按钮禁用后再检查。
    await page.waitForFunction((el) => el.disabled, unlink);
    assert.equal(await button(page, '解除绑定').isDisabled(), true);
    assert.equal(await button(page, '正在导入…').count(), 1, '变灰时导入还没结束');
    await unlink.evaluate((el) => el.click());
    slow.release();
    await page.getByText('导入完成，更新了 3 部作品').waitFor();
    assert.equal(sent(lab, LINK, 'DELETE').length, 0);
    const saved = rows(db);
    await button(page, '解除绑定').click();
    await page.getByText('还没有绑定').waitFor();
    assert.equal(prefs(db, user), undefined);
    assert.deepEqual(rows(db), saved, '解绑不撤销已经完成的导入');
    assert.equal(sent(lab, APPLY).length, 1);
  });

  for (const [name, reply] of [
    ['服务端拒绝', (route) => route.fulfill({ status: 500, json: { error: 'x' } })],
    ['网络中断', (route) => route.abort()],
  ])
    test('BGM-P1 解绑失败后先重查，旧预览不恢复，重新预览才能导入：' + name, async (t) => {
      const lab = await previewed(t);
      const { page, db, user, before } = lab;
      const query = gate();
      let failed = false;
      await page.route('**' + LINK, async (route) => {
        if (route.request().method() === 'DELETE') {
          failed = true;
          return reply(route);
        }
        if (failed) await query.wait;
        return route.continue();
      });
      await button(page, '解除绑定').click();
      while (!failed) await page.waitForTimeout(20);
      await page.waitForTimeout(200);
      // 还没查到实际状态，不给任何私密操作。
      assert.equal(await button(page, '确认导入').count(), 0);
      assert.equal(await button(page, '预览我的收藏').isDisabled(), true);
      query.release();
      await page.getByText('没有解除成功').waitFor();
      assert.equal(await button(page, '确认导入').count(), 0, '那次解绑可能还在路上，旧预览不恢复');
      assert.equal(sent(lab, APPLY).length, 0);
      assert.equal(sent(lab, LINK, 'DELETE').length, 1, '不自动重试解绑');
      assert.deepEqual(rows(db), before);
      assert.equal(prefs(db, user)[0], 42);
      await button(page, '预览我的收藏').click();
      await button(page, '确认导入').click();
      await page.getByText('导入完成，更新了 3 部作品').waitFor();
      assert.equal(sent(lab, APPLY).length, 1);
    });

  test('BGM-P1 解绑结果和绑定状态都查不到时，一直不能提交，查到后按实际状态恢复', async (t) => {
    const lab = await previewed(t);
    const { page, db, user, before } = lab;
    // 解绑其实已经生效，只是回应和随后的查询都断了。
    let gone = false;
    await page.route('**' + LINK, async (route) => {
      if (route.request().method() === 'DELETE') {
        await route.fetch();
        gone = true;
        return route.abort();
      }
      return gone ? route.abort() : route.continue();
    });
    await button(page, '解除绑定').click();
    await page.getByText('还不能确认有没有解除绑定').waitFor();
    assert.equal(await button(page, '确认导入').count(), 0);
    assert.equal(await button(page, '预览我的收藏').isDisabled(), true);
    await page.unroute('**' + LINK);
    await button(page, '重试').click();
    await page.getByText('还没有绑定').waitFor();
    assert.equal(prefs(db, user), undefined);
    assert.equal(sent(lab, APPLY).length, 0);
    assert.deepEqual(rows(db), before);
  });

  test('BGM-P1 解绑等待期间，公开收藏照常确认，结果也不受影响', async (t) => {
    const lab = await twoAccounts(t);
    const { page, db, user } = lab;
    await source(page, /公开收藏/).check();
    await field(page).fill('someone');
    await button(page, '预览收藏').click();
    await button(page, '确认导入').waitFor();
    const held = await holdUnlink(page);
    await button(page, '解除绑定').click();
    await held.arrived;
    await button(page, '确认导入').click();
    await page.getByText('导入完成，更新了 2 部作品').waitFor();
    held.release();
    await page.getByText('还没有绑定').waitFor();
    assert.ok(await page.getByText('导入完成，更新了 2 部作品').isVisible());
    assert.equal(sent(lab, APPLY).length, 1);
    assert.equal('bindingVersion' in sent(lab, APPLY)[0], false);
    assert.equal(shelf(db, user), 2);
    assert.equal(prefs(db, user), undefined);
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
    const { page, db, site, calls, version } = await boundOpen(t);
    const bindingVersion = await version();
    db.prepare('DELETE FROM bangumi_connections').run();
    await button(page, '预览我的收藏').click();
    await page.getByText('现在没有绑定 Bangumi 账号').waitFor();
    await button(page, '绑定 Bangumi').waitFor();
    assert.equal(await source(page, /我的全部收藏/).isChecked(), true);
    assert.equal(await button(page, '预览我的收藏').count(), 0);
    assert.equal(site.publicReads, 0);
    assert.deepEqual(
      calls.filter((x) => x.path === PREVIEW).map((x) => x.body),
      [{ authorized: true, bindingVersion }],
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
    await page.getByText('Bangumi 授权已失效').waitFor();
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
    const lab = await boundOpen(t);
    const { page, calls } = lab;
    await page.getByText('把记录同步到 Bangumi').click();
    const switches = page.locator('.bgm-sync').getByRole('switch');
    assert.equal(await switches.count(), 3);
    for (let i = 0; i < 3; i++)
      assert.equal(await switches.nth(i).getAttribute('aria-checked'), 'false');
    await page.getByRole('switch', { name: '打分时，同步 Bangumi 当前评分' }).click();
    await page.getByText('已打开：评分').waitFor();
    assert.deepEqual(
      calls.filter((x) => x.method === 'PUT').map((x) => x.body),
      [{ syncRating: true, bindingVersion: await lab.version() }],
    );
    await page.getByText('重新授权同一账号会保留同步设置').waitFor();
  });
});
