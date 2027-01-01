import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { laboratory, launch, webBundle } from './companion-lab.mjs';
import { setCollection } from '../server/personal.mjs';

let browser, bundle;
before(async () => {
  bundle = await webBundle();
  browser = await launch();
});
after(async () => {
  await browser?.close();
});

// Sample inside hashchange, before Playwright can miss a short-lived duplicate.
async function watch(page) {
  await page.evaluate(() => {
    window.posterSamples = [];
    addEventListener(
      'hashchange',
      () => {
        const tick = () => {
          const visible = (selector) =>
            [...document.querySelectorAll(selector)].some((el) =>
              el.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
            );
          window.posterSamples.push({
            ghost: visible('.motion-page .detail-poster .poster'),
            flying: visible('.motion-hero'),
            landing: !!document.querySelector('#main .shelf-card .hero-home'),
            stage: !!document.querySelector('.motion-page'),
          });
          if (window.posterSamples.length < 80) requestAnimationFrame(tick);
        };
        tick();
      },
      { once: true },
    );
  });
}
async function settled(page) {
  await page.waitForFunction(
    () =>
      window.posterSamples?.length > 2 &&
      !document.querySelector('.motion-hero,.motion-page,.hero-flying,.hero-home'),
  );
  return page.evaluate(() => window.posterSamples);
}
async function detail(t, width = 1440, reduce = false) {
  const {
    client: page,
    db,
    signIn,
    choice,
    origin,
  } = await laboratory(t, browser, bundle, { invite: true });
  await page.setViewportSize({ width, height: 900 });
  await page.emulateMedia({
    reducedMotion: reduce ? 'reduce' : 'no-preference',
    colorScheme: width < 500 ? 'dark' : 'light',
  });
  if (width < 500)
    await page.addInitScript(() => localStorage.setItem('paper-screen:theme', 'dark'));
  const user = await signIn('poster_tester');
  setCollection(db, user, choice.subjectId, { status: 'doing' });
  await page.goto(origin + '/#/library');
  await page.getByRole('button', { name: '跳过引导' }).click();
  await page.locator('.shelf-card-link').first().click();
  await page.locator('#main .detail-poster .poster').waitFor();
  await page.getByRole('navigation', { name: '作品内容' }).waitFor();
  await page.waitForFunction(() => !document.querySelector('[role=dialog],#main [aria-busy=true]'));
  await page.waitForFunction(
    () => !document.querySelector('.motion-hero,.motion-page,.hero-flying'),
  );
  await watch(page);
  return { page, remove: () => setCollection(db, user, choice.subjectId, { status: null }) };
}
for (const width of [1440, 360, 390])
  test('MOT-02 详情转设置不叠加旧海报 ' + width, async (t) => {
    const { page } = await detail(t, width);
    await page.getByRole('button', { name: '设置', exact: true }).first().click();
    const frames = await settled(page);
    assert.ok(page.url().endsWith('#/settings'));
    assert.ok(
      frames.some((f) => f.stage),
      '保留其他元素的离场',
    );
    assert.ok(
      frames.every((f) => !f.ghost && !f.flying),
      '新页仍有详情海报',
    );
  });
test('MOT-02 原卡消失且列表仍在加载，海报不应停在空中', async (t) => {
  const { page, remove } = await detail(t);
  remove();
  let release;
  const gate = new Promise((ok) => {
    release = ok;
  });
  await page.route('**/api/me/collections?*', async (r) => {
    await gate;
    await r.fallback();
  });
  try {
    await page.getByRole('button', { name: '追番', exact: true }).first().click();
    await page.waitForFunction(
      () => window.posterSamples.length > 2 && document.querySelector('#main [aria-busy=true]'),
    );
    assert.ok(
      await page.evaluate(() => window.posterSamples.every((f) => !f.ghost && !f.flying)),
      '空列表等待时不应悬停',
    );
  } finally {
    release();
  }
  await settled(page);
  assert.equal(await page.locator('#main .shelf-card').count(), 0);
});
test('MOT-02 返回可见原卡仍有飞回动画，最终只留卡片', async (t) => {
  const { page } = await detail(t);
  await page.goBack();
  await page.locator('#main .shelf-card .poster').waitFor();
  const frames = await settled(page);
  assert.ok(frames.some((f) => f.flying && f.landing));
  assert.ok(frames.every((f) => !f.ghost));
});
test('MOT-02 减少动态时切页不生成替身', async (t) => {
  const { page } = await detail(t, 375, true);
  await page.getByRole('button', { name: '设置', exact: true }).first().click();
  assert.ok((await settled(page)).every((f) => !f.flying && !f.ghost && !f.stage));
});
test('MOT-02 返回原卡途中再次切页，停止飞行并清理旧状态', async (t) => {
  const { page } = await detail(t);
  await page.goBack();
  await page.waitForFunction(() => document.querySelector('#main .hero-home'));
  await page.getByRole('button', { name: '设置', exact: true }).first().click();
  await page.waitForURL('**/#/settings');
  await page.waitForFunction(() => !document.querySelector('.motion-page'));
  assert.equal(await page.locator('.motion-hero,.hero-flying,.hero-home').count(), 0);
});

test('追番卡片点重试只重新加载海报，点海报其他位置仍进详情', async (t) => {
  const {
    client: page,
    db,
    signIn,
    choice,
    origin,
  } = await laboratory(t, browser, bundle, {
    invite: true,
  });
  await page.setViewportSize({ width: 360, height: 800 });
  setCollection(db, await signIn('retry_tester'), choice.subjectId, { status: 'doing' });
  let requests = 0;
  await page.route('**/api/posters/101', (route) => {
    if (++requests === 1) return route.fulfill({ status: 400, body: '' });
    return route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="30" height="40"><rect width="30" height="40"/></svg>',
    });
  });
  await page.goto(origin + '/#/library');
  await page.getByRole('button', { name: '跳过引导' }).click();
  const poster = page.locator('#main .shelf-card .poster');
  await poster.locator('.poster-retry').click();
  await poster.locator('img').waitFor();
  assert.equal(requests, 2);
  assert.equal(page.url(), origin + '/#/library');
  const box = await poster.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForURL(origin + '/#/subject/' + choice.subjectId);
});
