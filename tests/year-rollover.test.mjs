import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { laboratory, launch, webBundle } from './companion-lab.mjs';

let browser, bundle;
before(async () => {
  [browser, bundle] = await Promise.all([launch(), webBundle()]);
});
after(async () => {
  await browser?.close();
});

async function enter(page, origin, path) {
  await page.goto(origin + '/#' + path);
  await page.getByRole('button', { name: '跳过引导' }).click();
  await page.locator('[role=dialog]').waitFor({ state: 'detached' });
}

const seasonOf = (at) => {
  const tokyo = new Date(at + 9 * 3600_000);
  return { year: tokyo.getUTCFullYear(), quarter: Math.floor(tokyo.getUTCMonth() / 3) + 1 };
};
/** 打开时是 2026 年最后一天，时钟由测试推进。zone 是用户设备的时区。 */
async function newYear(t, at, path, { zone = 'Asia/Shanghai', wait } = {}) {
  const lab = await laboratory(t, browser, bundle);
  const context = await browser.newContext({ timezoneId: zone, reducedMotion: 'reduce' });
  t.after(() => context.close());
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  const asked = [];
  const state = { down: false };
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== lab.origin) return route.abort();
    if (url.pathname === '/api/calendar') {
      asked.push(url.search);
      if (state.down) return route.abort();
      const now = seasonOf(await page.evaluate(() => Date.now()));
      const year = Number(url.searchParams.get('year') ?? now.year),
        quarter = Number(url.searchParams.get('quarter') ?? now.quarter);
      const live = year === now.year && quarter === now.quarter;
      return route.fulfill({
        json: {
          year,
          quarter,
          mode: live ? 'calendar' : 'archive',
          fetchedAt: null,
          warning: null,
          sourceTimeZone: 'Asia/Tokyo',
          notice: live ? '本周实际排期。' : '按首播日期归类。',
          // 周五 00:30（日本）在北京是周四 23:30。
          items: live
            ? [
                {
                  id: 'late',
                  bangumiId: 1,
                  title: '深夜样片',
                  image: null,
                  weekday: 5,
                  time: '00:30',
                  collection: null,
                  latestEpisode: null,
                  watched: false,
                  feeling: null,
                },
              ]
            : [],
          otherReleases: [],
        },
      });
    }
    if (url.pathname.startsWith('/api/')) return route.continue();
    const key = url.pathname === '/' ? '/index.html' : url.pathname;
    const type = { js: 'text/javascript', css: 'text/css', html: 'text/html; charset=utf-8' };
    const body = bundle.get(key);
    return body === undefined
      ? route.fulfill({ status: 404, body: '' })
      : route.fulfill({ contentType: type[key.split('.').pop()] ?? 'font/woff2', body });
  });
  await page.clock.install({ time: new Date(at) });
  await enter(page, lab.origin, path);
  if (wait) await page.locator(wait).first().waitFor();
  const pass = async (ms) => {
    // 分段推进：长计时器最多一小时核对一次。
    for (let left = ms; left > 0; left -= 600_000) await page.clock.runFor(Math.min(left, 600_000));
  };
  return { ...lab, page, asked, state, pass };
}
const season = async (page) => [
  Number((await page.getByRole('button', { name: /放送年份/ }).innerText()).match(/\d{4}/)?.[0]),
  await page.locator('[aria-label=季度] [aria-pressed=true]').innerText(),
];
const until = (page, check, value) =>
  page.waitForFunction(
    ([check, value]) => document.querySelector(check)?.textContent.includes(value),
    [check, value],
  );

test('YB-04 东京先跨年时按本季实际排期显示，不看设备时区', async (t) => {
  // 北京 12 月 31 日 23:30，东京已经是 1 月 1 日 0:30。
  const { page, asked } = await newYear(t, '2026-12-31T15:30:00Z', '/schedule', {
    wait: 'article.airing-card',
  });
  assert.deepEqual(await season(page), [2027, '冬']);
  assert.equal(await page.locator('.schedule-notice').count(), 0);
  assert.doesNotMatch(
    await page.locator('.schedule-page').innerText(),
    /本周实际排期|放送日不等于|时刻来源|数据获取/,
  );
  assert.ok(
    asked.every((q) => !q.includes('year=')),
    '默认的季度应由服务端给',
  );
  // 所选时区还是周四，番也排在周四 23:30。
  assert.match(await page.getByRole('tab', { selected: true }).innerText(), /周四[^]*今天/);
  assert.equal(await page.locator('.airing-time').innerText(), '23:30');
  await page.getByRole('tab', { name: /其他放送/ }).click();
  assert.doesNotMatch(
    await page.locator('.schedule-page').innerText(),
    /本季集中上线、分批上线|数据获取/,
  );
});

test('YB-05 放送表一直开着跨过零点，会换到新的一天和新一季', async (t) => {
  const { page, asked, pass } = await newYear(t, '2026-12-31T14:50:00Z', '/schedule', {
    wait: 'article.airing-card',
  });
  assert.deepEqual(await season(page), [2026, '秋']);
  const before = asked.length;
  await pass(11 * 60_000);
  await until(page, '.schedule-controls', '2027');
  assert.deepEqual(await season(page), [2027, '冬']);
  assert.equal(asked.length, before + 1, '换日只重读一次');
  assert.match(await page.getByRole('tab', { selected: true }).innerText(), /周四/);
  await pass(61 * 60_000);
  await until(page, '[role=tab][aria-selected=true]', '周五');
  assert.equal(asked.length, before + 1, '北京跨日时东京没有换日，不用重读');
});

test('YB-06 用户选过的季度和星期跨年后不变，选回本季又继续跟着走', async (t) => {
  const { page, pass } = await newYear(t, '2026-12-31T14:50:00Z', '/schedule', {
    wait: 'article.airing-card',
  });
  const quarter = (name) => page.getByRole('group', { name: '季度' }).getByRole('button', { name });
  await quarter('夏').click();
  await page.locator('.schedule-page > .empty').waitFor();
  assert.doesNotMatch(await page.locator('.schedule-page').innerText(), /按首播日期归类/);
  await page.getByRole('tab', { name: /周一/ }).click();
  await pass(75 * 60_000);
  assert.deepEqual(await season(page), [2026, '夏']);
  assert.match(await page.getByRole('tab', { selected: true }).innerText(), /周一/);

  const other = await newYear(t, '2026-12-31T14:50:00Z', '/schedule', {
    wait: 'article.airing-card',
  });
  const pick = (name) =>
    other.page.getByRole('group', { name: '季度' }).getByRole('button', { name }).click();
  await pick('夏');
  await other.page.locator('.schedule-page > .empty').waitFor();
  await pick('秋');
  await other.page.locator('article.airing-card').waitFor();
  await other.pass(11 * 60_000);
  await until(other.page, '.schedule-controls', '2027');
});

test('YB-07 换日重读失败时留着已有内容，可以重试', async (t) => {
  const { page, state, pass } = await newYear(t, '2026-12-31T14:50:00Z', '/schedule', {
    wait: 'article.airing-card',
  });
  state.down = true;
  await pass(11 * 60_000);
  await page.getByRole('alert').waitFor();
  assert.equal(await page.locator('article.airing-card').count(), 1);
  state.down = false;
  await page.getByRole('button', { name: '重试' }).click();
  await until(page, '.schedule-controls', '2027');
  await page.getByRole('alert').waitFor({ state: 'detached' });
});

test('YB-08 年度观感按北京时间换年，翻到往年后不被改掉', async (t) => {
  // 设备在芝加哥，还是 12 月 31 日上午 9:50。北京再过十分钟就是新年。
  const open = () =>
    newYear(t, '2026-12-31T15:50:00Z', '/settings/overview', {
      zone: 'America/Chicago',
      wait: '.set-year h2',
    });
  const a = await open();
  await until(a.page, '.set-year h2', '2026');
  assert.equal(await a.page.getByRole('button', { name: '下一年' }).isDisabled(), true);
  await a.pass(11 * 60_000);
  await until(a.page, '.set-year h2', '2027');
  const b = await open();
  await b.page.getByRole('button', { name: '上一年' }).click();
  await b.pass(11 * 60_000);
  await until(b.page, '.set-year h2', '2025');
  await b.page.getByRole('button', { name: '下一年' }).click();
  await until(b.page, '.set-year h2', '2026');
  await b.page.getByRole('button', { name: '下一年' }).click();
  await until(b.page, '.set-year h2', '2027');
});

test('YB-09 找番页开着跨年后，点年份从新的一年开始', async (t) => {
  const { page, pass } = await newYear(t, '2026-12-31T15:50:00Z', '/catalog', {
    zone: 'America/Chicago',
    wait: '.filter-chip',
  });
  await page.getByRole('button', { name: /^年份/ }).click();
  const input = page.getByLabel('首播年份', { exact: true });
  const more = page.getByRole('button', { name: '增加首播年份' });
  const less = page.getByRole('button', { name: '减少首播年份' });
  const clear = page.getByRole('button', { name: '不限年份' });
  await more.click();
  assert.equal(await input.inputValue(), '2026');
  await pass(11 * 60_000);
  assert.equal(await input.inputValue(), '2026');
  await clear.click();
  await more.click();
  assert.equal(await input.inputValue(), '2027');
  await clear.click();
  await less.click();
  assert.equal(await input.inputValue(), '2027');
  await less.click();
  assert.equal(await input.inputValue(), '2026');
  await clear.click();
  await input.press('ArrowDown');
  assert.equal(await input.inputValue(), '2027');
});
