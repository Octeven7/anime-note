import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { laboratory, launch, webBundle } from './companion-lab.mjs';
import { storeBundle } from '../server/catalog.mjs';
import { createNote, getNote, publishNote, saveDraft, LOCAL_USER_ID } from '../server/personal.mjs';

let browser, bundle;
before(async () => {
  bundle = await webBundle();
  browser = await launch();
});
after(async () => {
  await browser?.close();
});

const LONG = [
  '看完之后隔了两天才动笔。每一集都像结局，又都没有真正结束。',
  '前半部分节奏很慢，镜头愿意停在走廊、便利店和海边。',
  '## 关于第二部分',
  '从第 12 话开始，线索突然收紧。',
  '> 我不是想让时间停下来，只是想让你晚一点走。',
  '这句是全篇的核心。',
  '- 反派的动机交代得太晚\n- 第 18 话的作画掉了',
  '总的来说，优点远远盖过缺点。',
].join('\n\n');

async function open(t, { width = 1440, theme = 'light' } = {}) {
  const lab = await laboratory(t, browser, bundle, { secondEpisode: true });
  const { client: page, db, choice, origin } = lab;
  await page.setViewportSize({ width, height: 900 });
  await page.addInitScript((value) => {
    localStorage.setItem('paper-screen:welcome:v1:local', 'done');
    localStorage.setItem('paper-screen:theme', value);
  }, theme);
  const write = (note) => {
    const made = createNote(db, LOCAL_USER_ID, { subjectId: choice.subjectId, ...note });
    publishNote(db, LOCAL_USER_ID, made.id, { expectedVersion: made.version });
    return made.id;
  };
  return { ...lab, page, write, go: (path) => page.goto(origin + '/#' + path) };
}
const type = (locator) =>
  locator.evaluate((el) => {
    const s = getComputedStyle(el);
    return { size: s.fontSize, line: s.lineHeight, spacing: s.letterSpacing };
  });
async function read(page, kind) {
  await page.locator('.note-subject-card').first().click();
  await page.locator('.note-index-row summary').first().click();
  await page
    .locator('.note-index-row[open] ' + kind)
    .first()
    .waitFor();
}

for (const theme of ['light', 'dark'])
  test('TYPE-01 选中的观感有自己的底色，文字看得清 ' + theme, async (t) => {
    const { page, write, go, choice } = await open(t, { theme });
    write({ scope: 'episode', episodeId: choice.episodeId, body: '雨声', feeling: 'good' });
    await go('/library/notes');
    await read(page, '.note-card');
    await page.getByRole('button', { name: '编辑 / 可见性' }).click();
    const options = page.locator('.feel-option');
    await options.first().waitFor();
    const surface = await options.first().evaluate((el) => getComputedStyle(el).backgroundColor);
    for (const [index, name] of ['awful', 'weak', 'fair', 'good', 'master'].entries()) {
      const option = options.nth(index);
      if ((await option.getAttribute('aria-pressed')) !== 'true') await option.click();
      const got = await option.evaluate((el, name) => {
        const probe = document.createElement('i');
        probe.style.background = `var(--${name}-bg)`;
        document.body.append(probe);
        const expected = getComputedStyle(probe).backgroundColor;
        probe.remove();
        const level = (color) => {
          const [r, g, b] = color
            .match(/[\d.]+/g)
            .map((v) => v / 255)
            .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const s = getComputedStyle(el);
        const [hi, lo] = [level(s.color), level(s.backgroundColor)].sort((a, b) => b - a);
        return { expected, background: s.backgroundColor, contrast: (hi + 0.05) / (lo + 0.05) };
      }, name);
      assert.equal(got.background, got.expected, name + ' 没有用自己的底色');
      assert.ok(got.contrast >= 4.5, name + ' 对比度只有 ' + got.contrast.toFixed(2));
    }
    // 换选后，前一个恢复成普通按钮
    assert.equal(
      await options.first().evaluate((el) => getComputedStyle(el).backgroundColor),
      surface,
    );
  });

for (const width of [1440, 390])
  test('TYPE-02 长文分得出段落归属，写、预览、展开字号一致 ' + width, async (t) => {
    const { page, write, go } = await open(t, { width });
    write({ scope: 'overall', body: LONG });
    await go('/library/reviews');
    await read(page, '.prose-note');
    const prose = page.locator('.note-index-row[open] .prose-note');
    const gaps = await prose.evaluate((el) =>
      [...el.children].map((node, i, all) => ({
        tag: node.tagName,
        above: i ? node.getBoundingClientRect().top - all[i - 1].getBoundingClientRect().bottom : 0,
      })),
    );
    for (const [i, { tag, above }] of gaps.entries()) {
      if (!i) continue;
      const afterHeading = gaps[i - 1].tag === 'H2';
      assert.ok(above >= (afterHeading ? 4 : 10), `${gaps[i - 1].tag} 和 ${tag} 只隔 ${above}px`);
      if (tag === 'H2') assert.ok(above >= gaps[i + 1].above * 2, '小标题应离上文远、离下文近');
    }
    const reading = await type(prose);
    await page.getByRole('button', { name: '编辑 / 可见性' }).click();
    const area = page.getByLabel('感想正文');
    assert.deepEqual(await type(area), reading, '编辑框');
    await page.getByRole('button', { name: '预览' }).click();
    assert.deepEqual(await type(page.locator('.markdown-editor .prose-note')), reading, '预览');
    assert.ok(parseFloat(reading.size) >= 16, 'iOS 小于 16px 会自动放大页面');
  });

test('TYPE-03 编辑框随正文长高，有上限，工具栏留在屏幕里', async (t) => {
  const { page, write, go } = await open(t);
  write({ scope: 'overall', body: '短' });
  await go('/library/reviews');
  await read(page, '.prose-note');
  await page.getByRole('button', { name: '编辑 / 可见性' }).click();
  const area = page.getByLabel('感想正文');
  const height = () => area.evaluate((el) => el.getBoundingClientRect().height);
  assert.equal(await height(), 160);
  await area.fill(LONG);
  const long = await height();
  assert.ok(long > 300, '长文仍挤在 ' + long + 'px 里');
  await area.fill(Array(20).fill(LONG).join('\n\n'));
  assert.ok((await height()) <= 900 * 0.6 + 1);
  assert.equal(
    await page.locator('.drawer-scroll').evaluate((el) => el.scrollWidth - el.clientWidth),
    0,
  );
});

test('TYPE-04 时间用正文字体，数字等宽', async (t) => {
  const { page, write, go, choice } = await open(t);
  write({
    scope: 'episode',
    episodeId: choice.episodeId,
    body: '',
    scenes: [
      { time: '09:59', text: '雨停' },
      { time: '10:11', text: '车进站' },
    ],
  });
  await go('/library/notes');
  await read(page, '.scene-line');
  const widths = await page
    .locator('.scene-line .timestamp')
    .evaluateAll((all) => all.map((el) => el.getBoundingClientRect().width));
  assert.equal(widths[0], widths[1], '同样位数的时间应一样宽');
  await page.getByRole('button', { name: '编辑 / 可见性' }).click();
  await page.locator('.scene-editor').first().waitFor();
  const styles = await page.evaluate(() => {
    const look = (el) => {
      const s = getComputedStyle(el);
      return [s.fontFamily === getComputedStyle(document.body).fontFamily, s.fontVariantNumeric];
    };
    // 放送表的两种时间不在这一页，直接按类名核对样式
    const sample = (className) => {
      const el = document.createElement('span');
      el.className = className;
      document.body.append(el);
      const result = look(el);
      el.remove();
      return result;
    };
    return {
      scene: look(document.querySelector('.scene-line .timestamp')),
      insert: look(document.querySelector('.toolbar .timestamp input')),
      edit: look(document.querySelector('.scene-editor input')),
      airing: sample('airing-time'),
      release: sample('release-date'),
    };
  });
  for (const [name, style] of Object.entries(styles))
    assert.deepEqual(style, [true, 'tabular-nums'], name);
});

for (const width of [1440, 390])
  test('TYPE-05 笔记行显示观感，搜索词带进作品，可一键看全部 ' + width, async (t) => {
    const { page, write, go, choice, errors } = await open(t, { width });
    const episode = (body, feeling, episodeId = choice.episodeId) =>
      write({ scope: 'episode', episodeId, body, feeling });
    episode('末班车开走后，站台只剩雨声。', 'good');
    episode('末班车那段配乐又出现了。', 'masterpiece');
    episode('这一话没有提到车。', null, 'bgm-episode-103');
    const requests = [];
    page.on('request', (r) => {
      const url = new URL(r.url());
      if (url.pathname.startsWith('/api/me/notes')) requests.push(url);
    });
    await go('/library/notes');
    const box = page.getByLabel('搜索笔记正文');
    await box.fill('末班车');
    await box.press('Enter');
    await page.waitForFunction(() =>
      document.querySelector('.note-subject-info')?.innerText.includes('2 条'),
    );
    await page.locator('.note-subject-card').click();
    const rows = page.locator('.note-index-row');
    await rows.first().waitFor();
    assert.equal(await box.inputValue(), '末班车', '进到作品里搜索词不应丢失');
    assert.equal(await rows.count(), 2);
    assert.deepEqual((await rows.locator('summary .feel').allInnerTexts()).sort(), [
      '好看',
      '神回',
    ]);
    assert.ok(
      requests.every((url) => url.pathname === '/api/me/notes'),
      '显示观感不应逐条请求详情',
    );
    // 展开后观感只出现一次
    await rows.first().locator('summary').click();
    await rows.first().locator('.note-card').waitFor();
    assert.equal(await rows.first().locator('.feel:visible').count(), 1);
    // 清除后看到全部，没有观感的那条不留空位
    await page.getByRole('button', { name: '清除搜索' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.note-index-row').length === 3);
    assert.equal(await box.inputValue(), '');
    assert.equal(await page.getByRole('button', { name: '清除搜索' }).count(), 0);
    assert.equal(await rows.locator('summary .feel').count(), 2);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
      0,
      '出现横向滚动',
    );
    // 返回番剧列表，原来的搜索还在
    await page.getByRole('button', { name: /返回番剧笔记/ }).click();
    assert.equal(await box.inputValue(), '末班车');
    assert.deepEqual(errors, []);
  });

// ---- 以下对应 2026-12-28 复核发现的三个问题 ----
const LONG_TITLES = {
  英文: 'VioletEvergardenOrchestra2026',
  混排: '紫罗兰永恒花园VioletEvergarden京都アニメーション2026年全曲コンサート感想',
  数字: '1234567890'.repeat(6),
  超长: 'a'.repeat(200),
};
const settle = async (check, message) => {
  const deadline = Date.now() + 6000;
  let last;
  while (Date.now() < deadline) {
    last = await check();
    if (last === true) return;
    await new Promise((done) => setTimeout(done, 25));
  }
  assert.fail(message + '：' + JSON.stringify(last));
};
const inNotes = async (page, go) => {
  await go('/library/notes');
  await page.locator('.note-subject-card').first().click();
  await page.locator('.note-index-row').first().waitFor();
};
/** 一行笔记实际看得见的内容。feels 包含标题行和展开的卡片 */
const look = (row) =>
  row.evaluate((el) => {
    const text = (node) => node.innerText.trim();
    const seen = (selector) =>
      [...el.querySelectorAll(selector)].filter((node) => node.checkVisibility()).map(text);
    return {
      head: seen('summary > .feel'),
      feels: seen('.feel'),
      title: text(el.querySelector('summary > span:last-child')),
      body: seen('.note-card .prose-note').join('\n'),
    };
  });
const shows = (row, { feel, body, title }) =>
  settle(
    async () => {
      const got = await look(row);
      const feels = feel ? [feel] : [];
      const same =
        String(got.head) === String(feels) &&
        String(got.feels) === String(feels) &&
        (body === undefined || got.body === body) &&
        (title === undefined || got.title === title);
      return same || got;
    },
    '应显示 ' + JSON.stringify({ feel, body, title }),
  );
/** 另一处保存了同一条笔记 */
const edit = (db, id, content, user = LOCAL_USER_ID) =>
  saveDraft(db, user, id, { ...content, expectedVersion: getNote(db, user, id).version });
/**
 * 拦住下一个符合条件的请求。before：放行后才去读，拿到新内容。after：先读好旧内容，放行后才送到。
 * 不用 route 的 times：用完后 Playwright 会撤掉拦截，把扣住的请求提前放走。
 */
async function hold(page, match, when) {
  let open, arrived, finish;
  const gate = new Promise((done) => (open = done));
  const caught = new Promise((done) => (arrived = done));
  const finished = new Promise((done) => (finish = done));
  let used = false;
  await page.route(
    (url) => match(url),
    async (route) => {
      if (used) return route.fallback();
      used = true;
      const response = when === 'after' ? await route.fetch() : null;
      arrived();
      await gate;
      await (response ? route.fulfill({ response }) : route.continue()).then(
        () => finish(''),
        (error) => finish(error.message),
      );
    },
  );
  return {
    caught,
    async release() {
      open();
      assert.doesNotMatch(await finished, /already handled/, '请求被提前放走，没有测到迟到');
    },
  };
}
const isDetail = (id) => (url) => url.pathname === '/api/me/notes/' + id;
const isList = (url) =>
  url.pathname === '/api/me/notes' && url.searchParams.get('view') === 'index';

test('TYPE-06 另一个标签页改了观感再取消，展开后都是最新的，收起不退回旧观感', async (t) => {
  const { page: a, db, write, go, choice, errors, origin } = await open(t);
  const id = write({
    scope: 'episode',
    episodeId: choice.episodeId,
    title: '雨夜',
    body: '旧正文',
    feeling: 'good',
  });
  const details = [];
  a.on('request', (r) => isDetail(id)(new URL(r.url())) && details.push(r.url()));
  await inNotes(a, go);
  const row = a.locator('.note-index-row');
  await shows(row, { feel: '好看', title: '雨夜' });
  assert.equal(details.length, 0, '列表不应逐条读取详情');

  // 第二个标签页走真实编辑器，等自动保存
  const b = await a.context().newPage();
  await b.goto(origin + '/#/library/notes');
  await read(b, '.note-card');
  await b.getByRole('button', { name: '编辑 / 可见性' }).click();
  const change = async (option, body, feeling) => {
    await b.locator('.feel-option', { hasText: option }).click();
    await b.getByLabel('感想正文').fill(body);
    await settle(() => {
      const { draft } = getNote(db, LOCAL_USER_ID, id);
      return (draft.body === body && draft.feeling === feeling) || draft;
    }, '草稿没有自动保存');
  };

  await change('神回', '新正文', 'masterpiece');
  await row.locator('summary').click();
  await shows(row, { feel: '神回', body: '新正文' });
  await row.locator('summary').click();
  await shows(row, { feel: '神回', body: '' });

  // 再点一次选中的观感就是取消。取消后不能退回以前的任何一个
  await change('神回', '第三稿', null);
  await row.locator('summary').click();
  await shows(row, { feel: null, body: '第三稿' });
  await row.locator('summary').click();
  await shows(row, { feel: null, body: '' });

  await change('一般', '第四稿', 'fair');
  await row.locator('summary').click();
  await shows(row, { feel: '一般', body: '第四稿' });
  assert.equal(details.length, 3, '每次展开只读一次详情');
  assert.deepEqual(errors, []);
});

test('TYPE-07 收起后迟到的旧详情不生效，重新读取时先显示已知的最新观感', async (t) => {
  const { page, db, write, go, choice } = await open(t);
  const id = write({
    scope: 'episode',
    episodeId: choice.episodeId,
    body: '旧正文',
    feeling: 'good',
  });
  await inNotes(page, go);
  const row = page.locator('.note-index-row');
  const summary = row.locator('summary');
  const old = await hold(page, isDetail(id), 'after');
  await summary.click();
  await old.caught;
  await summary.click();
  edit(db, id, { body: '新正文', feeling: 'masterpiece' });
  await summary.click();
  await shows(row, { feel: '神回', body: '新正文' });
  await old.release();
  await page.waitForTimeout(200);
  await shows(row, { feel: '神回', body: '新正文' });
  await summary.click();

  // 再展开时详情还没到，标题行不能闪回列表里的「好看」
  const slow = await hold(page, isDetail(id), 'before');
  await summary.click();
  await slow.caught;
  await shows(row, { feel: '神回', body: '' });
  await slow.release();
  await shows(row, { feel: '神回', body: '新正文' });
});

// 改动另一条笔记会让列表和已展开的详情同时重读，两边到达先后不定
for (const [name, listWhen, detailWhen, first] of [
  ['新列表先到，旧详情后到', 'before', 'after', 'list'],
  ['旧详情先到，新列表后到', 'before', 'after', 'detail'],
  ['新详情先到，旧列表后到', 'after', 'before', 'detail'],
])
  test('TYPE-08 列表和详情一起重读，' + name + '，观感和正文仍是同一版', async (t) => {
    const { page, db, write, go, choice } = await open(t);
    const id = write({
      scope: 'episode',
      episodeId: choice.episodeId,
      title: '被改的',
      body: '旧正文',
      feeling: 'good',
    });
    const other = createNote(db, LOCAL_USER_ID, {
      subjectId: choice.subjectId,
      scope: 'episode',
      episodeId: 'bgm-episode-103',
      title: '另一条',
      body: '公开',
      isPublic: true,
    });
    publishNote(db, LOCAL_USER_ID, other.id, { expectedVersion: other.version, spoiler: false });
    await inNotes(page, go);
    const row = page.locator('.note-index-row').filter({ hasText: '被改的' });
    const another = page.locator('.note-index-row').filter({ hasText: '另一条' });
    await row.locator('summary').click();
    await shows(row, { feel: '好看', body: '旧正文' });
    await another.locator('summary').click();
    const list = await hold(page, isList, listWhen);
    const detail = await hold(page, isDetail(id), detailWhen);
    await another.getByRole('button', { name: '撤回公开' }).click();
    await Promise.all([list.caught, detail.caught]);
    edit(db, id, { body: '新正文', feeling: null });
    const [early, late] = first === 'list' ? [list, detail] : [detail, list];
    await early.release();
    await page.waitForTimeout(250);
    await late.release();
    await page.waitForTimeout(150);
    await shows(row, { feel: null, body: '新正文', title: '被改的' });
    await row.locator('summary').click();
    await shows(row, { feel: null, body: '', title: '被改的' });
  });

for (const [name, notice] of [
  [
    '再次展开',
    async (page, row) => {
      await row.locator('summary').click();
      await row.locator('summary').click();
    },
  ],
  ['切回标签页', (page) => page.evaluate(() => window.dispatchEvent(new Event('focus')))],
])
  test('TYPE-09 别处换了账号，' + name + '时前一个人的观感和标题不留在页面上', async (t) => {
    const lab = await laboratory(t, browser, bundle, { invite: true });
    const { client: page, db, choice, origin, signIn } = lab;
    const write = (user, title, feeling) =>
      createNote(db, user, {
        subjectId: choice.subjectId,
        scope: 'episode',
        episodeId: choice.episodeId,
        title,
        body: title + '的正文',
        feeling,
      }).id;
    const enter = async () => {
      await page.getByRole('button', { name: '跳过引导' }).click();
      await page.locator('.note-subject-card').click();
    };
    const a = await signIn('reader_a');
    const mine = write(a, '甲的笔记', 'good');
    await page.goto(origin + '/#/library/notes');
    await enter();
    const row = page.locator('.note-index-row');
    await shows(row, { feel: '好看', title: '甲的笔记' });
    edit(db, mine, { feeling: 'masterpiece' }, a);
    await row.locator('summary').click();
    await shows(row, { feel: '神回', title: '甲的笔记' });
    const b = await signIn('reader_b');
    const theirs = write(b, '乙的笔记', null);
    await notice(page, row);
    await page.waitForFunction(() => !document.body.innerText.includes('甲的笔记'));
    await enter();
    await shows(row, { feel: null, title: '乙的笔记' });
    await row.locator('summary').click();
    await shows(row, { feel: null, title: '乙的笔记', body: '乙的笔记的正文' });
    // 只看不改，两边保存的内容都没动
    assert.equal(getNote(db, a, mine).draft.feeling, 'masterpiece');
    assert.equal(getNote(db, b, theirs).version, 1);
  });

/**
 * 实际画出来的溢出：页面、抽屉、搜索框、笔记行里，有没有东西超出容器或屏幕。
 * 0.4.0 的顶栏在 320 宽本来就超出屏幕，那时只看各个部件。
 */
const overflow = (page) =>
  page.evaluate(() => {
    const bad = [];
    const page = document.documentElement;
    if (innerWidth >= 360 && page.scrollWidth > innerWidth)
      bad.push(`页面 ${page.scrollWidth}/${innerWidth}`);
    for (const el of document.querySelectorAll(
      '.note-search, .search-box, .notes-reader, .drawer-scroll, .note-index-row, .note-index-row > summary',
    )) {
      if (!el.checkVisibility()) continue;
      const box = el.getBoundingClientRect();
      const name = el.className || el.tagName;
      if (el.scrollWidth > el.clientWidth) bad.push(`${name} ${el.scrollWidth}/${el.clientWidth}`);
      if (box.right > innerWidth + 0.5) bad.push(`${name} 右边到 ${box.right}`);
      for (const child of el.children)
        if (child.checkVisibility() && child.getBoundingClientRect().right > box.right + 0.5)
          bad.push(`${name} 里的 ${child.className || child.tagName} 超出`);
    }
    return bad;
  });
/** 文字画成了几行 */
const lines = (locator) =>
  locator.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
  });

const WIDTHS = [320, 360, 375, 390, 1440];
for (const width of WIDTHS)
  test('TYPE-10 五处笔记搜索在搜索前、生效时、清除后都不溢出 ' + width, async (t) => {
    const { page, write, go, choice, errors } = await open(t, { width });
    write({
      scope: 'episode',
      episodeId: choice.episodeId,
      title: '雨',
      body: '关键词',
      feeling: 'good',
    });
    write({ scope: 'overall', title: '雨', body: '关键词' });
    const round = async (where, scope = 'main') => {
      const form = page.locator(scope + ' .note-search').filter({ visible: true });
      const box = form.getByLabel('搜索笔记正文');
      const submit = form.getByRole('button', { name: '检索' });
      const clear = form.getByRole('button', { name: '清除搜索' });
      await box.waitFor();
      const size = async (state) => {
        assert.deepEqual(await overflow(page), [], `${where} ${state}`);
        assert.equal(await lines(submit), 1, `${where} ${state}「检索」换行了`);
        const height = (await submit.boundingBox()).height;
        const { width: room } = await box.boundingBox();
        assert.ok(room >= 100, `${where} ${state}输入框只剩 ${room}px`);
        return height;
      };
      const before = await size('搜索前');
      await box.fill('关键词');
      await box.press('Enter');
      await clear.waitFor();
      assert.equal(await size('搜索生效'), before, where + ' 搜索后按钮变高了');
      const target = await clear.boundingBox();
      assert.ok(target.width >= 36 && target.height >= 36, where + ' 清除按钮太小');
      await clear.click();
      await clear.waitFor({ state: 'detached' });
      assert.equal(await box.evaluate((el) => el === document.activeElement), true, '焦点丢了');
      assert.equal(await size('清除后'), before);
    };
    await go('/library/notes');
    await round('番剧列表');
    // 带着搜索词进作品，一进去就是生效状态
    await page.getByLabel('搜索笔记正文').fill('关键词');
    await page.getByLabel('搜索笔记正文').press('Enter');
    await page.getByRole('button', { name: '清除搜索' }).waitFor();
    await page.locator('.note-subject-card').click();
    await page.locator('.note-index-row').waitFor();
    assert.deepEqual(await overflow(page), [], '带词进作品');
    await round('作品内笔记');
    await go('/library/reviews');
    await round('总评列表');
    await page.locator('.note-subject-card').click();
    await round('作品内总评');
    await go('/subject/' + choice.subjectId);
    await page
      .getByRole('navigation', { name: '作品内容' })
      .getByRole('button', { name: /笔记/ })
      .click();
    await round('作品详情');
    await page.locator('.note-index-row summary').first().click();
    await page.getByRole('button', { name: '编辑 / 可见性' }).click();
    await round('写手记抽屉', '.recorder');
    assert.deepEqual(errors, []);
  });

test('TYPE-11 搜索框和清除按钮各是各的控件，只用键盘也能搜索和清除', async (t) => {
  const { page, write, go, choice } = await open(t, { width: 390 });
  write({ scope: 'episode', episodeId: choice.episodeId, body: '关键词' });
  await go('/library/notes');
  const box = page.getByRole('textbox', { name: '搜索笔记正文', exact: true });
  const clear = page.getByRole('button', { name: '清除搜索', exact: true });
  await box.focus();
  await page.keyboard.type('关键词');
  await page.keyboard.press('Enter');
  await clear.waitFor();
  assert.equal(await clear.evaluate((el) => el.closest('label')), null, '按钮不应包在输入框标签里');
  assert.deepEqual(await box.evaluate((el) => [...el.labels].map((l) => l.control === el)), [true]);
  assert.equal(await clear.getAttribute('type'), 'button');
  await page.keyboard.press('Tab');
  assert.equal(await clear.evaluate((el) => el === document.activeElement), true);
  assert.notEqual(await clear.evaluate((el) => getComputedStyle(el).outlineStyle), 'none');
  await page.keyboard.press('Enter');
  await clear.waitFor({ state: 'detached' });
  assert.equal(await box.inputValue(), '');
  assert.equal(await box.evaluate((el) => el === document.activeElement), true);
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), '检索');
  // 点放大镜仍会进到输入框
  await page.locator('.search-box svg').first().click();
  assert.equal(await box.evaluate((el) => el === document.activeElement), true);
});

for (const width of WIDTHS)
  test('TYPE-12 长标题完整换行，话数和观感不被挤压 ' + width, async (t) => {
    const { page, write, go, choice } = await open(t, { width });
    const note = (title, feeling) =>
      write({ scope: 'episode', episodeId: choice.episodeId, title, body: '关键词', feeling });
    note('雨', 'good');
    note('', 'good');
    for (const title of Object.values(LONG_TITLES)) {
      note(title, 'good');
      note(title, null);
    }
    // 让搜索前后条数不同，避免在旧列表尚未撤下时就开始量尺寸。
    write({ scope: 'episode', episodeId: choice.episodeId, title: '番外', body: '额外记录' });
    await inNotes(page, go);
    const check = async (state, expected) => {
      const rows = page.locator('.note-index-row');
      await settle(
        async () => (await rows.count()) === expected,
        state + ' 应有 ' + expected + ' 条',
      );
      assert.deepEqual(await overflow(page), [], state);
      const all = await rows.locator('summary').evaluateAll((summaries) =>
        summaries.map((summary) => {
          const rects = (node) => {
            const range = document.createRange();
            range.selectNodeContents(node);
            return [...range.getClientRects()];
          };
          const box = summary.getBoundingClientRect();
          const [label, feel, title] = [
            summary.querySelector('.note-episode-label'),
            summary.querySelector('.feel'),
            summary.lastElementChild,
          ];
          const style = getComputedStyle(title);
          const parts = [label, feel, title].filter(Boolean).map((n) => n.getBoundingClientRect());
          return {
            title: title.textContent,
            size: style.fontSize,
            // 每一段文字都画在这一行里，没有被裁掉或加省略号
            drawn: rects(title).every((r) => r.right <= box.right + 0.5 && r.left >= box.left),
            hidden:
              title.scrollWidth > title.clientWidth + 1 && title.clientWidth > 0
                ? '超宽'
                : style.overflow !== 'visible' || style.textOverflow !== 'clip'
                  ? '裁剪'
                  : '',
            ordered: parts.every((part, i) => !i || part.left >= parts[i - 1].right),
            single: [label, feel]
              .filter(Boolean)
              .every(
                (n) => n.getBoundingClientRect().height < 36 && n.scrollWidth <= n.clientWidth,
              ),
            feel: feel?.innerText.trim() ?? '',
          };
        }),
      );
      const titles = [...Object.values(LONG_TITLES), '雨'];
      for (const title of titles)
        assert.ok(
          all.some((row) => row.title === title),
          state + ' 标题不完整',
        );
      assert.equal(all.filter((row) => row.feel === '好看').length, 6);
      for (const row of all) {
        const { size, drawn, hidden, ordered, single } = row;
        assert.deepEqual(
          { size, drawn, hidden, ordered, single },
          { size: all[0].size, drawn: true, hidden: '', ordered: true, single: true },
          state + ' ' + row.title.slice(0, 30),
        );
      }
    };
    await check('搜索前', 11);
    const box = page.getByLabel('搜索笔记正文');
    await box.fill('关键词');
    await box.press('Enter');
    await page.getByRole('button', { name: '清除搜索' }).waitFor();
    await check('搜索生效', 10);
    // 展开后也不溢出
    const target = page.locator('.note-index-row').filter({ hasText: LONG_TITLES.英文 }).first();
    await target.locator('summary').click();
    await target.locator('.note-card').waitFor();
    assert.deepEqual(await overflow(page), [], '展开长标题');
    await page.getByRole('button', { name: '清除搜索' }).click();
    await check('清除后', 11);
  });

test('TYPE-13 换作品时搜索词跟着外层走，作品里清除或改搜不影响返回', async (t) => {
  const { page, db, write, go, choice, errors } = await open(t);
  const second = storeBundle(db, {
    subject: { id: 201, type: 2, name: '另一部动画', eps: 1 },
    episodes: [{ id: 202, sort: 1, type: 0, name: '一话' }],
    characters: [],
    persons: [],
  });
  const one = { scope: 'episode', episodeId: choice.episodeId };
  const two = { scope: 'episode', episodeId: 'bgm-episode-202', subjectId: second };
  write({ ...one, title: '甲一', body: '末班车开走了' });
  write({ ...one, title: '甲二', body: '只有雨声' });
  write({ ...two, title: '乙一', body: '末班车又来了' });
  write({ ...two, title: '乙二', body: '晴天' });
  await go('/library/notes');
  const box = page.getByLabel('搜索笔记正文');
  const titles = (expected) =>
    settle(async () => {
      const got = await page.locator('.note-index-row summary > span:last-child').allInnerTexts();
      return String(got.sort()) === String(expected) || got;
    }, '应列出 ' + expected);
  const card = (name) => page.locator('.note-subject-card').filter({ hasText: name });
  const back = () => page.getByRole('button', { name: /返回番剧笔记/ }).click();
  await box.fill('末班车');
  await box.press('Enter');
  await card('测试动画').filter({ hasText: '1 条' }).click();
  await titles(['甲一']);
  await page.getByRole('button', { name: '清除搜索' }).click();
  await titles(['甲一', '甲二']);
  await back();
  assert.equal(await box.inputValue(), '末班车');
  await card('另一部动画').filter({ hasText: '1 条' }).click();
  assert.equal(await box.inputValue(), '末班车');
  await titles(['乙一']);
  await box.fill('晴天');
  await box.press('Enter');
  await titles(['乙二']);
  await back();
  assert.equal(await box.inputValue(), '末班车');
  await card('测试动画').filter({ hasText: '1 条' }).click();
  await titles(['甲一']);
  // 外层清除后，再进作品就是全部
  await back();
  await page.getByRole('button', { name: '清除搜索' }).click();
  await card('另一部动画').filter({ hasText: '2 条' }).click();
  assert.equal(await box.inputValue(), '');
  await titles(['乙一', '乙二']);
  assert.deepEqual(errors, []);
});

for (const [width, height] of [
  [390, 844],
  [390, 460],
  [360, 640],
  [1440, 900],
])
  test(`TYPE-14 连续输入长文后底栏能保存，往回滚能找到工具栏 ${width}x${height}`, async (t) => {
    const { page, db, write, go, choice } = await open(t, { width });
    const id = write({ scope: 'episode', episodeId: choice.episodeId, body: '开头' });
    await go('/library/notes');
    await read(page, '.note-card');
    await page.getByRole('button', { name: '编辑 / 可见性' }).click();
    await page.setViewportSize({ width, height });
    const area = page.getByLabel('感想正文');
    await area.click();
    await page.keyboard.press('Control+End');
    for (let i = 1; i <= 32; i++) await page.keyboard.type(`\n第${i}行`);
    const save = page.locator('.drawer-footer').getByRole('button', { name: '保存记录' });
    // 光标在最后一行，它的字要露在底栏上面
    const gap = await area.evaluate((el) => {
      const s = getComputedStyle(el);
      const below = el.scrollHeight - el.scrollTop - el.clientHeight;
      const line = el.getBoundingClientRect().bottom - parseFloat(s.paddingBottom) + below;
      const glyph = line - (parseFloat(s.lineHeight) - parseFloat(s.fontSize)) / 2;
      return document.querySelector('.drawer-footer').getBoundingClientRect().top - glyph;
    });
    assert.ok(gap >= 0, '最后一行被底栏挡住 ' + gap);
    const footer = await page.locator('.drawer-footer').boundingBox();
    assert.ok(footer.y + footer.height <= height + 0.5, '底栏跑出屏幕');
    await save.click({ trial: true });

    // 在正文框外面往回滚，直到工具栏露出来
    const bold = page.getByRole('button', { name: '加粗' });
    const reachable = () =>
      bold.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      });
    const drawer = await page.locator('.drawer-scroll').boundingBox();
    await page.mouse.move(drawer.x + 5, drawer.y + drawer.height / 2);
    for (let i = 0; i < 40 && !(await reachable()); i++) {
      await page.mouse.wheel(0, -60);
      await page.waitForTimeout(30);
    }
    assert.equal(await reachable(), true, '滚回去也找不到工具栏');
    await bold.click();
    assert.match(await area.inputValue(), /第32行\*\*.*\*\*$/);
    assert.deepEqual(await overflow(page), []);
    await save.click();
    await settle(() => {
      const { published } = getNote(db, LOCAL_USER_ID, id);
      return published.body.includes('第32行**') || published.body.slice(-30);
    }, '没有保存成功');
  });

// ---- 第二次复核发现：目录更正话数、番名不会改笔记版本 ----
/** 目录里把第 1 话更正为第 7 话，番名也改了 */
const correct = (db, sort = 7, name = '改名动画') =>
  storeBundle(db, {
    subject: { id: 101, type: 2, name, eps: 2 },
    episodes: [
      { id: 102, sort, type: 0, name: '更正后' },
      { id: 103, sort: 2, type: 0, name: '测试二话' },
    ],
    characters: [],
    persons: [],
  });
const heading = (row) =>
  row
    .locator('summary')
    .evaluate((el) => [
      el.querySelector('.note-episode-label').innerText.trim(),
      el.lastElementChild.innerText.trim(),
    ]);
/** 没填标题的、自己填了同样文字的，再加两条公开笔记，每撤回一条就让列表重读一次 */
async function corrected(t) {
  const lab = await open(t);
  const { page, db, write, go, choice } = lab;
  const one = { scope: 'episode', episodeId: choice.episodeId };
  const plain = write({ ...one, body: '雨声', feeling: 'good' });
  const typed = write({
    ...one,
    title: '测试动画 · 第 1 话感想',
    body: '自填',
    feeling: 'masterpiece',
  });
  for (const title of ['公开甲', '公开乙']) {
    const other = createNote(db, LOCAL_USER_ID, {
      subjectId: choice.subjectId,
      scope: 'episode',
      episodeId: 'bgm-episode-103',
      title,
      body: '公开',
      isPublic: true,
    });
    publishNote(db, LOCAL_USER_ID, other.id, { expectedVersion: other.version, spoiler: false });
  }
  await inNotes(page, go);
  const row = (text) => page.locator('.note-index-row').filter({ hasText: text });
  for (const title of ['公开甲', '公开乙']) await row(title).locator('summary').click();
  return {
    ...lab,
    ids: [plain, typed],
    rows: [row('好看'), row('神回')],
    reread: () => page.getByRole('button', { name: '撤回公开' }).first().click(),
  };
}

test('TYPE-15 目录更正话数和番名后，话数与默认标题一致，自己填的标题不变', async (t) => {
  const { page, db, ids, rows, reread, errors } = await corrected(t);
  const [plain, typed] = rows;
  const before = ids.map((id) => getNote(db, LOCAL_USER_ID, id));
  const fixed = ['第 7 话', '改名动画 · 第 7 话感想'];
  const own = ['第 7 话', '测试动画 · 第 1 话感想'];
  const both = async (when) => {
    await settle(async () => {
      const got = [await heading(plain), await heading(typed)];
      return JSON.stringify(got) === JSON.stringify([fixed, own]) || got;
    }, when);
  };
  const toggle = async (open) => {
    for (const row of rows) {
      await row.locator('summary').click();
      await row.locator('.note-card').waitFor({ state: open ? 'visible' : 'detached' });
    }
  };
  assert.deepEqual(await heading(plain), ['第 1 话', '测试动画 · 第 1 话感想']);
  correct(db);
  await toggle(true);
  await both('列表还没重读，展开');
  await toggle(false);
  await both('列表还没重读，收起');
  const list = page.waitForResponse((r) => isList(new URL(r.url())));
  await reread();
  await list;
  await page.waitForTimeout(150);
  await both('列表重读后');
  await toggle(true);
  await both('再次展开');
  await toggle(false);
  await both('再次收起');
  // 只是显示，笔记本身没有动
  for (const [i, id] of ids.entries()) {
    const now = getNote(db, LOCAL_USER_ID, id);
    assert.equal(now.version, before[i].version);
    assert.deepEqual(now.draft, before[i].draft);
  }
  assert.deepEqual(errors, []);
});

test('TYPE-17 没展开过的笔记，列表重读后也换成更正的话数和番名', async (t) => {
  const { db, rows, reread } = await corrected(t);
  correct(db);
  await reread();
  await settle(async () => {
    const got = [await heading(rows[0]), await heading(rows[1])];
    const want = [
      ['第 7 话', '改名动画 · 第 7 话感想'],
      ['第 7 话', '测试动画 · 第 1 话感想'],
    ];
    return JSON.stringify(got) === JSON.stringify(want) || got;
  }, '列表已更新');
});

// 列表和详情同时在读，中途目录更正，只有一边读到。不管谁先到，最后都要停在更正后的话数
for (const [name, listWhen, detailWhen, first] of [
  ['新列表先到，旧详情后到', 'before', 'after', 'list'],
  ['旧详情先到，新列表后到', 'before', 'after', 'detail'],
  ['旧列表先到，新详情后到', 'after', 'before', 'list'],
  ['新详情先到，旧列表后到', 'after', 'before', 'detail'],
])
  test('TYPE-16 话数更正时只有一边读到，' + name, async (t) => {
    const { page, db, ids, rows, reread } = await corrected(t);
    const [row] = rows;
    await row.locator('summary').click();
    await row.locator('.note-card').waitFor();
    const agree = async (when) => {
      const [label, title] = await heading(row);
      const number = label.match(/\d+/)[0];
      const subject = number === '7' ? '改名动画' : '测试动画';
      assert.equal(title, `${subject} · 第 ${number} 话感想`, when + '，标签是' + label);
    };
    const fixed = ['第 7 话', '改名动画 · 第 7 话感想'];
    const list = await hold(page, isList, listWhen);
    const detail = await hold(page, isDetail(ids[0]), detailWhen);
    await reread();
    await Promise.all([list.caught, detail.caught]);
    correct(db);
    await agree('都没到');
    const [early, late] = first === 'list' ? [list, detail] : [detail, list];
    await early.release();
    await page.waitForTimeout(200);
    await agree('先到的到了');
    await late.release();
    await row.locator('.note-card').waitFor();
    await page.waitForTimeout(200);
    assert.deepEqual(await heading(row), fixed, '都到了');
    await row.locator('summary').click();
    await row.locator('.note-card').waitFor({ state: 'detached' });
    assert.deepEqual(await heading(row), fixed, '收起后');
    await row.locator('summary').click();
    await row.locator('.note-card').waitFor();
    assert.deepEqual(await heading(row), fixed, '再次展开');
  });

/** 一行里的话数、标题、观感和正文 */
const whole = (row, [sort, name], feel, body, when) =>
  settle(async () => {
    const got = { heading: await heading(row), ...(await look(row)) };
    const same =
      String(got.heading) === `第 ${sort} 话,${name} · 第 ${sort} 话感想` &&
      String(got.feels) === String(feel ? [feel] : []) &&
      got.body === body;
    return same || got;
  }, when);

test('TYPE-18 目录更正的同时改了观感、又取消观感，整行都是最新的', async (t) => {
  const { page, db, ids, reread, errors } = await corrected(t);
  const [id] = ids;
  // 观感会变，按「不是另外三条」来找这一行
  const row = page.locator('.note-index-row').filter({ hasNotText: /公开|神回/ });
  await whole(row, [1, '测试动画'], '好看', '', '开始');
  correct(db);
  edit(db, id, { feeling: 'fair', body: '第二稿' });
  await row.locator('summary').click();
  await whole(row, [7, '改名动画'], '一般', '第二稿', '由详情读到');
  await row.locator('summary').click();
  await whole(row, [7, '改名动画'], '一般', '', '收起');
  correct(db, 8, '又改名动画');
  edit(db, id, { feeling: null, body: '第三稿' });
  await row.locator('summary').click();
  await whole(row, [8, '又改名动画'], null, '第三稿', '取消观感，由详情读到');
  await row.locator('summary').click();
  await whole(row, [8, '又改名动画'], null, '', '取消观感后收起');
  // 这次不展开，只靠列表
  correct(db, 9, '三改名动画');
  edit(db, id, { feeling: 'weak', body: '第四稿' });
  await reread();
  await whole(row, [9, '三改名动画'], '不太行', '', '由列表读到');
  correct(db, 10, '四改名动画');
  edit(db, id, { feeling: null, body: '第五稿' });
  await reread();
  await whole(row, [10, '四改名动画'], null, '', '取消观感，由列表读到');
  assert.deepEqual(errors, []);
});

test('TYPE-19 版本更低、话数也旧的列表后到，不能盖掉已经读到的新记录', async (t) => {
  const { page, db, ids, reread } = await corrected(t);
  const [id] = ids;
  const row = page.locator('.note-index-row').filter({ hasNotText: /公开|神回/ });
  const list = await hold(page, isList, 'after');
  await reread();
  await list.caught;
  correct(db);
  edit(db, id, { feeling: null, body: '第二稿' });
  await row.locator('summary').click();
  await whole(row, [7, '改名动画'], null, '第二稿', '详情先到');
  await list.release();
  await page.waitForTimeout(200);
  await whole(row, [7, '改名动画'], null, '第二稿', '旧列表后到');
  await row.locator('summary').click();
  await whole(row, [7, '改名动画'], null, '', '收起');
});

test('TYPE-20 收起后旧列表才到，不退回更正前的话数。目录真的改回去时仍会跟上', async (t) => {
  const { page, db, ids, rows, reread } = await corrected(t);
  const [row] = rows;
  const details = [];
  page.on('request', (r) => isDetail(ids[0])(new URL(r.url())) && details.push(r.url()));
  const toggle = () => row.locator('summary').click();
  const list = await hold(page, isList, 'after');
  await reread();
  await list.caught;
  // 旧列表还在路上，目录连着更正两次，都由详情先读到
  for (const [sort, name] of [
    [7, '改名动画'],
    [8, '又改名动画'],
  ]) {
    correct(db, sort, name);
    await toggle();
    await whole(row, [sort, name], '好看', '雨声', '展开');
    await toggle();
    await whole(row, [sort, name], '好看', '', '收起');
  }
  await list.release();
  await page.waitForTimeout(200);
  await whole(row, [8, '又改名动画'], '好看', '', '旧列表后到');
  await toggle();
  await whole(row, [8, '又改名动画'], '好看', '雨声', '再次展开');
  await toggle();
  await whole(row, [8, '又改名动画'], '好看', '', '再次收起');
  assert.equal(details.length, 3, '每次展开只读一次详情');
  correct(db, 1, '测试动画');
  await reread();
  await whole(row, [1, '测试动画'], '好看', '', '目录改回去，列表重读');
  correct(db);
  await toggle();
  await whole(row, [7, '改名动画'], '好看', '雨声', '又更正一次，由详情读到');
  await toggle();
  await whole(row, [7, '改名动画'], '好看', '', '最后收起');
  assert.equal(details.length, 4);
});

// ---- 第三次复核发现：展开的卡片拿着旧目录信息，导出和行上显示的不一致 ----
/** 真实点击「导出」，读下载到的文件，按结构拆开 */
async function exported(page, card) {
  const pending = page.waitForEvent('download');
  await card.getByRole('button', { name: '导出', exact: true }).click();
  const file = await pending;
  const text = await readFile(await file.path(), 'utf8');
  const [heading, gap1, info, gap2, ...rest] = text.split('\n');
  assert.deepEqual([gap1, gap2], ['', ''], '标题、说明、正文之间各空一行');
  return { name: file.suggestedFilename(), heading, info, rest: rest.join('\n') };
}
// 正文里写着旧番名和旧话数，是用户自己的字，导出不能动
const BODY =
  '雨声。\n\n> 《测试动画》第 1 话里也下过雨。\n\n- **末班车**\n    - 缩进和空格  都保留\n\n||结局||';
const SCENES = [
  { time: '03:20', text: '雨停' },
  { time: '', text: '没记时间的一幕' },
  { time: '1:02:03', text: '测试动画 第 1 话的片尾' },
];
const SCENE_LINES = '- 03:20 雨停\n-  没记时间的一幕\n- 1:02:03 测试动画 第 1 话的片尾';
/** 只看数据库里用户的内容和发布状态，目录信息不算 */
const kept = (db, id) => {
  const { version, updatedAt, draft, published } = getNote(db, LOCAL_USER_ID, id);
  return { version, updatedAt, draft, published };
};

for (const [name, first] of [
  ['新列表先到，旧详情后到', 'list'],
  ['旧详情先到，新列表后到', 'detail'],
])
  test('TYPE-21 目录更正后不收起直接导出，文件和行上显示一致，' + name, async (t) => {
    const { page, db, write, go, choice, errors } = await open(t);
    const one = { scope: 'episode', episodeId: choice.episodeId, body: BODY, scenes: SCENES };
    const OLD_TITLE = '测试动画 · 第 1 话感想';
    const notes = [
      { feel: '好看', feeling: 'good', typed: '', title: '改名动画 · 第 7 话感想' },
      { feel: '神回', feeling: 'masterpiece', typed: '雨夜的站台', title: '雨夜的站台' },
      // 自己填的字恰好和旧的自动标题一样，也是用户的字
      { feel: '不太行', feeling: 'weak', typed: OLD_TITLE, title: OLD_TITLE },
    ].map((note) => {
      const id = write({ ...one, title: note.typed, feeling: note.feeling });
      // 发布之后又改过，卡片上应一直显示「有未发布修改」
      edit(db, id, { body: BODY + '\n\n补一句。' });
      return { ...note, id, row: page.locator('.note-index-row').filter({ hasText: note.feel }) };
    });
    const body = BODY + '\n\n补一句。';
    const other = createNote(db, LOCAL_USER_ID, {
      subjectId: choice.subjectId,
      scope: 'episode',
      episodeId: 'bgm-episode-103',
      title: '公开甲',
      body: '公开',
      isPublic: true,
    });
    publishNote(db, LOCAL_USER_ID, other.id, { expectedVersion: other.version, spoiler: false });
    const before = notes.map(({ id }) => kept(db, id));

    await inNotes(page, go);
    for (const { row } of notes) {
      await row.locator('summary').click();
      await row.locator('.note-card').waitFor();
    }
    await page.locator('.note-index-row').filter({ hasText: '公开甲' }).locator('summary').click();
    const revoke = page.getByRole('button', { name: '撤回公开' });
    await revoke.waitFor();

    const requests = [];
    page.on('request', (q) => {
      const url = new URL(q.url());
      if (url.pathname.startsWith('/api/')) requests.push(q.method() + ' ' + url.pathname);
    });
    const list = await hold(page, isList, 'before');
    const details = [];
    for (const { id } of notes) details.push(await hold(page, isDetail(id), 'after'));
    const answer = (match) => page.waitForResponse((res) => match(new URL(res.url())));
    const listAnswer = answer(isList);
    const detailAnswers = notes.map(({ id }) => answer(isDetail(id)));
    await revoke.click();
    await Promise.all([list, ...details].map((held) => held.caught));
    correct(db);
    const showList = async () => {
      await list.release();
      for (const { row } of notes)
        await row.locator('.note-episode-label').filter({ hasText: '第 7 话' }).waitFor();
    };
    const showDetails = async () => {
      for (const held of details) await held.release();
      for (const { row } of notes) await row.locator('.note-card').waitFor();
    };
    if (first === 'list') {
      await showList();
      await showDetails();
    } else {
      await showDetails();
      await showList();
    }
    // 两份响应的笔记版本相同，目录信息确实一旧一新
    const { items } = await (await listAnswer).json();
    for (const [i, { id }] of notes.entries()) {
      const fresh = items.find((n) => n.id === id);
      const stale = await (await detailAnswers[i]).json();
      const { version } = before[i];
      assert.deepEqual(
        [stale.version, stale.episode.sort, stale.subjectTitle],
        [version, 1, '测试动画'],
      );
      assert.deepEqual(
        [fresh.version, fresh.episode.sort, fresh.subjectTitle],
        [version, 7, '改名动画'],
      );
    }

    const check = async (when) => {
      for (const { row, feel, title } of notes) {
        assert.deepEqual(await heading(row), ['第 7 话', title], when);
        const card = row.locator('.note-card');
        assert.deepEqual(
          await exported(page, card),
          {
            name: '改名动画-7.md',
            heading: '# ' + title,
            info: '改名动画 · 第 7 话',
            rest: body + '\n\n' + SCENE_LINES,
          },
          when + '，' + feel,
        );
        // 卡片仍是完整的那份，不是列表里没有正文的精简版
        assert.deepEqual(await card.locator('.note-state').allInnerTexts(), [
          '仅自己可见',
          '有未发布修改',
        ]);
        assert.match(await card.locator('.prose-note').innerText(), /雨声。[^]*补一句。/);
        assert.equal(await card.locator('.scene-line').count(), SCENES.length);
        assert.equal(await row.locator('.feel:visible').count(), 1);
      }
    };
    await check('没有收起，直接导出');
    assert.deepEqual(
      requests.filter((q) => !q.startsWith('GET ')),
      ['POST /api/me/notes/' + other.id + '/unpublish'],
      '导出不应产生保存请求',
    );
    for (const { id } of notes)
      assert.equal(requests.filter((q) => q === 'GET /api/me/notes/' + id).length, 1, '不多读详情');

    // 还没收起，就从这张卡片进编辑器：内容齐全，自动生成的标题没有混进草稿
    const edited = notes[first === 'list' ? 0 : 2];
    await edited.row.getByRole('button', { name: '编辑 / 可见性' }).click();
    const drawer = page.locator('.recorder');
    assert.equal(await drawer.getByLabel('感想正文').inputValue(), body);
    assert.equal(await drawer.getByLabel('笔记标题').inputValue(), edited.typed);
    assert.deepEqual(
      await drawer
        .locator('.scene-editor')
        .evaluateAll((all) =>
          all.map((el) => [...el.querySelectorAll('input, textarea')].map((field) => field.value)),
        ),
      SCENES.map(({ time, text }) => [time, text]),
    );
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'detached' });
    for (const { row } of notes) await row.locator('.note-card').waitFor();

    for (const { row } of notes) {
      await row.locator('summary').click();
      await row.locator('.note-card').waitFor({ state: 'detached' });
      await row.locator('summary').click();
      await row.locator('.note-card').waitFor();
    }
    await check('收起再展开后导出');
    assert.deepEqual(
      notes.map(({ id }) => kept(db, id)),
      before,
      '导出不应改动笔记',
    );
    assert.deepEqual(errors, []);
  });

test('TYPE-22 总评导出也跟着行上的番名走，不带话数', async (t) => {
  const { page, db, write, go, choice } = await open(t);
  const id = write({ scope: 'overall', body: BODY });
  const other = createNote(db, LOCAL_USER_ID, {
    subjectId: choice.subjectId,
    scope: 'overall',
    title: '公开的总评',
    body: '公开',
    isPublic: true,
  });
  publishNote(db, LOCAL_USER_ID, other.id, { expectedVersion: other.version, spoiler: false });
  const before = kept(db, id);
  await go('/library/reviews');
  await page.locator('.note-subject-card').first().click();
  const row = page.locator('.note-index-row').filter({ hasNotText: '公开的总评' });
  await row.locator('summary').click();
  await row.locator('.note-card').waitFor();
  assert.deepEqual(await exported(page, row), {
    name: '测试动画-总评.md',
    heading: '# 测试动画 · 整体评价',
    info: '测试动画 · 整体感想',
    rest: BODY + '\n\n',
  });
  await page
    .locator('.note-index-row')
    .filter({ hasText: '公开的总评' })
    .locator('summary')
    .click();
  const list = await hold(page, isList, 'before');
  const detail = await hold(page, isDetail(id), 'after');
  await page.getByRole('button', { name: '撤回公开' }).click();
  await Promise.all([list.caught, detail.caught]);
  correct(db);
  await detail.release();
  await row.locator('.note-card').waitFor();
  await list.release();
  await row.locator('.note-index-title').filter({ hasText: '改名动画' }).waitFor();
  assert.deepEqual(await exported(page, row), {
    name: '改名动画-总评.md',
    heading: '# 改名动画 · 整体评价',
    info: '改名动画 · 整体感想',
    rest: BODY + '\n\n',
  });
  assert.deepEqual(kept(db, id), before);
});

test('TYPE-23 抽屉时间线里的普通卡片，导出格式和命名不变', async (t) => {
  const { page, write, go, choice } = await open(t);
  write({
    scope: 'episode',
    episodeId: choice.episodeId,
    title: '雨夜的站台',
    body: BODY,
    scenes: SCENES,
  });
  await go('/library/notes');
  await read(page, '.note-card');
  await page.getByRole('button', { name: '编辑 / 可见性' }).click();
  const card = page.locator('.recorder .note-card');
  await card.waitFor();
  assert.deepEqual(await exported(page, card), {
    name: '测试动画-1.md',
    heading: '# 雨夜的站台',
    info: '测试动画 · 第 1 话',
    rest: BODY + '\n\n' + SCENE_LINES,
  });
});
