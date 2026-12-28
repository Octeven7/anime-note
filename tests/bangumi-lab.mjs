import { storeBundle } from '../server/catalog.mjs';
import { before, after } from 'node:test';
import { laboratory, launch, webBundle } from './companion-lab.mjs';

// 合成的 Bangumi：授权、账号和收藏都在内存里，不访问外网，也没有真实账号。
export function fakeBangumi() {
  const site = {
    account: { id: 42, username: 'momo_test' },
    items: [],
    privateItems: [],
    publicReads: 0,
    privateReads: 0,
    episodeFailures: new Set(),
    exchangeFails: false,
    /** 令牌被撤销，或续期被拒 */
    revoked: false,
    renewFails: false,
    /** 按 Bangumi 用户名分开的私密收藏，没有写的用 privateItems */
    shelves: {},
    /** 每次读私密收藏的用户名 */
    reads: [],
    /** 收藏接口返回前先等它。后两个只拦私密收藏和逐集进度 */
    gate: null,
    privateGate: null,
    episodeGate: null,
  };
  const page = (all, offset) => ({ total: all.length, data: all.slice(offset, offset + 50) });
  const fetchImpl = async (target, options = {}) => {
    const url = new URL(target);
    const renewing = String(options.body).includes('grant_type=refresh_token');
    if (url.pathname === '/oauth/access_token' && renewing && site.renewFails)
      return Response.json({ error: 'private-upstream-detail' }, { status: 400 });
    if (url.pathname !== '/oauth/access_token' && url.pathname !== '/v0/me' && site.revoked)
      return Response.json({ error: 'private-upstream-detail' }, { status: 401 });
    if (url.pathname === '/oauth/access_token')
      return site.exchangeFails
        ? Response.json({ error: 'private-upstream-detail' }, { status: 500 })
        : Response.json({
            access_token: 'synthetic',
            refresh_token: 'synthetic',
            expires_in: 3600,
          });
    if (url.pathname === '/v0/me') return Response.json(site.account);
    const episodes = url.pathname.match(/^\/v0\/users\/-\/collections\/(\d+)\/episodes$/);
    if (episodes) {
      const id = Number(episodes[1]);
      await site.episodeGate;
      if (site.episodeFailures.has(id)) return Response.json({}, { status: 500 });
      return Response.json({
        total: 2,
        data: [1, 2].map((n) => ({ episode: { id: id * 100 + n }, type: n === 1 ? 2 : 0 })),
      });
    }
    if (/^\/v0\/users\/[^/]+\/collections$/.test(url.pathname)) {
      site.privateReads++;
      const name = decodeURIComponent(url.pathname.split('/')[3]);
      site.reads.push(name);
      const all = [...site.items, ...(site.shelves[name] ?? site.privateItems)];
      await site.gate;
      await site.privateGate;
      return Response.json(page(all, Number(url.searchParams.get('offset'))));
    }
    return Response.json({}, { status: 404 });
  };
  const client = {
    async publicAnimeCollections(_, offset) {
      site.publicReads++;
      await site.gate;
      return page(site.items, offset);
    },
    // 本站没有的作品，确认导入时补录资料。
    subjectBundle: async (id) => ({
      subject: { id, type: 2, name: `测试动画 ${id}` },
      episodes: [],
      characters: [],
      persons: [],
    }),
  };
  return {
    site,
    app: {
      client,
      bangumiOptions: {
        clientId: 'client',
        clientSecret: 'synthetic',
        encryptionKey: 'ab'.repeat(32),
        fetchImpl,
      },
    },
  };
}
export const collected = (id, more = {}) => ({
  subject_id: id,
  subject_type: 2,
  type: 3,
  private: false,
  rate: 8,
  ep_status: 1,
  comment: '',
  subject: { name: `测试动画 ${id}` },
  ...more,
});
/** 本站目录里放好这些作品，每部两集。 */
export function stock(db, ids) {
  return ids.map((id) =>
    storeBundle(db, {
      subject: { id, type: 2, name: `测试动画 ${id}` },
      episodes: [1, 2].map((sort) => ({
        id: id * 100 + sort,
        sort,
        type: 0,
        name: `第 ${sort} 话`,
      })),
      characters: [],
      persons: [],
    }),
  );
}

export async function bangumiLab(t, browser, bundle, invite = true) {
  const fake = fakeBangumi();
  const lab = await laboratory(t, browser, bundle, { invite, app: fake.app });
  const { client: page, origin } = lab;
  await page.addInitScript(() => {
    // 引导弹窗不在本组测试范围内。
    const get = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key) {
      return key.includes('welcome') ? (get.call(this, key) ?? '1') : get.call(this, key);
    };
  });
  // 夹具的网页不由服务端提供，浏览器自己跟随 303 会得到 404。先走真实回调，再由页面跳到它给的地址。
  await page.route('**/api/integrations/bangumi/oauth/callback?*', async (route) => {
    const reply = await route.fetch({ maxRedirects: 0 });
    await route.fulfill({
      contentType: 'text/html',
      body: `<script>location.replace(${JSON.stringify(reply.headers().location)})</script>`,
    });
  });
  const calls = [];
  page.context().on('request', (req) => {
    const url = new URL(req.url());
    if (url.origin === origin && /\/bangumi/.test(url.pathname))
      calls.push({
        method: req.method(),
        path: url.pathname,
        body: req.method() === 'GET' ? null : req.postDataJSON(),
      });
  });
  const count = (path, method = 'POST') =>
    calls.filter((x) => x.path === path && x.method === method).length;
  /** 走真实接口完成绑定，不经过界面。版本由这次登录自己查。 */
  async function bind(userId, query = 'code=synthetic', request = page.context().request) {
    const headers = { Origin: origin, 'X-Expected-User-Id': userId };
    const now = await (await request.get(origin + LINK, { headers })).json();
    const started = await request.post(origin + CONNECT, {
      headers,
      data: { bindingVersion: now.bindingVersion },
    });
    const state = new URL((await started.json()).url).searchParams.get('state');
    const back = await request.get(
      origin + '/api/integrations/bangumi/oauth/callback?state=' + state + '&' + query,
      { maxRedirects: 0 },
    );
    return back.headers().location;
  }
  /** 另一台设备：独立的浏览器上下文，用同一个站内账号单独登录。 */
  async function device(userId, username) {
    const other = await browser.newContext();
    t.after(() => other.close());
    const login = await other.request.post(origin + '/api/auth/login', {
      headers: { Origin: origin },
      data: { username, password: lab.password },
    });
    if (!login.ok()) throw Error('第二台设备登录失败 ' + login.status());
    const headers = { Origin: origin, 'X-Expected-User-Id': userId };
    return {
      async bind(account) {
        if (account) fake.site.account = account;
        const back = await bind(userId, 'code=synthetic', other.request);
        if (!back.endsWith('bangumi=connected')) throw Error('第二台设备绑定失败');
      },
      async unlink() {
        const now = await (await other.request.get(origin + LINK, { headers })).json();
        const gone = await other.request.delete(origin + LINK, {
          headers,
          data: { bindingVersion: now.bindingVersion },
        });
        if (!gone.ok()) throw Error('第二台设备解绑失败');
      },
    };
  }
  /** 合成的授权页。answer 为 null 时停在授权页，否则带着结果跳回本站。 */
  async function consent(answer) {
    const visits = [];
    await page.unroute('https://bgm.tv/**');
    await page.route('https://bgm.tv/**', (route) => {
      const state = new URL(route.request().url()).searchParams.get('state');
      visits.push(state);
      const back = origin + '/api/integrations/bangumi/oauth/callback?state=' + state + '&';
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body:
          '<h1>合成授权页</h1>' +
          (answer === null
            ? ''
            : `<script>location.replace(${JSON.stringify(back + answer)})</script>`),
      });
    });
    return visits;
  }
  /** 页面自己最近一次查到的绑定版本，也就是界面正在显示的那份。 */
  let shown = Promise.resolve(null);
  page.on('response', (res) => {
    if (res.url() === origin + LINK && res.request().method() === 'GET' && res.ok())
      shown = res.json().then(
        (x) => x.bindingVersion,
        () => null, // 页面已经离开，读不到就算了
      );
  });
  const version = () => shown;
  const open = (hash = '#/settings/bangumi') => page.goto(origin + '/' + hash);
  return { ...lab, ...fake, page, calls, count, bind, device, consent, open, version };
}

export const PREVIEW = '/api/me/import/bangumi/preview',
  APPLY = '/api/me/import/bangumi/apply',
  CONNECT = '/api/me/bangumi/connect',
  LINK = '/api/me/bangumi/connection';
export const button = (page, name) => page.getByRole('button', { name, exact: true });
export const field = (page) => page.getByLabel(/Bangumi 个人主页链接/);
export const source = (page, name) => page.getByRole('radio', { name });
export const shelf = (db, user) =>
  db.prepare('SELECT count(*) n FROM collections WHERE user_id=?').get(user).n;
export const gate = () => {
  let release;
  const wait = new Promise((ok) => (release = ok));
  return { wait, release };
};

/** 整个文件共用一套浏览器和网页构建。运行器会并发执行各文件，拆开会多占内存。 */
export function suite() {
  let browser, bundle;
  before(async () => {
    [bundle, browser] = await Promise.all([webBundle(), launch()]);
  });
  after(async () => {
    await browser?.close();
  });
  const start = (t, invite) => bangumiLab(t, browser, bundle, invite);
  /** 已绑定、有两部公开收藏的账号，停在 Bangumi 设置页。 */
  async function bound(t, ids = [201, 202]) {
    const lab = await start(t);
    stock(lab.db, ids);
    lab.site.items = ids.map((id) => collected(id));
    const user = await lab.signIn('import_user');
    if (!(await lab.bind(user)).endsWith('bangumi=connected')) throw Error('隔离测试绑定失败');
    lab.calls.length = 0;
    const phone = await lab.device(user, 'import_user');
    return { ...lab, user, phone };
  }
  async function boundOpen(t, ids) {
    const lab = await bound(t, ids);
    await lab.open();
    await lab.page
      .getByText(/已绑定 @momo_test/)
      .first()
      .waitFor();
    return lab;
  }
  return { start, bound, boundOpen };
}
