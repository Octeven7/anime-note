import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { laboratory, launch, webBundle } from './companion-lab.mjs';
import { fakeWatchlists, makeSubjects } from './watchlists-lab.mjs';
import { storeBundle } from '../server/catalog.mjs';
import { createNote, setCollection } from '../server/personal.mjs';

// Real page, accounts and catalog. Posters, the calendar and watchlists are stand-ins.
let browser, bundle;
before(async () => {
  [browser, bundle] = await Promise.all([launch(), webBundle()]);
});
after(async () => {
  await browser?.close();
});

const FIRST = 5000;
/** 每部番一种颜色，写上编号，截图里也分得清。 */
const art = (id) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400"><rect width="300" height="400" fill="hsl(${(id * 47) % 360} 70% 45%)"/><text x="40" y="220" font-size="80" fill="#fff">${id}</text></svg>`;

async function site(t, { path, width = 1440, motion = false, count = 60, bulk = false, ready }) {
  const lab = await laboratory(t, browser, bundle, { invite: true });
  const { client: page, db, origin, signIn } = lab;
  await page.setViewportSize({ width, height: 900 });
  await page.emulateMedia({ reducedMotion: motion ? 'no-preference' : 'reduce' });
  const ids = Array.from({ length: count }, (_, i) =>
    storeBundle(db, {
      subject: {
        id: FIRST + i,
        type: 2,
        name: `样片${FIRST + i}`,
        date: '2020-04-01',
        platform: 'TV',
        rating: { score: 8, total: 5000 - i, count: {} },
      },
      episodes: [{ id: 90000 + FIRST + i, sort: 1, type: 0, name: '一话' }],
      characters: [],
      persons: [],
    }),
  );
  const user = await signIn('poster_a');
  // 前 50 部在看，其余看完。
  ids.forEach((id, i) => setCollection(db, user, id, { status: i < 50 ? 'doing' : 'done' }));
  const context = page.context();
  const posters = [];
  const control = { delay: 250, gate: null, poster: null, list: null };
  const wl = fakeWatchlists({
    subjects: ids.map((id, i) => ({
      ...makeSubjects(1)[0],
      id,
      bangumi_id: FIRST + i,
      name_cn: '',
      name: `样片${FIRST + i}`,
    })),
    mode: bulk ? 'enabled' : 'off',
  });
  await wl.install(context);
  if (ready)
    await context.route('**/api/me/watchlists/capabilities', async (r) => {
      await ready;
      return r.fallback();
    });
  await context.route('**/api/posters/*', async (r) => {
    const id = Number(r.request().url().split('/').pop());
    posters.push(id);
    const instead = control.poster?.(id);
    if (instead) return r.fulfill(instead);
    return r.fulfill({ contentType: 'image/svg+xml', body: art(id) });
  });
  const calendar = (r) => {
    const following = r.request().url().includes('following=true');
    const now = new Date(Date.now() + 9 * 3600_000);
    return r.fulfill({
      json: {
        year: now.getUTCFullYear(),
        quarter: Math.floor(now.getUTCMonth() / 3) + 1,
        mode: 'calendar',
        fetchedAt: null,
        warning: null,
        sourceTimeZone: 'Asia/Tokyo',
        notice: '',
        // 每天都排上，哪天运行都看得到。
        items: ids.slice(0, 42).map((id, i) => ({
          id,
          bangumiId: FIRST + i,
          title: `样片${FIRST + i}`,
          image: null,
          weekday: (i % 7) + 1,
          time: '12:00',
          collection: following ? 'doing' : i % 2 ? 'doing' : null,
          latestEpisode: null,
          watched: false,
          feeling: null,
        })),
        otherReleases: ids.slice(42, 46).map((id, i) => ({
          id,
          bangumiId: FIRST + 42 + i,
          title: `样片${FIRST + 42 + i}`,
          image: null,
          date: '2027-01-05',
          kind: 'movie',
          episodes: 1,
        })),
      },
    });
  };
  // 慢到占位一定会画出来。
  await context.route(
    /\/api\/(me\/(collections|notes)\?|catalog\?|catalog\/[^/]+$|calendar\?)/,
    async (r) => {
      if (control.gate) await control.gate;
      await new Promise((done) => setTimeout(done, control.delay));
      const instead = control.list?.(r.request().url());
      if (instead) return r.fulfill(instead);
      return r.request().url().includes('/api/calendar') ? calendar(r) : r.fallback();
    },
  );
  await page.goto(origin + '/#' + path);
  await page.getByRole('button', { name: '跳过引导' }).click();
  await page.locator('[role=dialog]').waitFor({ state: 'detached' });
  return { ...lab, page, ids, user, posters, control, wl };
}

const idle = (page) =>
  page.waitForFunction(
    () =>
      !document.querySelector('.motion-page,.motion-hero,.hero-flying,.hero-home') &&
      [...document.querySelectorAll('#main .poster')].filter((p) => {
        const b = p.getBoundingClientRect();
        return b.bottom > 0 && b.top < innerHeight && b.width;
      }).length > 0 &&
      [...document.querySelectorAll('#main .poster')].every((p) => {
        const b = p.getBoundingClientRect();
        if (b.bottom <= 0 || b.top >= innerHeight) return true;
        return p.querySelector('img')?.complete && !p.querySelector('.poster-default');
      }),
  );

/**
 * 从动手那一刻起逐帧看屏幕里的海报，直到新页面读完再多看一会儿。
 * 出现没有作品的占位、已经看过的海报退回团子、图和作品对不上，都记下来。
 */
async function frames(page, act, done = () => idle(page)) {
  await page.evaluate(() => {
    window.known ??= new Map();
    const look = (note) => {
      for (const p of document.querySelectorAll('#main .poster')) {
        const box = p.getBoundingClientRect();
        if (!box.width || box.bottom <= 0 || box.top >= innerHeight) continue;
        const img = p.querySelector('img'),
          id = p.dataset.posterId;
        const shown = !!img?.complete && img.naturalWidth > 0;
        if (shown && id) {
          if ((known.get(id) ?? img.src) !== img.src) note('换成了别的图');
          known.set(id, img.src);
        } else if (!id) note('没有作品的团子占位');
        else if (known.has(id)) note('看过的海报退回团子');
      }
    };
    look(() => {});
    window.flash = { faults: {}, frames: 0, on: true };
    const step = () => {
      if (!flash.on) return;
      flash.frames++;
      const hit = new Set();
      look((text) => hit.add(text));
      for (const text of hit) flash.faults[text] = (flash.faults[text] ?? 0) + 1;
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
  await act();
  await done();
  return page.evaluate(
    () =>
      new Promise((ok) =>
        setTimeout(() => {
          flash.on = false;
          ok(flash);
        }, 200),
      ),
  );
}
const nav = (page, name) => () =>
  page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('button', { name, exact: true })
    .evaluate((b) => b.click());
const arrive = (page, selector) => async () => {
  await page.locator(selector).first().waitFor();
  await page.waitForFunction(() => !document.querySelector('#main [aria-busy=true]'));
  await idle(page);
};
const clean = (result) => {
  assert.ok(result.frames > 5, '没有看到足够的画面');
  assert.deepEqual(result.faults, {});
};

const away = async (page) => {
  await nav(page, '设置')();
  await page.waitForFunction(() => !document.querySelector('#main .poster'));
};
/** 拦住列表，量完等待时的样子再放行。 */
function hold(control) {
  const gate = Promise.withResolvers();
  control.gate = gate.promise;
  return () => {
    control.gate = null;
    gate.resolve();
  };
}
const ids = (page, selector = '#main .poster') =>
  page.locator(selector).evaluateAll((list) => list.map((p) => p.dataset.posterId));
const seat = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('#main .poster')].map((p) => {
      const b = p.getBoundingClientRect();
      return [p.dataset.posterId, Math.round(b.left), Math.round(b.top), Math.round(b.height)];
    }),
  );
const pages = [
  ['找番第二页', '/catalog?page=2', '.catalog-card'],
  ['书架', '/library', '.shelf-card'],
  ['放送表', '/schedule', '.airing-card'],
];

describe('切页时海报不闪', { concurrency: 4 }, () => {
  for (const motion of [false, true])
    for (const [name, path, card] of pages) {
      const title = `${name}${motion ? '' : '，减少动态效果'}`;
      test(`PR-01 点进详情再返回，海报一直在：${title}`, async (t) => {
        const { page } = await site(t, { path, motion });
        await arrive(page, card)();
        const open = () =>
          page
            .locator(`${card} a[href^="#/subject/"], a${card}`)
            .first()
            .evaluate((a) => a.click());
        clean(await frames(page, open, arrive(page, '.detail-poster .poster img')));
        clean(await frames(page, () => page.goBack(), arrive(page, card)));
      });
      test(`PR-02 去别的页面再回来，海报一直在：${title}`, async (t) => {
        const { page } = await site(t, { path, motion });
        await arrive(page, card)();
        await away(page);
        clean(await frames(page, () => page.goBack(), arrive(page, card)));
      });
    }

  for (const width of [1440, 390])
    for (const [name, path, card] of pages)
      test(`PR-03 最新内容没到时只露海报和番名，到了也不跳动：${name} ${width}`, async (t) => {
        const { page, control } = await site(t, { path, width });
        await arrive(page, card)();
        await away(page);
        const release = hold(control);
        await page.goBack();
        const grid = page.locator('#main .is-held[aria-busy=true]');
        await grid.waitFor();
        await idle(page);
        const before = await seat(page);
        const personal =
          '.status-sticker,.catalog-card-mine,.shelf-progress,.shelf-foot,.airing-actions';
        const stale = grid.locator(personal);
        // 找番列表本来就只有公开资料。
        const own = !path.startsWith('/catalog');
        assert.equal((await stale.count()) > 0, own);
        for (const el of await stale.all()) assert.equal(await el.isVisible(), false);
        // 键盘也走不到可能过时的按钮。
        assert.equal(
          await grid
            .locator('.shelf-foot button,.airing-actions button')
            .evaluateAll(
              (list) => list.filter((b) => (b.focus(), document.activeElement === b)).length,
            ),
          0,
        );
        release();
        await page.waitForFunction(() => !document.querySelector('#main [aria-busy=true]'));
        assert.deepEqual(await seat(page), before);
        if (own) assert.ok(await page.locator(personal).first().isVisible());
      });

  test('PR-04 书架换标签再换回来用上次的海报，第一次打开的标签仍先放团子', async (t) => {
    const { page } = await site(t, { path: '/library' });
    await arrive(page, '.shelf-card')();
    const tab = (name) => () =>
      page
        .getByRole('group', { name: '按状态筛选' })
        .getByRole('button', { name })
        .evaluate((b) => b.click());
    const first = await frames(page, tab('看完'));
    assert.ok(first.faults['没有作品的团子占位'] > 3, '第一次打开应先看到团子');
    clean(await frames(page, tab('在看'), arrive(page, '.shelf-card')));
    clean(await frames(page, tab('看完'), arrive(page, '.shelf-card')));
    assert.ok((await ids(page)).every((id) => id >= FIRST + 50));
  });

  test('PR-05 笔记页和其他放送回来时海报也在', async (t) => {
    const { page, db, user, ids: subjects } = await site(t, { path: '/library' });
    for (const id of subjects.slice(0, 3)) {
      const episode = db.prepare('SELECT id FROM episodes WHERE subject_id=?').get(id).id;
      createNote(db, user, {
        subjectId: id,
        episodeId: episode,
        scope: 'episode',
        body: '合成笔记',
        visibility: 'private',
      });
    }
    await page.goto(page.url().replace(/#.*/, '#/library/notes'));
    await arrive(page, '.note-subject-card')();
    await away(page);
    const back = await frames(page, () => page.goBack(), arrive(page, '.note-subject-card'));
    clean(back);
    await page.goto(page.url().replace(/#.*/, '#/schedule'));
    const other = () => page.getByRole('tab', { name: /其他放送/ }).click();
    await page.locator('.airing-card').first().waitFor();
    await other();
    await arrive(page, '.release-row')();
    clean(
      await frames(
        page,
        () => page.locator('.release-title').first().click(),
        arrive(page, '.detail-poster .poster img'),
      ),
    );
  });

  test('PR-06 在详情改成看完后返回，在看里马上没有它，其余海报不闪', async (t) => {
    const { page, control } = await site(t, { path: '/library' });
    await arrive(page, '.shelf-card')();
    const [gone] = await ids(page);
    await page.locator('.shelf-card-link').first().click();
    await arrive(page, '.detail-poster .poster img')();
    await page.getByRole('button', { name: /追番状态/ }).click();
    await Promise.all([
      page.waitForResponse((r) => r.request().method() === 'PUT' && r.ok()),
      page.getByRole('menuitemradio', { name: '看完' }).click(),
    ]);
    const release = hold(control);
    await page.goBack();
    await page.locator('#main .is-held').waitFor();
    assert.ok(!(await ids(page)).includes(gone));
    release();
    await arrive(page, '.shelf-card')();
    assert.ok(!(await ids(page)).includes(gone));
  });

  test('PR-07 换号后不出现上个账号的书架，等待时只有团子', async (t) => {
    const { page, db, signIn, control, ids: subjects } = await site(t, { path: '/library' });
    await arrive(page, '.shelf-card')();
    await away(page);
    const other = await signIn('poster_b');
    setCollection(db, other, subjects[55], { status: 'doing' });
    await page.evaluate(() => dispatchEvent(new Event('focus')));
    await page.getByRole('button', { name: '跳过引导' }).click();
    await page.locator('[role=dialog]').waitFor({ state: 'detached' });
    const release = hold(control);
    await page.goBack();
    await page.locator('.poster-grid-skeleton').waitFor();
    assert.equal(await page.locator('.shelf-card').count(), 0);
    release();
    await arrive(page, '.shelf-card')();
    assert.deepEqual(await ids(page), [String(FIRST + 55)]);
  });

  test('PR-08 重读失败时照实报错并可重试，不拿旧内容冒充', async (t) => {
    const { page, control } = await site(t, { path: '/library' });
    await arrive(page, '.shelf-card')();
    await away(page);
    control.list = (url) =>
      url.includes('/collections') && { status: 500, json: { error: '合成故障' } };
    await page.goBack();
    await page.getByRole('alert').filter({ hasText: '合成故障' }).waitFor();
    assert.equal(await page.locator('.shelf-card').count(), 0);
    control.list = null;
    clean(
      await frames(
        page,
        () => page.getByRole('button', { name: '重试' }).click(),
        arrive(page, '.shelf-card'),
      ),
    );
  });

  test('PR-09 坏图能重试，成功后回来不再退回团子，缺图一直是团子', async (t) => {
    const { page, control, posters } = await site(t, { path: '/settings' });
    const tries = new Map();
    control.poster = (id) => {
      tries.set(id, (tries.get(id) ?? 0) + 1);
      // 第一部先返回读不出的图，第二部确实没有海报。
      if (id === FIRST && tries.get(id) === 1)
        return { contentType: 'image/jpeg', body: 'not an image' };
      return id === FIRST + 1 && { status: 404, json: { error: '海报不存在' } };
    };
    await page.goto(page.url().replace(/#.*/, '#/catalog'));
    const poster = (n) => page.locator(`#main [data-poster-id="${FIRST + n}"]`);
    const settled = () =>
      page.waitForFunction(
        (id) =>
          document.querySelector(`[data-poster-id="${id + 1}"][data-poster-state=none]`) &&
          document.querySelector(`[data-poster-id="${id + 2}"] img`),
        FIRST,
      );
    await settled();
    await poster(0).locator('.poster-retry').click();
    await poster(0).locator('img').waitFor();
    assert.equal(tries.get(FIRST), 2);
    await away(page);
    const back = await frames(page, () => page.goBack(), settled);
    assert.deepEqual(back.faults, {});
    assert.equal(tries.get(FIRST), 2, '看过的海报不重新请求');
    assert.equal(await poster(1).locator('.poster-default').isVisible(), true);
    assert.equal(posters.filter((id) => id === FIRST + 2).length, 1);
  });

  for (const [name, path] of [
    ['追番第一页', '/library'],
    ['找番第二页', '/catalog?page=2'],
  ])
    test(`PR-10 进出批量整理时眼前的海报不重建、不闪：${name}`, async (t) => {
      const { page } = await site(t, { path, bulk: true });
      await arrive(page, '.wl-cell')();
      const card = await page.locator('#main .poster').first().elementHandle();
      const top = () => card.evaluate((p) => Math.round(p.getBoundingClientRect().top));
      const at = await top();
      const press = (name) => () =>
        page.getByRole('button', { name, exact: true }).evaluate((b) => b.click());
      const normal = await page.locator('.wl-cell').count();
      const count = (test) => () => page.waitForFunction(test, normal);
      clean(
        await frames(
          page,
          press('批量整理'),
          count((n) => document.querySelectorAll('.wl-pick').length > n),
        ),
      );
      assert.ok(Math.abs((await top()) - at) <= 2, '海报跳开了');
      clean(
        await frames(
          page,
          press('取消选择'),
          count((n) => document.querySelectorAll('.wl-cell').length === n),
        ),
      );
      assert.equal(await card.evaluate((p) => p.isConnected), true, '海报被拆掉重建');
    });

  test('PR-11 片单能力晚到时，摆好的海报不重建也不重复请求', async (t) => {
    const gate = Promise.withResolvers();
    const { page, posters } = await site(t, { path: '/library', bulk: true, ready: gate.promise });
    await arrive(page, '.shelf-card')();
    assert.equal(await page.locator('.wl-cell').count(), 0);
    const card = await page.locator('#main .poster').first().elementHandle();
    gate.resolve();
    await page.locator('.wl-cell').first().waitFor();
    assert.equal(await card.evaluate((p) => p.isConnected), true);
    assert.equal(new Set(posters).size, posters.length, '同一张海报请求了两次');
  });

  test('PR-12 在看是空的时，再回书架直接显示全部', async (t) => {
    const { page, db, user, ids: subjects } = await site(t, { path: '/settings' });
    for (const id of subjects.slice(0, 50)) setCollection(db, user, id, { status: 'wish' });
    await page.goto(page.url().replace(/#.*/, '#/library'));
    await arrive(page, '.shelf-card')();
    await away(page);
    clean(await frames(page, () => page.goBack(), arrive(page, '.shelf-card')));
    // 离开时在看又有了，回来要回到在看。
    await away(page);
    setCollection(db, user, subjects[3], { status: 'doing' });
    await page.goBack();
    await page.waitForFunction(() => document.querySelectorAll('.shelf-card').length === 1);
    assert.deepEqual(await ids(page), [String(FIRST + 3)]);
  });
});
