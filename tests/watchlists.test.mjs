import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { laboratory, launch, webBundle } from './companion-lab.mjs';
import { fakeWatchlists, makeSubjects } from './watchlists-lab.mjs';
import { storeBundle } from '../server/catalog.mjs';
import { setCollection } from '../server/personal.mjs';

// The page, account handling and catalog are real. The watchlist service is a stand-in.
let browser, bundle;
before(async () => {
  [browser, bundle] = await Promise.all([launch(), webBundle()]);
});
after(async () => {
  await browser?.close();
});

const ids = (from, to) => Array.from({ length: to - from }, (_, i) => 'sub_' + (from + i + 1));
async function open(t, { path = '/library/watchlists', lab: options, width, dark, ...fake } = {}) {
  const lab = await laboratory(t, browser, bundle, options);
  const { client: page, origin } = lab;
  const wl = fakeWatchlists(fake);
  await wl.install(page.context());
  // 不向站外取海报，页面用默认团子海报。
  await page.context().route('**/api/posters/*', (r) => r.fulfill({ status: 404, body: '' }));
  if (width) await page.setViewportSize({ width, height: 800 });
  await page.addInitScript((dark) => {
    if (dark) localStorage.setItem('paper-screen:theme', 'dark');
  }, !!dark);
  // Record writes that would change tracking, notes or ratings.
  const others = [];
  page.on('request', (r) => {
    const url = new URL(r.url());
    if (
      r.method() !== 'GET' &&
      url.pathname.startsWith('/api/me/') &&
      !/watchlists|announcements/.test(url.pathname)
    )
      others.push(r.method() + ' ' + url.pathname);
  });
  const visit = async (path) => {
    await page.goto(origin + '/#' + path);
  };
  const start = async () => {
    await visit(path);
    await page.getByRole('button', { name: '跳过引导' }).click();
    await page.locator('[role=dialog]').waitFor({ state: 'detached' });
  };
  if (!options?.invite) await start();
  const button = (name, exact = true) => page.getByRole('button', { name, exact });
  const dialog = page.getByRole('dialog');
  const toast = page.locator('.wl-toast');
  return { ...lab, page, wl, visit, start, button, dialog, toast, others };
}
/** Real catalog rows, so shelf, catalog and detail pages can use the same ids. */
function catalog(db, n) {
  return Array.from({ length: n }, (_, i) => {
    const id = storeBundle(db, {
      subject: {
        id: 5000 + i,
        type: 2,
        name: '目录' + String(i + 1).padStart(3, '0'),
        date: '2020-04-01',
        platform: 'TV',
        rating: { score: 8, total: 1000 - i, count: {} },
      },
      episodes: [{ id: 90000 + i, sort: 1, type: 0, name: '一话' }],
      characters: [],
      persons: [],
    });
    return { ...makeSubjects(1)[0], id, bangumi_id: 5000 + i, name_cn: '', name: '目录' + (i + 1) };
  });
}
const writes = (wl) =>
  wl.calls.filter(
    (c) => ['PATCH', 'DELETE'].includes(c.method) || ['', '/changes', '/undo'].includes(c.path),
  );
const eventually = async (check, text) => {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(text);
};

test('WL-01 旧站和已关闭时保留原来三个页签，旧链接回到番剧', async (t) => {
  for (const mode of ['absent', 'off']) {
    const { page, wl, button } = await open(t, { mode, path: '/library/watchlists/wl_9' });
    if (mode === 'absent') {
      await page.context().unrouteAll({ behavior: 'wait' });
      const lab = await laboratory(t, browser, bundle);
      await lab.client.goto(lab.origin + '/#/library/watchlists');
      await lab.client.waitForURL('**/#/library');
      assert.deepEqual(await lab.client.locator('.segmented a').allInnerTexts(), [
        '番剧',
        '笔记',
        '总评',
      ]);
      assert.equal(await lab.client.locator('.wl-cell,.wl-bulk-toggle').count(), 0);
      continue;
    }
    await page.waitForURL('**/#/library');
    assert.deepEqual(await page.locator('.segmented a').allInnerTexts(), ['番剧', '笔记', '总评']);
    assert.equal(await button('批量整理').count(), 0);
    assert.deepEqual(
      wl.calls.map((c) => c.path).filter((p) => p !== '/capabilities'),
      [],
    );
  }
});

test('WL-02 只读时能看不能改，断网不当成没有片单', async (t) => {
  const { page, wl, visit, button } = await open(t, {
    mode: 'readOnly',
    lists: [{ name: '周末', items: ids(0, 3) }],
  });
  await page.getByText('片单暂时只能查看').waitFor();
  assert.equal(await button('新建片单').count(), 0);
  assert.equal(await page.locator('.wl-pin,.wl-edit').count(), 0);
  await page.getByRole('link', { name: /周末/ }).click();
  await page.locator('.catalog-card').first().waitFor();
  for (const name of ['添加番剧', '编辑片单', '批量整理'])
    assert.equal(await button(name).count(), 0);
  assert.equal(writes(wl).length, 0);
  // The tab stays where it was, with a way to retry, when the capability check cannot connect.
  await page.route('**/api/me/watchlists/capabilities', (r) => r.abort());
  await page.reload();
  await page.getByRole('alert').waitFor();
  assert.equal(await page.locator('.segmented a').last().innerText(), '片单');
  await page.unroute('**/api/me/watchlists/capabilities');
  await button('重试').click();
  await page.locator('.catalog-card').first().waitFor();
  await visit('/library');
  assert.equal(await page.locator('.segmented a').last().innerText(), '片单');
});

test('WL-03 新建后直接选番，刷新能读回，重名和空名保留输入', async (t) => {
  const { page, wl, button, dialog, others } = await open(t, {
    lists: [{ name: '睡前放松', mascot: 'matcha' }],
  });
  assert.deepEqual(await page.locator('.segmented a').allInnerTexts(), [
    '番剧',
    '笔记',
    '总评',
    '片单',
  ]);
  await button('新建片单').click();
  const name = page.getByLabel(/片单名称/);
  await button('创建并选番').click();
  await dialog.getByText('请填写片单名称').waitFor();
  assert.equal(writes(wl).length, 0);
  await name.fill('睡前放松');
  await page.getByLabel(/简介/).fill('慢慢看');
  await page.getByRole('radio', { name: '汽水' }).check();
  await button('创建并选番').click();
  await dialog.getByText('已有同名片单').waitFor();
  assert.equal(await page.getByLabel(/简介/).inputValue(), '慢慢看');
  await name.fill('雨天🍡');
  await button('创建并选番').click();
  await dialog.getByRole('heading', { name: '添加到「雨天🍡」' }).waitFor();
  assert.deepEqual(wl.sent('/wl_2/candidates')[0].body, { status: 'wish', page: 1, limit: 50 });
  const boxes = dialog.getByRole('checkbox');
  await boxes.nth(0).check();
  await boxes.nth(1).check();
  await button('加入 2 部').click();
  await dialog.waitFor({ state: 'detached' });
  await page.locator('.catalog-card').nth(1).waitFor();
  await page.reload();
  await page.locator('.catalog-card').nth(1).waitFor();
  assert.equal(wl.list('雨天🍡').items.length, 2);
  await page.getByRole('link', { name: '全部片单' }).click();
  // 汽水配蓝底，抹茶配绿底。
  const tint = (n) =>
    page
      .getByRole('link', { name: new RegExp(n) })
      .locator('.wl-collage')
      .evaluate((el) => getComputedStyle(el).backgroundColor);
  assert.equal(await tint('雨天'), 'rgb(188, 226, 255)');
  assert.equal(await tint('睡前'), 'rgb(180, 231, 206)');
  assert.deepEqual(others, [], '片单操作不得改动追番、笔记或评分');
});

test('WL-04 编辑只提交改过的字段，别处改过时保留输入再确认', async (t) => {
  const { page, wl, button, dialog, toast } = await open(t, {
    lists: [{ name: '甲', description: '旧简介', mascot: 'soda' }],
  });
  await button('编辑「甲」').click();
  await page.getByLabel(/片单名称/).fill('乙');
  // 另一台设备先换了团子。
  const l = wl.list('甲');
  l.mascot = 'cocoa';
  wl.touch(l);
  await button('保存修改').click();
  await dialog.getByText('片单刚在别处改过').waitFor();
  assert.equal(await page.getByLabel(/片单名称/).inputValue(), '乙');
  assert.ok(await page.getByRole('radio', { name: '可可' }).isChecked());
  await button('保存修改').click();
  await toast.getByText('已保存片单').waitFor();
  const [first, second] = writes(wl);
  assert.deepEqual(first.body.patch, { name: '乙' });
  assert.deepEqual(second.body.patch, { name: '乙' });
  assert.equal(second.body.expectedVersion, 2);
  assert.notEqual(first.body.requestId, second.body.requestId);
  assert.deepEqual([wl.list('乙').mascot, wl.list('乙').description], ['cocoa', '旧简介']);
  // 误触关窗不丢，点取消才清掉。
  await button('新建片单').click();
  await page.getByLabel(/片单名称/).fill('没写完');
  await page.keyboard.press('Escape');
  await button('新建片单').click();
  assert.equal(await page.getByLabel(/片单名称/).inputValue(), '没写完');
  await button('取消').click();
  await button('新建片单').click();
  assert.equal(await page.getByLabel(/片单名称/).inputValue(), '');
});

test('WL-05 删除要确认，能撤销，过时或重名时说明原因', async (t) => {
  const { page, wl, button, dialog, toast } = await open(t, {
    lists: [{ name: '甲', items: ids(0, 3) }, { name: '乙' }],
  });
  await page.getByRole('link', { name: /甲/ }).click();
  const remove = async () => {
    await button('编辑片单').click();
    await button('删除片单').click();
    await dialog.getByText('秒内可以撤销').waitFor();
    assert.ok(wl.list('甲'), '确认前不能删除');
    await button('确认删除').click();
    await page.waitForURL('**/#/library/watchlists');
    await toast.getByText('片单已删除').waitFor();
    assert.equal(wl.list('甲'), undefined);
  };
  await remove();
  await toast.getByRole('button', { name: '撤销' }).click();
  await toast.getByText('已撤销').waitFor();
  assert.deepEqual(wl.list('甲').items, ids(0, 3));
  await page.getByRole('link', { name: /甲/ }).click();
  await remove();
  wl.add({ name: '甲' });
  await toast.getByRole('button', { name: '撤销' }).click();
  await toast.getByText('已有同名的新片单').waitFor();
  assert.equal(await toast.getByRole('button', { name: '撤销' }).count(), 0);
  // 到时间后入口自己消失。
  wl.state.undoSeconds = 1;
  wl.state.lists = wl.state.lists.filter((l) => l.name !== '甲');
  await page.getByRole('link', { name: /乙/ }).click();
  await button('编辑片单').click();
  await button('删除片单').click();
  await button('确认删除').click();
  await toast.getByText('片单已删除').waitFor();
  await toast.waitFor({ state: 'detached', timeout: 4000 });
});

test('WL-06 单内筛选覆盖整张片单，随机用同一份条件，条件不进网址', async (t) => {
  const { page, wl, button, others } = await open(t, {
    subjects: makeSubjects(120),
    lists: [{ name: '长片单', items: ids(0, 120) }],
  });
  await page.getByRole('link', { name: /长片单/ }).click();
  await page.getByText('显示 120 / 120 部').waitFor();
  await page
    .getByRole('group', { name: '按状态筛选' })
    .getByRole('button', { name: /想看/ })
    .click();
  await page.getByText('显示 20 / 120 部').waitFor();
  assert.equal(await page.locator('.status-sticker').count(), 0, '已按状态筛选，不再逐张重复');
  await button('#日常').click();
  await page.getByRole('button', { name: '排序：默认顺序' }).click();
  await page.getByRole('menuitemradio', { name: '评分从高到低' }).click();
  await page.getByRole('searchbox', { name: '搜索番名、别名或标签' }).fill('样片');
  await eventually(() => wl.sent('/wl_1/items').at(-1).body.q === '样片', '搜索没有生效');
  const asked = wl.sent('/wl_1/items').at(-1).body;
  assert.deepEqual(asked, {
    q: '样片',
    status: 'wish',
    tags: ['日常'],
    sort: 'score',
    page: 1,
    limit: 24,
  });
  await button('帮我挑一部').click();
  await page.waitForURL('**/#/subject/**');
  const { sort, page: _, limit, ...conditions } = asked;
  assert.deepEqual(wl.sent('/wl_1/pick')[0].body, conditions);
  // 从详情返回，条件还在。
  await page.goBack();
  await page.waitForURL('**/#/library/watchlists/wl_1');
  await page.getByRole('searchbox', { name: '搜索番名、别名或标签' }).waitFor();
  assert.equal(
    await page.getByRole('searchbox', { name: '搜索番名、别名或标签' }).inputValue(),
    '样片',
  );
  assert.ok(!decodeURIComponent(page.url()).includes('样片'));
  assert.ok(
    await page.evaluate(
      () => !JSON.stringify([{ ...localStorage }, { ...sessionStorage }]).includes('样片'),
    ),
    '搜索词不得写进浏览器存储',
  );
  await page.getByRole('searchbox', { name: '搜索番名、别名或标签' }).fill('不存在的番');
  await page.getByText('没有符合条件的番剧').waitFor();
  assert.equal(await button('帮我挑一部').count(), 0);
  await page.locator('.empty').getByRole('button', { name: '清空筛选' }).click();
  await page.getByText('显示 120 / 120 部').waitFor();
  assert.deepEqual(others, []);
});

test('WL-07 批量移出可跨页累计并撤销，受限作品只能移出', async (t) => {
  const { page, wl, button, toast, dialog } = await open(t, {
    subjects: makeSubjects(130),
    lists: [{ name: '长片单', items: ids(0, 130) }, { name: '另一张' }],
  });
  wl.state.hidden.add('sub_1');
  await page.getByRole('link', { name: /长片单/ }).click();
  await page.getByText('暂不可见的作品').waitFor();
  assert.equal(await page.locator('.wl-hidden-card a').count(), 0);
  await button('批量整理').click();
  await eventually(
    () => wl.sent('/wl_1/items').at(-1).body.limit === 100,
    '批量模式每页应为 100 部',
  );
  const bar = page.getByRole('region', { name: '批量整理' });
  await button('选择 暂不可见的作品').click();
  assert.ok(await bar.getByRole('button', { name: '加入片单' }).isDisabled());
  await button('选择 样片002').click();
  await button('下一页').click();
  await button('选择 样片130').click();
  await bar.getByText('已选 3 部').waitFor();
  await bar.getByRole('button', { name: '全选本页' }).click();
  await bar.getByText('已选 32 部').waitFor();
  await bar.getByRole('button', { name: '取消本页' }).click();
  await bar.getByText('已选 2 部').waitFor();
  await bar.getByRole('button', { name: '移出片单' }).click();
  await toast.getByText('已移出 2 部').waitFor();
  assert.deepEqual(writes(wl)[0].body.changes, [
    { listId: 'wl_1', expectedVersion: 1, remove: ['sub_1', 'sub_2'] },
  ]);
  assert.equal(await bar.count(), 0);
  await toast.getByRole('button', { name: '撤销' }).click();
  await toast.getByText('已撤销').waitFor();
  assert.deepEqual(wl.list('长片单').items, ids(0, 130));
  // 一次最多 100 部，多选时明说。
  await button('批量整理').click();
  await button('上一页').click();
  await button('选择 样片002').waitFor();
  await bar.getByRole('button', { name: '全选本页' }).click();
  await bar.getByText('已选 100 部').waitFor();
  await button('下一页').click();
  await button('选择 样片101').click();
  await toast.getByText('一次最多选 100 部').waitFor();
  // 受限作品不会混进加入请求。
  await bar.getByRole('button', { name: '加入片单' }).click();
  await dialog.getByText('已选择 99 部番剧').waitFor();
});

test('WL-08 多部加入多张片单，只提交差额，不可用的番可去掉后继续', async (t) => {
  const { page, wl, button, dialog, toast } = await open(t, {
    lists: [
      { name: '来源', items: ids(0, 4) },
      { name: '全有', items: ids(0, 3) },
      { name: '一部分', items: ids(0, 1) },
      { name: '没有' },
    ],
  });
  await page.getByRole('link', { name: /来源/ }).click();
  await button('批量整理').click();
  for (const n of ['001', '002', '003']) await button('选择 样片' + n).click();
  await button('加入片单').click();
  const box = (name) => dialog.getByRole('checkbox', { name, exact: true });
  await box('全有').waitFor();
  assert.ok((await box('全有').isChecked()) && (await box('全有').isDisabled()));
  assert.ok(await box('一部分').evaluate((el) => el.indeterminate && !el.checked));
  await box('一部分').check();
  await box('没有').check();
  // 保存前有一部下架，另一张片单也被别处改过。
  wl.state.hidden.add('sub_3');
  await button('加入 2 张片单').click();
  await dialog.getByText('《样片003》').waitFor();
  await button('去掉这 1 部').click();
  await dialog.getByText('已选择 2 部番剧').waitFor();
  assert.ok(await box('没有').isChecked(), '勾选不能丢');
  wl.touch(wl.list('没有'));
  await button('加入 2 张片单').click();
  await dialog.getByText('片单刚在别处改过').waitFor();
  assert.ok(await box('没有').isChecked(), '版本变化后勾选不能丢');
  await eventually(() => button('加入 2 张片单').isEnabled(), '没有读回最新版本');
  await button('加入 2 张片单').click();
  await toast.getByText('已加入 2 张片单').waitFor();
  const sent = writes(wl).at(-1).body.changes;
  assert.deepEqual(
    sent.sort((a, b) => a.listId.localeCompare(b.listId)),
    [
      { listId: 'wl_3', expectedVersion: 1, add: ['sub_2'] },
      { listId: 'wl_4', expectedVersion: 2, add: ['sub_1', 'sub_2'] },
    ],
  );
  assert.equal(wl.state.receipts.size, 1, '被拒绝的两次都不能留下结果');
  assert.deepEqual(wl.list('来源').items, ids(0, 4));
});

test('WL-09 已保存但响应丢失时只查回执，不重复提交', async (t) => {
  const { page, wl, button, toast } = await open(t, { lists: [{ name: '甲', items: ids(0, 5) }] });
  await page.getByRole('link', { name: /甲/ }).click();
  await button('批量整理').click();
  await button('选择 样片001').click();
  wl.state.faults.push({ commit: true, abort: true });
  await button('移出片单').click();
  await toast.getByText('已移出 1 部').waitFor();
  assert.equal(writes(wl).length, 1);
  assert.deepEqual(wl.sent('/receipts')[0].body, { requestId: writes(wl)[0].body.requestId });
  assert.equal(wl.list('甲').items.length, 4);
});

test('WL-10 结果不明时锁住新写入，保留选择，重试沿用原编号和原内容', async (t) => {
  const { page, wl, button, toast, dialog } = await open(t, {
    lists: [{ name: '甲', items: ids(0, 5) }, { name: '乙' }],
  });
  await page.getByRole('link', { name: /甲/ }).click();
  await button('批量整理').click();
  await button('选择 样片001').click();
  await button('加入片单').click();
  await dialog.getByRole('checkbox', { name: '乙' }).check();
  // 请求没到服务端，第一次查回执也断线。
  wl.state.faults.push({ abort: true });
  wl.state.receiptFaults = 1;
  await button('保存修改').click();
  const notice = page.getByRole('alert').filter({ hasText: '还没确认是否保存成功' });
  await notice.waitFor();
  assert.equal(writes(wl).length, 1);
  assert.ok(await button('保存修改').isDisabled(), '核对前不能再次提交');
  assert.ok(await dialog.getByRole('checkbox', { name: '乙' }).isChecked());
  await page.waitForTimeout(1200);
  assert.equal(writes(wl).length, 1, '不得自动重发');
  await button('再核对一次').click();
  await notice.getByText('仍然没有查到结果').waitFor();
  assert.equal(writes(wl).length, 1);
  // 关掉弹窗，提示仍在，其他写入仍锁住。
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  await notice.waitFor();
  assert.ok(await button('移出片单').isDisabled());
  await button('按原内容重试').click();
  await toast.getByText('已更新所属片单').waitFor();
  const [first, second] = writes(wl);
  assert.deepEqual(second.body, first.body);
  assert.equal(writes(wl).length, 2);
  assert.deepEqual(wl.list('乙').items, ['sub_1']);
  assert.equal(await notice.count(), 0);
});

test('WL-11 换号后选择、弹窗、筛选和提示全部清空，迟到的响应不重画', async (t) => {
  const { page, wl, start, signIn, button, dialog, errors } = await open(t, {
    lab: { invite: true },
    lists: [{ name: '甲的私密片单', items: ids(0, 5) }],
  });
  await signIn('reader_a');
  await start();
  await page.getByRole('link', { name: /甲的私密片单/ }).click();
  await page.getByRole('searchbox', { name: '搜索番名、别名或标签' }).fill('样片');
  await button('批量整理').click();
  await button('选择 样片001').click();
  await button('加入片单').click();
  await button('新建片单并加入').click();
  await page.getByLabel(/片单名称/).fill('甲的新片单');
  let release;
  const wait = new Promise((r) => (release = r));
  wl.state.faults.push({ wait, commit: true });
  await button('创建并加入').click();
  await eventually(() => writes(wl).length === 1, '没有发出请求');
  const a = writes(wl)[0].user;
  const saved = wl.state.lists;
  wl.state.lists = [];
  const b = await signIn('reader_b');
  await page.evaluate(() => dispatchEvent(new Event('focus')));
  await dialog.filter({ hasText: '新建片单' }).waitFor({ state: 'detached' });
  await page.getByRole('button', { name: '跳过引导' }).click();
  await page.getByText('这张片单不存在或已删除').waitFor();
  wl.state.lists = saved;
  release();
  await page.waitForTimeout(300);
  wl.state.lists = [];
  assert.equal(await page.locator('.wl-bulk,.wl-toast,.wl-unsettled').count(), 0);
  await page.getByRole('link', { name: '回到全部片单' }).click();
  await page.getByText('还没有片单').waitFor();
  assert.ok(!(await page.locator('body').innerText()).includes('甲的'));
  await button('新建片单').click();
  assert.equal(await page.getByLabel(/片单名称/).inputValue(), '', '不得带出上个账号的草稿');
  assert.equal(writes(wl).length, 1, '不得替新账号重发');
  assert.notEqual(a, b);
  assert.equal(wl.calls.at(-1).user, b);
  assert.deepEqual(errors, []);
});

test('WL-12 番剧页只加批量整理，每页 100 部，原有进度和页码不变', async (t) => {
  const lab = await open(t, { path: '/catalog' });
  const { page, db, wl, visit, button, dialog, toast, others } = lab;
  const rows = catalog(db, 130);
  wl.state.subjects = rows;
  wl.add({ name: '甲' });
  for (const s of rows) setCollection(db, 'local-user', s.id, { status: 'wish' });
  await visit('/library?status=wish&page=5');
  await page.locator('.shelf-card').first().waitFor();
  assert.equal(await page.locator('.wl-quick').count(), 0);
  assert.equal(await button('帮我挑一部').count(), 0);
  assert.equal(await page.locator('.wl-filter').count(), 0);
  await button('批量整理').click();
  await eventually(async () => (await page.locator('.wl-pick').count()) === 100, '应为每页 100 部');
  await page.locator('.wl-pick').first().click();
  await button('下一页').click();
  await eventually(async () => (await page.locator('.wl-pick').count()) === 30, '没有翻到第二页');
  await page.locator('.wl-pick').first().click();
  await page.getByText('已选 2 部').waitFor();
  await button('加入片单').click();
  await dialog.getByRole('checkbox', { name: '甲' }).check();
  await button('加入 1 张片单').click();
  await toast.getByText('已加入 1 张片单').waitFor();
  assert.equal(wl.list('甲').items.length, 2);
  await eventually(async () => (await page.locator('.shelf-card').count()) <= 24, '没有恢复原页数');
  assert.match(page.url(), /status=wish&page=5$/);
  assert.equal(await page.locator('.wl-pick').count(), 0);
  assert.deepEqual(others, []);
});

test('WL-13 找番单部和跨页批量入单，详情显示归属，取消勾选即移出', async (t) => {
  const { page, db, wl, visit, button, dialog, toast, others } = await open(t, {
    path: '/library/watchlists',
  });
  wl.state.subjects = catalog(db, 120);
  wl.add({ name: '甲', mascot: 'matcha' });
  await visit('/catalog');
  await page.locator('.wl-quick').first().click();
  await dialog.getByRole('checkbox', { name: '甲' }).check();
  await button('保存修改').click();
  await toast.getByText('已更新所属片单').waitFor();
  assert.equal(await button('帮我挑一部').count(), 0);
  await button('批量整理').click();
  await eventually(async () => (await page.locator('.wl-pick').count()) === 100, '应为每页 100 部');
  await page.locator('.wl-pick').nth(1).click();
  await button('下一页').click();
  await eventually(async () => (await page.locator('.wl-pick').count()) === 20, '没有翻到第二页');
  await page.locator('.wl-pick').first().click();
  await page.getByText('已选 2 部').waitFor();
  await button('加入片单').click();
  await button('新建片单并加入').click();
  await page.getByLabel(/片单名称/).fill('乙');
  await button('创建并加入').click();
  await toast.getByText('已新建片单并加入 2 部').waitFor();
  assert.equal(wl.list('乙').items.length, 2);
  await page.locator('.wl-quick').first().waitFor();
  const id = wl.list('甲').items[0];
  await visit('/subject/' + id);
  const side = page.locator('.wl-side');
  await side.getByText('所属片单 · 1').waitFor();
  assert.equal(await side.getByRole('link', { name: '甲' }).count(), 1);
  await side.getByRole('button', { name: /加入/ }).click();
  await dialog.getByRole('checkbox', { name: '甲' }).uncheck();
  await button('保存修改').click();
  await side.getByText('还没有加入片单').waitFor();
  assert.deepEqual(wl.list('甲').items, []);
  assert.deepEqual(others, [], '入单和移出不改追番状态');
});

test('WL-14 只用键盘能选番、保存和退出，焦点回到原按钮', async (t) => {
  const { page, wl, button, dialog, toast } = await open(t, {
    lists: [{ name: '甲', items: ids(0, 5) }, { name: '乙' }],
  });
  const focused = () =>
    page.evaluate(() => {
      const el = document.activeElement;
      return el.matches('a,button,input') ? el.getAttribute('aria-label') || el.innerText : '';
    });
  const tabTo = async (label) => {
    for (let i = 0; i < 80; i++) {
      if ((await focused()).includes(label)) return;
      await page.keyboard.press('Tab');
    }
    assert.fail('键盘到不了 ' + label);
  };
  await page.getByRole('link', { name: /甲/ }).focus();
  await page.keyboard.press('Enter');
  await page.locator('.wl-cell').first().waitFor();
  await tabTo('批量整理');
  await page.keyboard.press('Enter');
  await tabTo('选择 样片001');
  await page.keyboard.press('Space');
  assert.equal(await button('选择 样片001').getAttribute('aria-pressed'), 'true');
  await tabTo('加入片单');
  await page.keyboard.press('Enter');
  await dialog.getByRole('checkbox', { name: '乙' }).waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  assert.equal(await focused(), '加入片单');
  await page.keyboard.press('Enter');
  await dialog.getByRole('checkbox', { name: '乙' }).waitFor();
  await tabTo('乙');
  await page.keyboard.press('Space');
  await tabTo('保存修改');
  await page.keyboard.press('Enter');
  await toast.getByText('已更新所属片单').waitFor();
  assert.deepEqual(wl.list('乙').items, ['sub_1']);
});

/** 扣住一次匹配的请求，放行后才继续。 */
async function hold(page, suffix, method = 'POST') {
  const arrived = Promise.withResolvers(),
    release = Promise.withResolvers(),
    done = Promise.withResolvers();
  let used = false;
  await page.route(
    (url) => url.pathname === '/api/me/watchlists' + suffix,
    async (route) => {
      if (used || route.request().method() !== method) return route.fallback();
      used = true;
      arrived.resolve();
      const how = await release.promise;
      if (how === 'drop') await route.abort('connectionreset');
      else await route.fallback();
      done.resolve();
    },
  );
  return {
    arrived: arrived.promise,
    go: async (how) => {
      release.resolve(how);
      await done.promise;
      await page.waitForTimeout(250);
    },
  };
}
/** 用真实按键输入，锁住时不应改变内容。 */
async function typeInto(page, field, text) {
  await field.focus();
  await page.keyboard.press('End');
  await page.keyboard.type(text);
}

test('WL-16 保存和核对期间锁住表单，失败后内容还在并能接着写', async (t) => {
  const { page, wl, button, dialog, toast } = await open(t, {
    lists: [{ name: '甲', mascot: 'soda' }],
  });
  const name = page.getByLabel(/片单名称/),
    text = page.getByLabel(/简介/),
    matcha = page.getByRole('radio', { name: '抹茶' });
  await button('编辑「甲」').click();
  await name.fill('第一稿');
  const saving = await hold(page, '/wl_1', 'PATCH');
  await button('保存修改').click();
  await saving.arrived;
  await typeInto(page, name, '等待时写的');
  await typeInto(page, text, '等待时写的');
  assert.deepEqual([await name.inputValue(), await text.inputValue()], ['第一稿', '']);
  assert.ok(await matcha.isDisabled());
  await saving.go();
  await toast.getByText('已保存片单').waitFor();
  await button('编辑「第一稿」').click();
  assert.equal(await dialog.getByText('已接着上次没保存的内容').count(), 0);
  // 服务端明确拒绝后马上能改，写过的都在。
  await text.fill('补一句');
  wl.state.faults.push({ status: 429, code: 'RATE_LIMITED' });
  await button('保存修改').click();
  await dialog.getByText('操作太频繁').waitFor();
  assert.equal(await text.inputValue(), '补一句');
  await typeInto(page, text, '再补');
  assert.equal(await text.inputValue(), '补一句再补');
  // 结果不明时同样锁住，核对清楚前看到的就是提交的那一份。
  wl.state.faults.push({ commit: true, abort: true });
  wl.state.receiptFaults = 1;
  await button('保存修改').click();
  await dialog.getByText('还没确认是否保存成功').waitFor();
  await typeInto(page, text, '不该写进去');
  assert.equal(await text.inputValue(), '补一句再补');
  await button('再核对一次').click();
  await toast.getByText('已保存片单').waitFor();
  assert.equal(wl.list('第一稿').description, '补一句再补');
  assert.equal(writes(wl).length, 3);
  // 新建走同一套规则。
  await button('新建片单').click();
  await name.fill('乙');
  const making = await hold(page, '');
  await button('创建并选番').click();
  await making.arrived;
  await typeInto(page, name, '多写的');
  assert.equal(await name.inputValue(), '乙');
  await making.go();
  await dialog.getByRole('heading', { name: '添加到「乙」' }).waitFor();
});

test('WL-17 版本冲突读回时不盖掉输入，读回失败如实说明，误关后能接着写', async (t) => {
  const { page, wl, button, dialog, toast } = await open(t, {
    lists: [{ name: '甲', description: '旧简介', mascot: 'soda' }],
  });
  const name = page.getByLabel(/片单名称/),
    text = page.getByLabel(/简介/);
  const elsewhere = (patch) => {
    const l = wl.list('甲');
    Object.assign(l, patch);
    wl.touch(l);
  };
  await button('编辑「甲」').click();
  await name.fill('第一稿');
  elsewhere({ description: '别处写的' });
  const failing = await hold(page, '/wl_1', 'GET');
  await button('保存修改').click();
  await failing.arrived;
  await typeInto(page, name, '读回时写的');
  assert.equal(await name.inputValue(), '第一稿');
  assert.ok(await button('正在读取…').isDisabled());
  await failing.go('drop');
  await dialog.getByText('没能读到最新内容').waitFor();
  assert.equal(await name.inputValue(), '第一稿');
  await typeInto(page, name, '，改');
  assert.equal(await name.inputValue(), '第一稿，改');
  // 再保存一次，这回读到了。没动过的简介跟随别处的新值。
  await button('保存修改').click();
  await dialog.getByText('现在的名称是「甲」').waitFor();
  assert.deepEqual([await name.inputValue(), await text.inputValue()], ['第一稿，改', '别处写的']);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  elsewhere({ mascot: 'cocoa' });
  await page.reload();
  await button('编辑「甲」').click();
  assert.equal(await name.inputValue(), '甲', '刷新后不从浏览器存储里带出草稿');
  await name.fill('第二稿');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  elsewhere({ description: '又改了' });
  // 换个页面再回来，总览读到新版本，草稿仍只保留自己改过的名称。
  await page.getByRole('link', { name: '番剧', exact: true }).click();
  await page.getByRole('link', { name: '片单', exact: true }).click();
  await page.getByText('又改了').waitFor();
  await button('编辑「甲」').click();
  await dialog.getByText('已接着上次没保存的内容').waitFor();
  assert.deepEqual([await name.inputValue(), await text.inputValue()], ['第二稿', '又改了']);
  await button('保存修改').click();
  await toast.getByText('已保存片单').waitFor();
  assert.deepEqual(writes(wl).at(-1).body.patch, { name: '第二稿' });
  assert.equal(wl.list('第二稿').mascot, 'cocoa');
});

test('WL-18 弹窗已离开后，迟到的保存结果只提示，不换页也不关别的弹窗', async (t) => {
  const { page, wl, visit, button, dialog, toast } = await open(t, { lists: [{ name: '甲' }] });
  await visit('/library/watchlists/wl_1');
  await page.getByText('片单里还没有番剧').waitFor();
  await page.getByRole('link', { name: '全部片单' }).click();
  await button('新建片单').click();
  await page.getByLabel(/片单名称/).fill('乙');
  const making = await hold(page, '');
  await button('创建并选番').click();
  await making.arrived;
  await page.goBack();
  await page.getByText('片单里还没有番剧').waitFor();
  await making.go();
  await toast.getByText('已新建片单').waitFor();
  assert.match(page.url(), /watchlists\/wl_1$/);
  assert.equal(await dialog.count(), 0);
  assert.ok(wl.list('乙'));
  // 离开后才知道被拒绝，也要在页面上说出来，不能悄悄丢掉。
  await page.getByRole('link', { name: '全部片单' }).click();
  await button('编辑「甲」').click();
  await page.getByLabel(/片单名称/).fill('乙');
  const refused = await hold(page, '/wl_1', 'PATCH');
  await button('保存修改').click();
  await refused.arrived;
  await page.goBack();
  await page.getByText('片单里还没有番剧').waitFor();
  await refused.go();
  await toast.getByText('已有同名片单').waitFor();
  assert.ok(wl.list('甲'));
  // 结果不明时关窗，重试成功后同样只提示。
  await button('编辑片单').click();
  await page.getByLabel(/片单名称/).fill('丙');
  wl.state.faults.push({ abort: true });
  wl.state.receiptFaults = 1;
  await button('保存修改').click();
  await dialog.getByText('还没确认是否保存成功').waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  await button('按原内容重试').click();
  await toast.getByText('已保存片单').waitFor();
  assert.ok(wl.list('丙'));
  assert.match(page.url(), /watchlists\/wl_1$/);
});

test('WL-19 移出等待期间新选的番不会被清掉', async (t) => {
  const { page, wl, button, toast } = await open(t, { lists: [{ name: '甲', items: ids(0, 5) }] });
  await page.getByRole('link', { name: /甲/ }).click();
  await button('批量整理').click();
  await button('选择 样片001').click();
  const removing = await hold(page, '/changes');
  await button('移出片单').click();
  await removing.arrived;
  await button('选择 样片002').click();
  await removing.go();
  await toast.getByText('已移出 1 部').waitFor();
  await page.getByText('已选 1 部').waitFor();
  assert.equal(await button('选择 样片002').getAttribute('aria-pressed'), 'true');
  await button('移出片单').click();
  await toast.getByText('已移出 1 部').waitFor();
  await page.locator('.wl-bulk').waitFor({ state: 'detached' });
  assert.deepEqual(wl.list('甲').items, ids(2, 5));
});

test('WL-20 随机结果迟到时，离页、换条件或开始别的操作后都不跳转', async (t) => {
  const { page, wl, button, toast } = await open(t, {
    lists: [{ name: '甲', items: ids(0, 12) }],
  });
  const at = () => new URL(page.url()).hash;
  const here = '#/library/watchlists/wl_1',
    pick = button('帮我挑一部'),
    status = (name) =>
      page.getByRole('group', { name: '按状态筛选' }).getByRole('button', { name });
  const enter = async () => {
    await page.getByRole('link', { name: /甲/ }).click();
    await page.getByText('显示 12 / 12 部').waitFor();
  };
  const start = async () => {
    const waiting = await hold(page, '/wl_1/pick');
    await pick.click();
    await waiting.arrived;
    return waiting;
  };
  await enter();
  let late = await start();
  await page.getByRole('link', { name: '全部片单' }).click();
  await page.locator('.wl-deck').waitFor();
  await late.go();
  assert.equal(at(), '#/library/watchlists');
  // 离开后又回到同一张片单，旧结果同样作废。
  await enter();
  late = await start();
  await page.getByRole('link', { name: '全部片单' }).click();
  await enter();
  await late.go();
  assert.equal(at(), here);
  assert.ok(await pick.isEnabled());
  // 换条件后旧的成功和失败都不出现。
  for (const how of [undefined, 'drop']) {
    late = await start();
    await status(/想看/).click();
    await page.getByText('显示 2 / 12 部').waitFor();
    assert.ok(await pick.isEnabled(), '新条件下可以马上再挑');
    await late.go(how);
    assert.equal(at(), here);
    assert.equal(await toast.count(), 0);
    await status(/全部/).click();
    await page.getByText('显示 12 / 12 部').waitFor();
  }
  // 已经打开编辑或开始选番，不打断。
  late = await start();
  await button('编辑片单').click();
  await page.getByLabel(/片单名称/).fill('写到一半');
  await late.go();
  assert.equal(at(), here);
  assert.equal(await page.getByLabel(/片单名称/).inputValue(), '写到一半');
  await button('取消').click();
  late = await start();
  await button('批量整理').click();
  await button('选择 样片001').click();
  await late.go();
  assert.equal(at(), here);
  await page.getByText('已选 1 部').waitFor();
  await button('退出批量整理').click();
  // 没有被打断的照常跳转，仍在时的失败照常提示。
  late = await start();
  await late.go('drop');
  await toast.waitFor();
  assert.equal(at(), here);
  await pick.click();
  await page.waitForURL('**/#/subject/**');
  assert.ok(wl.list('甲').items.includes(at().split('/').at(-1)));
});

/** 两处片单搜索，各自从同一张 20 部的片单进入，时钟停住由测试推进。 */
const SEARCHES = [
  ['片单内筛选', '/wl_1/items'],
  ['添加番剧', '/wl_1/candidates'],
];
async function searching(t, adding) {
  const lab = await open(t, { lists: [{ name: '甲', items: ids(0, 20) }] });
  const { page, button, dialog } = lab;
  await page.getByRole('link', { name: /甲/ }).click();
  await page.getByText('显示 20 / 20 部').waitFor();
  if (adding) {
    await button('添加番剧').click();
    await dialog.getByRole('button', { name: '全部番剧' }).click();
    await dialog.getByRole('checkbox', { name: /样片021/ }).waitFor();
  }
  const box = (adding ? dialog : page).getByRole('searchbox', { name: '搜索番名、别名或标签' });
  await box.focus();
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 60_000));
  return { ...lab, box };
}
for (const [i, [place, path]] of SEARCHES.entries()) {
  test(`WL-21 ${place}停顿 150 毫秒查一次，回车和清除立即查，拼音上屏后才查`, async (t) => {
    const { page, wl, box, errors } = await searching(t, i === 1);
    const asked = () =>
      wl
        .sent(path)
        .map((c) => c.body.q)
        .filter(Boolean);
    const total = wl.sent(path).length;
    const now = (list, text) =>
      eventually(async () => JSON.stringify(asked()) === JSON.stringify(list), text);
    // 每次按键都重新计时，连输只查最后的完整内容。
    for (const key of '样片0') {
      await page.keyboard.insertText(key);
      await page.clock.runFor(149);
    }
    assert.deepEqual(asked(), []);
    await page.clock.runFor(1);
    await now(['样片0'], '停顿 150 毫秒后没有查询');
    // 时钟不动，回车也要立即查，之后不再补发一次。
    await page.keyboard.insertText('0');
    await page.keyboard.press('Enter');
    await now(['样片0', '样片00'], '回车没有立即查询');
    await page.clock.runFor(1000);
    // 组字期间不查，中途的回车只用来选字。
    const cdp = await page.context().newCDPSession(page);
    const compose = (text) =>
      cdp.send('Input.imeSetComposition', {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      });
    await page.keyboard.insertText('x');
    await compose('ri');
    await page.clock.runFor(1000);
    await compose("ri'chang");
    await box.evaluate((el) =>
      el.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }),
      ),
    );
    await page.clock.runFor(1000);
    assert.equal(await box.inputValue(), "样片00xri'chang");
    assert.deepEqual(asked(), ['样片0', '样片00'], '拼音没有上屏就查了');
    await cdp.send('Input.insertText', { text: '日常' });
    assert.equal(await box.inputValue(), '样片00x日常');
    await page.clock.runFor(149);
    assert.deepEqual(asked(), ['样片0', '样片00']);
    await page.clock.runFor(1);
    await now(['样片0', '样片00', '样片00x日常'], '上屏后没有查询');
    const before = wl.sent(path).length;
    await page.getByRole('button', { name: '清除搜索' }).click();
    await eventually(() => wl.sent(path).length === before + 1, '清除后没有立即查询');
    await page.clock.runFor(1000);
    assert.equal(await box.inputValue(), '');
    assert.equal(wl.sent(path).length, total + 4, '有多余的查询');
    assert.deepEqual(errors, []);
  });

  test(`WL-22 ${place}换词后中止旧查询，迟到的结果不出现，勾选还在`, async (t) => {
    const adding = i === 1;
    const { page, wl, box, button, dialog } = await searching(t, adding);
    if (adding) await dialog.getByRole('checkbox', { name: /样片021/ }).check();
    const cancelled = [];
    page.on('requestfailed', (r) => {
      if (r.url().endsWith(path)) cancelled.push(r.postDataJSON().q);
    });
    const late = await hold(page, path);
    await page.keyboard.insertText('样片00');
    await page.keyboard.press('Enter');
    await late.arrived;
    await box.fill('样片012');
    await page.keyboard.press('Enter');
    const shown = async () =>
      adding
        ? (await dialog.locator('.wl-dialog-body').getByRole('checkbox').count()) === 1
        : (await page.getByText('显示 1 / 20 部').count()) === 1;
    await eventually(shown, '新查询没有结果');
    await eventually(() => cancelled.length === 1, '旧查询没有中止');
    await late.go();
    assert.deepEqual(cancelled, ['样片00']);
    assert.ok(await shown(), '迟到的结果盖掉了新的');
    assert.equal(await box.inputValue(), '样片012');
    assert.equal(await page.getByRole('alert').count(), 0, '主动中止不是错误');
    if (adding) await button('加入 1 部').waitFor();
    assert.equal(writes(wl).length, 0);
  });
}

test('WL-23 查询刚生效时接着打的字不被盖掉，清空筛选仍会清空输入框', async (t) => {
  const { page, wl, box } = await searching(t, false);
  // 条件生效、页面刚更新的那一刻再打一个字，这是旧值最容易写回输入框的时机。
  await box.evaluate((el) => {
    const seen = new MutationObserver(() => {
      if (!document.querySelector('.wl-summary')) return;
      seen.disconnect();
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      set.call(el, '样片01');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      window.typed = true;
    });
    seen.observe(document.body, { childList: true, subtree: true });
  });
  await page.keyboard.insertText('样片0');
  await page.clock.runFor(150);
  await page.waitForFunction(() => window.typed);
  await eventually(() => wl.sent('/wl_1/items').at(-1).body.q === '样片0', '没有查询');
  assert.equal(await box.inputValue(), '样片01');
  await page.clock.runFor(150);
  await eventually(() => wl.sent('/wl_1/items').at(-1).body.q === '样片01', '没有查新词');
  await page.locator('.wl-filter').getByRole('button', { name: '清空筛选' }).click();
  await page.getByText('显示 20 / 20 部').waitFor();
  assert.equal(await box.inputValue(), '');
  await page.clock.runFor(1000);
  assert.equal(wl.sent('/wl_1/items').at(-1).body.q, undefined);
  // 即使还没发出第一笔查询，清空也要取消正在等待的输入。
  await box.fill('待清空');
  await page.clock.runFor(100);
  await page.locator('.wl-filter').getByRole('button', { name: '清空筛选' }).click();
  assert.equal(await box.inputValue(), '');
  await page.clock.runFor(1000);
  assert.ok(!wl.sent('/wl_1/items').some((r) => r.body.q === '待清空'));
});

for (const [width, dark] of [
  [360, true],
  [390, false],
  [1440, false],
])
  test(`WL-15 ${width} 宽${dark ? '深色' : '浅色'}不横向溢出，操作条不被遮住`, async (t) => {
    const long = '很长的片单名字'.repeat(4).slice(0, 24);
    const { page, button, dialog, toast } = await open(t, {
      width,
      dark,
      subjects: makeSubjects(60),
      lists: [{ name: '空的' }, { name: long, description: '简介'.repeat(45), items: ids(0, 60) }],
    });
    const fits = async (step) => {
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(wide <= 0, `${step} 横向溢出 ${wide}px`);
    };
    const inside = async (locator, step) => {
      const box = await locator.boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= width + 1, step + ' 超出屏幕');
      return box;
    };
    await page.locator('.wl-deck').first().waitFor();
    await fits('总览');
    await page.getByRole('link', { name: new RegExp(long) }).click();
    await page.locator('.wl-cell').first().waitFor();
    await fits('单内');
    const phone = width <= 760;
    assert.equal(await button('筛选与搜索').isVisible(), phone);
    if (phone) await button('筛选与搜索').click();
    await button('#日常').click();
    await fits('筛选');
    if (phone) {
      await button('收起筛选').click();
      await page.locator('.wl-summary').getByText('日常').waitFor();
    }
    await button('批量整理').click();
    await page.locator('.wl-pick').first().click();
    const bar = await inside(page.locator('.wl-bulk'), '操作条');
    if (phone) {
      const nav = await page.locator('.tab-bar').boundingBox();
      assert.ok(bar.y + bar.height <= nav.y, '操作条被底部导航遮住');
      assert.ok(bar.height < 80, '操作条应排成一行');
    }
    for (const name of ['全选本页', '移出片单', '加入片单', '退出批量整理']) {
      const box = await inside(page.locator('.wl-bulk').getByRole('button', { name }), name);
      assert.ok(box.height >= 36, name + ' 点击区域太小');
    }
    await button('加入片单').click();
    await inside(dialog, '弹窗');
    await inside(dialog.getByRole('button', { name: /加入 .* 张片单|保存修改/ }), '保存按钮');
    await page.keyboard.press('Escape');
    await button('移出片单').click();
    await inside(toast, '提示');
    await fits('提示');
  });
