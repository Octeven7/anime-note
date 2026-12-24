/*
 * 团子陪看弹窗的数据层。popup.js 只通过 window.DangoSource 取数据，接口对齐后只需替换这里。
 *
 * - 扩展内通过 worker.js 读取真实目录、绑定分集和管理本机批次。
 * - 直接用浏览器打开 popup.html（mock）：全部使用模拟数据，便于预览和验收界面。
 *   可用 ?state=empty 预览没有待同步记录、没有识别结果的状态，?scene= 预览各个界面状态（见下方 mock）。
 *
 * 候选字段与 Web 目录接口一致：id、name、name_cn、image_url、air_date、score、
 * eps，书架条目另带 status、watched。分集字段与 /api/catalog/:id 的 episodes 一致。
 */
(() => {
  const live = typeof chrome !== 'undefined' && !!chrome.runtime?.id;
  const syncOrigin = 'https://dangonote.com';
  /** 播放页浮窗（panel.html，嵌在 dock.js 的 iframe 里）还是工具栏弹窗。 */
  const embed = document.documentElement.dataset.embed === 'panel';
  const params = new URLSearchParams(location.search);
  const sleep = (ms, signal) =>
    new Promise((resolve, reject) => {
      const t = setTimeout(resolve, ms);
      signal?.addEventListener('abort', () => {
        clearTimeout(t);
        reject(new DOMException('aborted', 'AbortError'));
      });
    });

  // ---------- 模拟目录 ----------
  // 评分、年份、集数仅用于界面验收，不代表真实资料。
  const SUBJECTS = [
    {
      id: 'subject_mock-ice',
      name: '氷の城壁',
      name_cn: '冰之城墙',
      aliases: ['冰之城壁', 'Koori no Jouheki'],
      air_date: '2025-04-06',
      score: 7.6,
      eps: 13,
      sp: 1,
      status: 'doing',
      watched: 2,
    },
    {
      id: 'subject_mock-frieren',
      name: '葬送のフリーレン',
      name_cn: '葬送的芙莉莲',
      aliases: ['芙莉莲', 'Frieren'],
      air_date: '2023-09-29',
      score: 8.9,
      eps: 28,
      status: 'doing',
      watched: 17,
    },
    {
      id: 'subject_mock-apothecary',
      name: '薬屋のひとりごと 第2期',
      name_cn: '药屋少女的呢喃 第二季',
      aliases: ['药屋少女', '药师少女的独语'],
      air_date: '2025-01-10',
      score: 8.1,
      eps: 24,
      status: 'doing',
      watched: 9,
    },
    {
      id: 'subject_mock-bocchi',
      name: 'ぼっち・ざ・ろっく！',
      name_cn: '孤独摇滚！',
      aliases: ['孤独摇滚', 'Bocchi the Rock'],
      air_date: '2022-10-08',
      score: 9.0,
      eps: 12,
      sp: 0,
      status: 'collect',
      watched: 12,
    },
    {
      id: 'subject_mock-dungeon',
      name: 'ダンジョン飯',
      name_cn: '迷宫饭',
      aliases: ['Dungeon Meshi'],
      air_date: '2024-01-04',
      score: 8.3,
      eps: 24,
    },
    {
      id: 'subject_mock-86',
      name: '86―エイティシックス―',
      name_cn: '86 -不存在的战区-',
      aliases: ['86', 'Eighty Six'],
      air_date: '2021-04-10',
      score: 8.0,
      eps: 11,
      sp: 1,
    },
    {
      id: 'subject_mock-ice-movie',
      name: '氷の城壁 特別編',
      name_cn: '冰之城墙 特别篇',
      aliases: ['冰之城墙'],
      air_date: '2025-09-20',
      score: null,
      eps: 1,
    },
    {
      id: 'subject_mock-long',
      name: 'とても長いタイトルのアニメーション作品 ～副題もそれなりに長い～',
      name_cn: '一部名字特别长的动画作品 ～副标题也相当长～',
      aliases: [],
      air_date: '',
      score: 6.4,
      eps: 12,
    },
  ];
  const norm = (s) =>
    String(s || '')
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[\s·・\-–—_:：!！?？,，.。'"「」『』《》()（）[\]【】]/g, '');
  function toCandidate(s) {
    const { aliases, sp, ...rest } = s;
    return { ...rest, image_url: null };
  }
  function mockSearch(q) {
    const key = norm(q);
    return SUBJECTS.filter((s) =>
      [s.name, s.name_cn, ...s.aliases].some((n) => norm(n).includes(key)),
    )
      .sort(
        (a, b) =>
          (b.status === 'doing') - (a.status === 'doing') || (b.score || 0) - (a.score || 0),
      )
      .map(toCandidate);
  }
  function mockEpisodes(id) {
    const s = SUBJECTS.find((x) => x.id === id);
    if (!s) return [];
    const start = s.air_date ? new Date(s.air_date + 'T00:00:00') : null;
    const today = new Date('2025-06-20T00:00:00');
    const list = [];
    for (let i = 1; i <= s.eps; i++) {
      const air = start ? new Date(start.getTime() + (i - 1) * 7 * 864e5) : null;
      list.push({
        id: `bgm-episode-mock-${id}-${i}`,
        type: 0,
        sort: i,
        name_cn: i === 1 ? '初次见面的冬天' : i === 3 ? '不想被看见的那一面' : '',
        name: '',
        airdate: air ? air.toISOString().slice(0, 10) : '',
        aired:
          !air || air <= today || s.status !== 'doing' || s.id !== 'subject_mock-ice' || i <= 10,
        watched: (s.watched || 0) >= i,
      });
    }
    for (let i = 1; i <= (s.sp || 0); i++)
      list.push({
        id: `bgm-episode-mock-${id}-sp${i}`,
        type: 1,
        sort: i,
        name_cn: '特别篇',
        name: '',
        airdate: '',
        aired: true,
        watched: false,
      });
    return list;
  }

  // ---------- 模拟的本页与待同步状态（仅浏览器预览） ----------
  const empty = params.get('state') === 'empty';
  // 模拟截图：一张带时间的色块，界面验收用。
  const shot = (sec, hue) =>
    'data:image/svg+xml,' +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><defs><linearGradient id="g" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 70% 72%)"/><stop offset="1" stop-color="hsl(${hue + 50} 60% 45%)"/></linearGradient></defs><rect width="320" height="180" fill="url(#g)"/><circle cx="250" cy="52" r="26" fill="#fff8" /><text x="16" y="164" font-family="sans-serif" font-size="18" font-weight="700" fill="#fff">${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}</text></svg>`,
    );
  const mock = {
    captureQuality: 720,
    focus: false,
    page: empty
      ? { host: 'www.example.com', enabled: false, detected: false, parsed: null }
      : {
          host: 'v.example-video.com',
          enabled: true,
          detected: true,
          parsed: {
            raw: '【冰之城墙  】全14集 超清中字(未删减版) 第3集',
            title: '冰之城墙',
            season: '',
            episode: '3',
          },
        },
    chosen: null,
    shortcut: 'Alt+Shift+D',
    // draft: 网页编辑器里还有没保存的草稿时为 true，弹窗才显示「未保存笔记」。
    recent: empty
      ? null
      : { title: '冰之城墙 第 2 话', url: '#', draft: params.get('draft') !== '0' },
    batches: empty
      ? []
      : [
          {
            id: 'b1',
            meta: {
              title: '冰之城墙',
              raw: '【冰之城墙  】全14集 超清中字(未删减版) 第3集',
              episode: '3',
              season: '',
            },
            binding: {
              subjectId: 'subject_mock-ice',
              episodeId: 'bgm-episode-mock-subject_mock-ice-3',
              label: '冰之城墙 · 第 3 话',
            },
            rows: [192, 540, 611, 905, 1170, 1302].map((s, i) => ({
              id: 'r' + i,
              seconds: s,
              text: i === 5 ? '她终于把伞递过去了' : '',
              image: i % 3 === 2 ? '' : shot(s, 190 + i * 25),
            })),
          },
          {
            id: 'b2',
            meta: { title: '葬送的芙莉莲', raw: '葬送的芙莉莲 EP18', episode: '18', season: '' },
            rows: [75, 1388].map((s, i) => ({ id: 's' + i, seconds: s, text: '', image: '' })),
          },
        ],
  };
  // ?scene= 预览各个状态：watching 播放中、finished 看完待同步、saving 等网页保存、
  // idle 待命、enable 站点未启用、nopage 非视频页；noshortcut 预览没设快捷键。
  const scene = params.get('scene');
  mock.tabId = 1;
  if (mock.batches[0]) mock.batches[0].tab = 1;
  if (['watching', 'finished', 'saving'].includes(scene) && mock.batches[0])
    mock.chosen = { ...mock.batches[0].binding, title: '冰之城墙', episodeLabel: '第 3 话' };
  if (scene === 'finished') mock.page.ended = true;
  if (scene === 'saving' && mock.batches[0]) {
    mock.batches[0].sealed = true;
    mock.batches[0].receipt = { noteId: 'note_mock', subjectId: 'subject_mock-ice' };
  }
  // 没在播放的几种状态：本页没有未同步的记录，才显示待命画面。
  if (['idle', 'enable', 'nopage'].includes(scene) && mock.batches[0]) mock.batches[0].tab = 9;
  if (scene === 'idle') mock.page.detected = false;
  if (scene === 'enable') Object.assign(mock.page, { enabled: false, detected: false });
  if (scene === 'nopage') mock.page = { host: '', enabled: false, detected: null, parsed: null };
  if (params.has('noshortcut')) mock.shortcut = '';
  const listeners = new Set();
  const emit = () => listeners.forEach((fn) => fn());

  // ---------- 扩展内（live） ----------
  async function send(type, extra = {}) {
    const result = await chrome.runtime.sendMessage({ type, ...extra });
    if (result?.error) throw Error(result.error);
    return result;
  }

  async function catalog(params, signal) {
    const requestId = crypto.randomUUID();
    const cancel = () => {
      void send('cancelCatalog', { requestId }).catch(() => {});
    };
    if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      return await send('catalog', { ...params, requestId });
    } finally {
      signal?.removeEventListener('abort', cancel);
    }
  }
  async function liveState() {
    const data = await chrome.storage.local.get(null);
    const { tab, detection, chosen, prepared } = await send('pageState');
    let host = '',
      pattern = '',
      enabled = false;
    try {
      const url = new URL(tab.url);
      if (['https:', 'http:'].includes(url.protocol)) {
        host = url.hostname;
        pattern = url.protocol + '//' + url.hostname + '/*';
        enabled = await chrome.permissions.contains({ origins: [pattern] });
      }
    } catch {}
    const commands = await chrome.commands.getAll();

    const detected = detection;
    const batches = Object.entries(data)
      .filter(([key, batch]) => key.startsWith('batch:') && Array.isArray(batch?.rows))
      .map(([key, batch]) => ({
        ...batch,
        id: key.slice('batch:'.length),
        binding: batch.site === syncOrigin ? batch.binding : null,
        receipt: batch.site === syncOrigin ? batch.receipt : null,
      }))
      .reverse();
    return {
      focus: !!data.focus,
      captureQuality: data.captureQuality === 1080 ? 1080 : 720,

      page: {
        host,
        pattern,
        enabled: enabled && !!detected,
        detected: detected?.detected ?? null,
        parsed: detected?.parsed ?? null,
        ended: !!detected?.ended,
      },
      chosen,
      shortcut: commands.find((c) => c.name === 'mark')?.shortcut || '',
      recent:
        data.recent?.draft && data.recent.url?.startsWith(syncOrigin + '/#/') ? data.recent : null,
      prepared,
      batches,
      tabId: tab?.id,
    };
  }

  const invalidTime = (row) =>
    !Number.isInteger(row.seconds) || row.seconds < 0 || row.seconds > 359999;
  window.DangoSource = {
    mode: live ? 'live' : 'mock',
    /** 直接打开 HTML 时供原型预览。 */
    catalogMock: !live,
    async state() {
      return live ? liveState() : structuredClone(mock);
    },
    invalidTime,
    needsTimeRepair(batch) {
      return (
        batch.site === syncOrigin && batch.sealed && !batch.receipt && batch.rows.some(invalidTime)
      );
    },
    repairTimes(id, changes) {
      return send('repairTimes', { id, changes });
    },
    onChange(fn) {
      listeners.add(fn);
      if (live) {
        chrome.storage.onChanged.addListener(fn);
      }
    },
    async searchSubjects(q, signal) {
      if (live) {
        const { result } = await catalog({ query: q }, signal);
        if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
        return (result.items || []).map((item) => ({
          ...item,
          score: item.score_exact ?? item.score,
          image_url: item.bangumi_id ? syncOrigin + '/api/posters/' + item.bangumi_id : null,
        }));
      }
      await sleep(260, signal);
      return mockSearch(q);
    },
    async shelf(signal) {
      if (live) return [];
      await sleep(180, signal);
      return SUBJECTS.filter((s) => s.status === 'doing').map(toCandidate);
    },
    async episodes(subjectId, signal) {
      if (live) {
        const { result } = await catalog({ subjectId }, signal);
        if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
        return result.episodes || [];
      }
      await sleep(220, signal);
      return mockEpisodes(subjectId);
    },
    async setCaptureQuality(value) {
      const captureQuality = value === 1080 ? 1080 : 720;
      if (live) return chrome.storage.local.set({ captureQuality });
      mock.captureQuality = captureQuality;
      emit();
    },
    async setFocus(value) {
      if (live) return chrome.storage.local.set({ focus: value });
      mock.focus = value;
      emit();
    },
    /** 将选集应用到当前播放页的下一次标记。 */
    async setChosen(binding) {
      if (live) {
        await send('currentBinding', { binding });
        emit();
        return;
      }
      mock.chosen = binding;
      emit();
    },
    /** 为已有批次确认作品和集数。 */
    async bindBatch(id, binding) {
      if (live) return send('bind', { id, ...binding });
      const b = mock.batches.find((x) => x.id === id);
      if (b) b.binding = binding;
      emit();
    },
    async enable(pattern) {
      if (!live) {
        mock.page.enabled = true;
        emit();
        return;
      }
      if (!pattern) throw Error('请在视频网页打开团子陪看');
      if (!(await chrome.permissions.request({ origins: [pattern] })))
        throw Error('需要授权当前站点');
      await send('enable');
      emit();
    },
    async mark() {
      if (live) return send('mark');
      await sleep(200);
      const target = mock.batches[0];
      let row = null;
      if (target) {
        const seconds = 1400 + target.rows.length * 9;
        row = { id: 'n' + Date.now(), seconds, text: '', image: shot(seconds, 330) };
        target.rows.push(row);
      }
      emit();
      // 模拟 capture.js：非专注模式记下后，浮窗切到这条记录。
      if (row && !mock.focus && embed) location.hash = `record=${target.id}:${row.id}`;
    },
    /** 结束本批次，在对应作品详情中同步并编辑。 */
    async finish(id) {
      if (live) return send('open', { id });
      await sleep(500);
      const b = mock.batches.find((x) => x.id === id);
      mock.batches = mock.batches.filter((x) => x.id !== id);
      if (b) mock.recent = { title: b.binding?.label || b.meta.title, url: '#' };
      emit();
    },
    async deleteBatch(id) {
      if (live) return send('deleteBatch', { id });
      mock.batches = mock.batches.filter((batch) => batch.id !== id);
      emit();
    },
    /** 删掉刚记下的一帧。批次删空时整批删除。 */
    async removeRow(id, mark) {
      if (live) return send('removeRow', { id, mark });
      const b = mock.batches.find((x) => x.id === id);
      if (!b) return;
      b.rows = b.rows.filter((r) => r.id !== mark);
      if (!b.rows.length) mock.batches = mock.batches.filter((x) => x !== b);
      emit();
    },
    /** 修改刚记下的一条：时间和随想。沿用 worker 的 edit（批次未封存时可改）。 */
    async editRow(id, mark, seconds, text) {
      if (live) return send('edit', { id, mark, seconds, text });
      await sleep(160);
      const row = mock.batches.find((b) => b.id === id)?.rows.find((r) => r.id === mark);
      if (!row) throw Error('记录已进入同步，可在网页修改');
      Object.assign(row, { seconds, text });
      emit();
    },
    /** 弹窗里「在播放页打开浮窗」：注入 dock.js 并打开。 */
    async openDock() {
      if (live) {
        await send('dock');
        window.close();
      }
    },
    /** 浮窗 → 播放页宿主（dock.js）：尺寸、关闭、记录完成。 */
    toDock(type, extra = {}) {
      if (embed && window.parent !== window)
        window.parent.postMessage({ channel: 'dango-panel', type, ...extra }, '*');
    },
    embed,
    /** 采用网页「用团子陪看记录本集」带来的选集：沿用 worker 的 attach，下一次标记绑定这一集。 */
    async attachPrepared() {
      if (live) {
        await send('attach');
        emit();
        return;
      }
    },
    async openRecent(url) {
      if (live) return chrome.tabs.create({ url });
    },
    async openShortcutSettings() {
      if (live) return chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
    },
  };
})();
