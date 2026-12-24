/*
 * 团子陪看界面，工具栏弹窗（popup.html）和播放页浮窗（panel.html）共用。
 * 设计稿 docs/companion-redesign/drafts.html：
 *   上面一张「正在看」卡片看状态（作品、集数、本集记了几张），下面一个随状态变化的主按钮。
 *   状态：待命 → 确认这一集 → 播放中 → 刚记下 → 看完待同步 → 等网页保存。
 *   一屏只有一个实色按钮；其余是圆形图标或胶囊按钮。画质、专注、快捷键收进设置。
 *   待同步收成底部计数，点开是列表。
 * 数据都经 window.DangoSource（popup-data.js），这里只管界面和交互。
 */
const S = window.DangoSource;
const EMBED = !!S.embed;
const app = document.getElementById('app');
const toastRoot = document.getElementById('toast-root');

let data = null;
const ui = {
  picking: false,
  pickFor: null, // 为哪批待同步记录补选集；null 表示为当前页选集
  query: '',
  density: readDensity(),
  results: null,
  loading: false,
  error: '',
  subject: null,
  episodes: null,
  epLoading: false,
  episodeId: '',
  suggestEp: '',
  record: null, // { batch, row }：刚记下、正在编辑的那一条
  recordDraft: null, // { time, text }
  editTime: false,
  busy: '',
  view: 'home', // home | batches | settings
  guess: null, // 按播放页标题在目录里查到的候选：{ key, subject, episode }
};
let searchTimer = 0,
  searchController = null,
  episodeController = null;

function readDensity() {
  try {
    return localStorage.getItem('dango-companion:density') === 'compact' ? 'compact' : 'rich';
  } catch {
    return 'rich';
  }
}

// ---------- 小工具 ----------
function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}
const NS = 'http://www.w3.org/2000/svg';
const ICONS = {
  search: ['<circle cx="11" cy="11" r="7"/>', '<path d="m20 20-3.6-3.6"/>'],
  back: ['<path d="M14.5 6 8.5 12l6 6"/>'],
  swap: ['<path d="M4 9h13l-3.5-3.5M20 15H7l3.5 3.5"/>'],
  close: ['<path d="M6 6l12 12M18 6 6 18"/>'],
  pen: ['<path d="M4 20h4L19 9l-4-4L4 16z"/>'],
  sliders: [
    '<path d="M4 8h16M4 16h16"/>',
    '<circle cx="9" cy="8" r="2.6" fill="#ffd34d"/>',
    '<circle cx="15" cy="16" r="2.6" fill="#ff9ec2"/>',
  ],
  help: [
    '<circle cx="12" cy="12" r="9"/>',
    '<path d="M9.6 9.3a2.5 2.5 0 1 1 3.4 2.3c-.7.3-1 .8-1 1.5v.4"/>',
    '<circle cx="12" cy="17" r=".6" fill="currentColor"/>',
  ],
  trash: ['<path d="M4.5 7h15M9.5 7V5h5v2M6.5 7l1 12h9l1-12"/>'],
  camera: [
    '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3z"/>',
    '<circle cx="12" cy="13" r="3"/>',
  ],
  check: ['<path d="M20 6 9 17l-5-5"/>'],
  upload: ['<path d="M12 16V5M7 10l5-5 5 5M5 19h14"/>'],
  external: [
    '<path d="M15 3h6v6"/>',
    '<path d="M10 14 21 3"/>',
    '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  ],
  sparkle: [
    '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/>',
  ],
  dock: [
    '<rect x="3" y="5" width="18" height="14" rx="3.5"/>',
    '<path d="M14.5 5.8v12.4"/>',
    '<rect x="15.4" y="7.6" width="3.8" height="8.8" rx="1.4" fill="#ffd34d" stroke="none"/>',
  ],
};
// 线宽按设计稿：圆形图标按钮 2，换集和垃圾桶 2.2，关闭、返回和上传 2.6，其余 2.4。
const STROKE = {
  sliders: 2,
  dock: 2,
  help: 2,
  swap: 2.2,
  trash: 2.2,
  close: 2.6,
  back: 2.6,
  upload: 2.6,
};
function icon(name, size = 16) {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', String(STROKE[name] || 2.4));
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = ICONS[name].join('');
  return svg;
}
function star() {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('width', 12);
  svg.setAttribute('height', 12);
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML =
    '<path fill="currentColor" d="M12 2.5l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.4l-5.9 3.1 1.2-6.5L2.5 9.4l6.6-.9z"/>';
  return svg;
}
function dango(size = 30) {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('viewBox', '0 0 48 48');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML =
    '<path d="M11.3 37C6.4 37 4 33.7 4 28.7C4 18 13.3 11 24 11C34.7 11 44 18 44 28.7C44 33.7 41.6 37 36.7 37Z" fill="#E89AA8" stroke-width="2.4" stroke-linejoin="round" style="stroke:var(--dango-outline)"/>' +
    '<path d="M13.7 19.6L14.3 27.1M18.7 19.6L19.3 27.1" stroke="#3A2A2E" stroke-width="2.2" stroke-linecap="round"/>';
  return svg;
}
/** 待命时睡着的抹茶团子（设计稿同款：闭眼和鼻涕泡）。 */
function sleepyDango() {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('width', 56);
  svg.setAttribute('height', 56);
  svg.setAttribute('viewBox', '0 0 48 48');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML =
    '<path d="M11.3 37C6.4 37 4 33.7 4 28.7C4 18 13.3 11 24 11C34.7 11 44 18 44 28.7C44 33.7 41.6 37 36.7 37Z" fill="#cfe9c9" stroke="#5c8f55" stroke-width="2.2"/>' +
    '<path d="M12 24h5M20 24h5" stroke="#3A2A2E" stroke-width="2.2" stroke-linecap="round"/>' +
    '<circle cx="31" cy="27" r="3" fill="none" stroke="#8ab6e8" stroke-width="1.6"/>';
  return svg;
}
// 没有海报时的色块：设计稿的蓝、绿渐变加白字，按标题轮换。
const BUBBLES = [
  'linear-gradient(160deg, #a7c4ff, #4b63c9)',
  'linear-gradient(160deg, #c7e9d5, #3c8f6a)',
  'linear-gradient(160deg, #ffc7da, #d0567f)',
  'linear-gradient(160deg, #d9c8ff, #7a5cc9)',
];
function poster(s, large) {
  const title = s.name_cn || s.name || s.title || '';
  let hash = 0;
  for (const ch of title) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  const box = h('span', {
    class: 'poster' + (large ? ' is-large' : ''),
    style: `background:${BUBBLES[hash % BUBBLES.length]}`,
  });
  const fallback = h(
    'span',
    { class: 'fallback', 'aria-hidden': 'true' },
    [...title.replace(/^[\s\d-]+/, '')][0] || '番',
  );
  const url = s.image_url || s.image;
  if (url) {
    const img = h('img', { src: url, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' });
    img.addEventListener('error', () => img.replaceWith(fallback));
    box.append(img);
  } else box.append(fallback);
  return box;
}
const year = (s) => (s.air_date || '').slice(0, 4);
const titleOf = (s) => s.name_cn || s.name || s.title || '未命名作品';
function clock(sec) {
  const s = Math.max(0, Math.floor(sec)),
    hh = Math.floor(s / 3600),
    mm = Math.floor((s % 3600) / 60),
    ss = String(s % 60).padStart(2, '0');
  return hh ? `${hh}:${String(mm).padStart(2, '0')}:${ss}` : `${String(mm).padStart(2, '0')}:${ss}`;
}
/** 「12:34」「1:02:03」或纯秒数 → 秒；格式不对返回 null。 */
function parseClock(text) {
  const t = String(text).trim();
  if (/^\d{1,6}$/.test(t)) return Number(t) <= 359999 ? Number(t) : null;
  const m = t.match(/^(?:(\d{1,2})[:：])?(\d{1,3})[:：](\d{1,2})$/);
  if (!m || Number(m[3]) > 59 || (m[1] && Number(m[2]) > 59)) return null;
  return Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}
function epLabel(ep) {
  return ep.type === 0 ? `第 ${ep.sort} 话` : `特别篇 ${ep.sort}`;
}
function toast(text, error) {
  toastRoot.replaceChildren(
    h(
      'div',
      { class: 'toast' + (error ? ' is-error' : ''), role: error ? 'alert' : 'status' },
      text,
    ),
  );
  clearTimeout(toast.t);
  toast.t = setTimeout(() => toastRoot.replaceChildren(), 2600);
}
async function act(name, fn) {
  if (ui.busy) return;
  ui.busy = name;
  render();
  try {
    await fn();
  } catch (e) {
    toast(e.message || '操作没有成功', true);
  } finally {
    ui.busy = '';
    render();
  }
}
/** 多行输入框随内容长高。 */
function grow(el) {
  el.style.height = 'auto';
  el.style.height = el.scrollHeight + 'px';
}

// ---------- 渲染 ----------
function render() {
  if (!data) return;
  const active = document.activeElement;
  const key = active?.dataset?.key,
    start = active?.selectionStart,
    end = active?.selectionEnd;
  app.replaceChildren(...[view()].flat(Infinity).filter(Boolean));
  if (key) {
    const again = app.querySelector(`[data-key="${key}"]`);
    if (again) {
      again.focus();
      if (start != null && again.setSelectionRange) again.setSelectionRange(start, end);
    }
  }
  for (const el of app.querySelectorAll('textarea.grow'))
    if (el === document.activeElement || !el.classList.contains('title-input')) grow(el);
  if (ui.view === 'home' && !ui.picking && !ui.record) void resolveGuess();
}

function view() {
  if (ui.view === 'settings') return settingsView();
  if (ui.view === 'batches') return batchesView();
  if (ui.picking) return pickView();
  return homeView();
}
function openView(name) {
  ui.view = name;
  render();
}

// ---------- 小部件 ----------
function iconButton(name, label, onclick, extra = '') {
  return h(
    'button',
    {
      type: 'button',
      class: 'ibtn' + (extra ? ' ' + extra : ''),
      title: label,
      'aria-label': label,
      disabled: !!ui.busy,
      onclick,
    },
    icon(name, name === 'back' || name === 'help' ? 16 : extra.includes('sm') ? 15 : 18),
  );
}
function statusPill(on, text, grow) {
  return h(
    'span',
    {
      class: 'status' + (on ? ' is-on' : '') + (grow ? ' is-grow' : ''),
      title: text,
    },
    h('i', { class: 'dot', 'aria-hidden': 'true' }),
    h('span', null, text),
  );
}
function topBar(status, withDock) {
  if (EMBED) return null;
  return h(
    'header',
    { class: 'top' },
    dango(28),
    h('h1', null, '团子陪看'),
    status,
    h('span', { class: 'spacer' }),
    withDock ? iconButton('dock', '贴到播放器旁', () => act('dock', () => S.openDock())) : null,
    iconButton('sliders', '设置', () => openView('settings')),
  );
}
/** 面板（待同步、设置、选集）的顶栏：返回 + 标题。 */
function panelBar(title, back, extra) {
  return h(
    'header',
    { class: 'top' },
    iconButton('back', '返回', back),
    h('h1', null, title),
    extra || null,
  );
}
function shortcutHint(after) {
  return data.shortcut
    ? ['按 ', h('kbd', null, data.shortcut), after]
    : [
        h(
          'button',
          { type: 'button', class: 'chip-btn', onclick: () => void S.openShortcutSettings() },
          '快捷键未设置',
        ),
      ];
}
/** 绑定或批次 → 卡片里显示的作品名、集数和海报。 */
function workOf(b) {
  if (!b) return null;
  const parts = (b.label || '').split(' · ');
  return {
    title: b.title || parts[0] || '',
    episode: b.episodeLabel || (parts.length > 1 ? parts.at(-1) : ''),
    year: b.year || '',
    image_url: b.image_url || null,
  };
}
function tally(batch, title, sub, tone) {
  const shots = (batch?.rows || []).filter((r) => r.image).slice(-3);
  return h(
    'div',
    { class: 'tally' + (tone ? ' is-' + tone : '') },
    shots.length
      ? h(
          'span',
          { class: 'thumbs', 'aria-hidden': 'true' },
          shots.map((r) => h('img', { src: r.image, alt: '' })),
        )
      : null,
    h('span', { class: 'tally-text' }, h('strong', null, title), h('span', null, sub)),
  );
}
/** 「正在看」卡片：上面作品和集数，下面本集的记录情况。 */
function nowCard({ eyebrow, work, unknown, dashed, corner, swap, foot }) {
  const swapBtn = swap ? iconButton('swap', corner ? '不是，换一集' : '换一集', swap, 'sm') : null;
  return h(
    'section',
    {
      class: 'now' + (unknown || dashed ? ' is-unknown' : ''),
      'aria-label': eyebrow || work.title,
    },
    h(
      'div',
      { class: 'now-main' },
      unknown
        ? h('span', { class: 'poster is-unknown', 'aria-hidden': 'true' }, '?')
        : poster({ title: work.title, image_url: work.image_url }, true),
      h(
        'div',
        { class: 'now-text' },
        eyebrow ? h('span', { class: 'eyebrow' }, eyebrow) : null,
        h('span', { class: 'work', title: work.title }, work.title),
        work.episode
          ? h('span', { class: 'ep-line' }, h('b', null, work.episode), corner ? null : swapBtn)
          : null,
      ),
      corner ? swapBtn : null,
    ),
    foot || null,
  );
}
function batchesPill() {
  const n = data.batches?.length || 0;
  if (!n) return null;
  return h(
    'button',
    { type: 'button', class: 'pill', onclick: () => openView('batches') },
    '待同步',
    h('em', null, n),
  );
}
function recentPill() {
  const r = data.recent;
  if (!r) return null;
  return h(
    'button',
    {
      type: 'button',
      class: 'pill is-action is-note',
      title: r.title,
      onclick: () => void S.openRecent(r.url),
    },
    icon('pen', 12),
    '未保存的笔记 ↗',
  );
}
function foot(...right) {
  const left = batchesPill();
  const items = right.filter(Boolean);
  if (!left && !items.length) return null;
  return h('footer', { class: 'foot' }, left, h('span', { class: 'spacer' }), items);
}

// ---------- 状态 ----------
/** 当前播放页对应的那批记录：同一标签页、还没封存的优先，其次是同一集的。 */
function currentBatch() {
  const list = data.batches || [];
  const ch = data.chosen;
  const sameEp = (b) => !ch || !b.binding || b.binding.episodeId === ch.episodeId;
  return (
    list.find((b) => b.tab === data.tabId && data.tabId != null && sameEp(b)) ||
    (ch ? list.find((b) => b.binding?.episodeId === ch.episodeId) : null) ||
    null
  );
}
function stateOf() {
  const p = data.page || {};
  const cur = currentBatch();
  if (cur && (cur.receipt || cur.sealed)) return 'saving';
  const playing = p.host && p.enabled && p.detected !== false;
  if (cur && (!playing || p.ended)) return 'finished';
  if (!p.host) return 'nopage';
  if (!p.enabled) return 'enable';
  if (p.detected === false) return 'idle';
  if (!data.chosen) return 'confirm';
  return 'watching';
}

/** 看完和等保存两个状态的顶栏：播完、离开播放页都算「已播完」，暂停在中途才是「没有在播放」。 */
function endedLabel(p) {
  return p.ended || !p.host || !p.enabled || p.detected === false ? '已播完' : '没有在播放';
}
function homeView() {
  if (ui.record) return recordView();
  const p = data.page || {};
  const state = stateOf();
  const cur = currentBatch();
  switch (state) {
    case 'nopage':
    case 'enable':
    case 'idle':
      return [
        topBar(
          statusPill(
            state === 'idle',
            state === 'nopage'
              ? '当前页不是视频网页'
              : state === 'enable'
                ? `${p.host} 还没启用`
                : `${p.host} 待命`,
          ),
        ),
        sleepyCard(state),
        foot(recentPill()),
      ];
    case 'confirm':
      return [topBar(statusPill(true, `${p.host} 播放中`), true), confirmBlock(), foot()];
    case 'watching':
      return [
        topBar(statusPill(true, `${p.host} 播放中`), true),
        watchingBlock(cur),
        foot(syncPill(cur)),
      ];
    case 'finished':
      return [topBar(statusPill(false, endedLabel(p))), finishedBlock(cur), foot()];
    case 'saving':
      return [topBar(statusPill(false, '已播完')), savingBlock(cur), foot()];
  }
}

function sleepyCard(state) {
  const p = data.page || {};
  return h(
    'section',
    { class: 'sleepy' },
    sleepyDango(),
    state === 'enable'
      ? [
          h('strong', null, `在 ${p.host} 用团子陪看？`),
          h(
            'button',
            {
              type: 'button',
              class: 'btn btn-yellow',
              disabled: !!ui.busy,
              onclick: () =>
                act('enable', async () => {
                  await S.enable(p.pattern);
                  toast('已启用，以后在这个网站播放时自动待命');
                }),
            },
            '在此站自动待命',
          ),
        ]
      : state === 'nopage'
        ? [
            h('strong', null, '打开一个视频网页再来吧'),
            h('span', { class: 'muted' }, '支持 B 站等视频网站'),
          ]
        : [
            h('strong', null, '开始播放后，这里会亮起来'),
            h('span', { class: 'muted' }, shortcutHint(' 随时记下一帧')),
          ],
  );
}

// 状态 2：检测到视频，还没确认这一集
function confirmBlock() {
  const p = data.page || {};
  const parsed = p.parsed;
  const swap = () => openPick(null, parsed?.title, parsed?.episode);
  if (data.prepared) {
    const work = workOf(data.prepared);
    return [
      nowCard({ eyebrow: '是这一集吗？', work, swap, dashed: true, corner: true }),
      primary('是这集', () =>
        act('attach', async () => {
          await S.attachPrepared();
          toast('下一次记录将归到这一集');
        }),
      ),
    ];
  }
  if (parsed?.title) {
    const g = ui.guess?.key === guessKey() ? ui.guess : null;
    const work = g?.subject
      ? {
          title: titleOf(g.subject),
          episode: g.episode ? epLabel(g.episode) : parsed.episode ? `第 ${parsed.episode} 话` : '',
          image_url: g.subject.image_url,
        }
      : { title: parsed.title, episode: parsed.episode ? `第 ${parsed.episode} 话` : '' };
    return [
      nowCard({ eyebrow: '是这一集吗？', work, swap, dashed: true, corner: true }),
      primary('是这集', () => {
        if (g?.subject && g.episode)
          act('choose', async () => {
            const binding = bindingOf(g.subject, g.episode);
            await S.setChosen(binding);
            toast(`已选好：${binding.label}`);
          });
        else swap();
      }),
    ];
  }
  return [
    nowCard({ eyebrow: '这是哪一集？', work: { title: '还没确认' }, unknown: true }),
    primary('搜索番剧选集', () => openPick(null), 'search'),
  ];
}
function guessKey() {
  const parsed = data.page?.parsed;
  return parsed?.title ? parsed.title + '\u0000' + (parsed.episode || '') : '';
}
/** 在后台按播放页标题查一次目录：首个候选里集数唯一对上时，「是这集」可以直接确认。 */
async function resolveGuess() {
  const key = guessKey();
  if (!key || data.chosen || data.prepared || ui.guess?.key === key || stateOf() !== 'confirm')
    return;
  const parsed = data.page.parsed;
  ui.guess = { key };
  try {
    const [subject] = await S.searchSubjects(parsed.title);
    if (!subject || ui.guess?.key !== key) return;
    const eps = parsed.episode ? await S.episodes(subject.id) : [];
    const hits = eps.filter(
      (ep) => ep.type === 0 && String(ep.sort) === String(Number(parsed.episode)),
    );
    if (ui.guess?.key !== key) return;
    ui.guess = { key, subject, episode: hits.length === 1 ? hits[0] : null };
    render();
  } catch {}
}
function bindingOf(s, ep) {
  return {
    subjectId: s.id,
    episodeId: ep.id,
    title: titleOf(s),
    year: year(s),
    image_url: s.image_url || null,
    episodeLabel: epLabel(ep),
    label: `${titleOf(s)} · ${epLabel(ep)}`,
  };
}
function primary(label, onclick, iconName, tone = 'yellow') {
  return h(
    'button',
    {
      type: 'button',
      class: `btn btn-${tone} btn-block btn-hero`,
      disabled: !!ui.busy,
      onclick,
    },
    iconName ? icon(iconName, 20) : null,
    label,
  );
}

// 状态 3：播放中
function watchingBlock(cur) {
  const parsed = data.page?.parsed;
  const n = cur?.rows.length || 0;
  return [
    nowCard({
      // 浮窗顶栏已经写着「团子陪看」，卡片里不再写「正在看」，说明也更短（设计稿 ⑨）。
      eyebrow: EMBED ? null : '正在看',
      work: workOf(data.chosen),
      swap: () => openPick(null, parsed?.title, parsed?.episode),
      foot: n
        ? tally(
            cur,
            `本集已记 ${n} 张`,
            EMBED ? '存在这台电脑上' : '存在这台电脑上，看完再同步到手记',
          )
        : tally(null, '本集还没记', '看到想留下的画面就记一帧'),
    }),
    markButton(),
    h(
      'p',
      { class: 'hint' },
      data.shortcut ? ['或', ...shortcutHint('')] : shortcutHint(''),
      ' · 截图 ',
      h(
        'button',
        {
          type: 'button',
          class: 'chip-btn',
          title: '截图画质，在设置里切换',
          onclick: () => openView('settings'),
        },
        data.captureQuality + 'p',
      ),
    ),
  ];
}
function markButton() {
  return h(
    'button',
    {
      type: 'button',
      class: 'btn btn-yellow btn-block btn-hero',
      disabled: !!ui.busy,
      onclick: () =>
        act('mark', async () => {
          await S.mark();
          if (S.mode === 'live' && !EMBED) window.close();
          else if (data.focus || !EMBED) toast('已记下当前画面');
        }),
    },
    icon('camera', 20),
    ui.busy === 'mark' ? '正在记录…' : '记下这一帧',
  );
}
function syncPill(cur) {
  if (!cur?.binding) return null;
  return h(
    'button',
    {
      type: 'button',
      class: 'pill is-action is-sync',
      disabled: !!ui.busy,
      onclick: () => finish(cur),
    },
    icon('upload', 13),
    ui.busy === 'finish:' + cur.id ? '同步中…' : '看完了，同步',
  );
}

// 状态 5：看完了，本集待同步
function finishedBlock(cur) {
  const work = workOf(cur.binding) || { title: cur.meta?.title || '未识别的视频' };
  const n = cur.rows.length;
  return [
    nowCard({
      eyebrow: '刚看完',
      work,
      unknown: !cur.binding,
      foot: tally(
        cur,
        `记了 ${n} 张，还没同步`,
        cur.binding ? '同步后在网页里整理成本集手记' : '先选好是哪一集，再同步',
      ),
    }),
    cur.binding
      ? primary(
          ui.busy === 'finish:' + cur.id ? '同步中…' : '同步到手记',
          () => finish(cur),
          'upload',
          'sync',
        )
      : primary('选集', () => openPick(cur.id, cur.meta?.title, cur.meta?.episode), 'search'),
    h('p', { class: 'hint' }, '接着看下一集？直接播放，会自动开一组新记录'),
  ];
}

// 状态 6：本机已封存，只有收到回执后才能确认网页已接收。
function savingBlock(cur) {
  const work = workOf(cur.binding) || { title: cur.meta?.title || '这批记录' };
  const n = cur.rows.length;
  if (S.needsTimeRepair(cur))
    return [
      nowCard({
        eyebrow: '时间超出范围',
        work,
        foot: tally(cur, n + ' 张保存在本机', '修正时间后可重新同步', 'wait'),
      }),
      primary('修正时间', () => repairTimes(cur)),
    ];
  return [
    nowCard({
      eyebrow: cur.receipt ? '等你保存' : '未收到回执',
      work,
      foot: cur.receipt
        ? tally(cur, `${n} 张已经传到网页`, '在网页点「保存记录」后，这里会自动清掉', 'wait')
        : tally(
            cur,
            `${n} 张保存在本机`,
            cur.binding ? '若网页没有收到记录，请重试同步' : '请先选好这一集',
            'wait',
          ),
    }),
    cur.receipt || cur.binding
      ? primary(cur.receipt ? '去网页保存 ↗' : '重试同步', () => finish(cur))
      : primary('选集', () => openPick(cur.id, cur.meta?.title, cur.meta?.episode), 'search'),
  ];
}

// 状态 4：刚记下一帧（浮窗里，非专注模式）
function recordView() {
  const found = recordRow();
  const label = found?.batch
    ? `${found.batch.binding?.label || found.batch.meta?.title || '这一集'} · 已记 ${found.batch.rows.length} 张`
    : '刚记下';
  return [
    EMBED
      ? null
      : h(
          'header',
          { class: 'top' },
          dango(28),
          statusPill(true, label, true),
          iconButton('sliders', '设置', () => openView('settings')),
        ),
    recordBlock(),
  ];
}
function recordRow() {
  if (!ui.record) return null;
  const b = data.batches.find((x) => x.id === ui.record.batch);
  return b && { batch: b, row: b.rows.find((r) => r.id === ui.record.row) };
}
function recordBlock() {
  const found = recordRow();
  if (!found?.row)
    return h('section', { class: 'record' }, h('p', { class: 'muted' }, '正在读取刚记下的画面…'));
  const { batch, row } = found;
  if (!ui.recordDraft) ui.recordDraft = { time: clock(row.seconds), text: row.text || '' };
  const d = ui.recordDraft;
  const seconds = parseClock(d.time);
  return h(
    'section',
    { class: EMBED ? 'record' : 'record drop-in', 'aria-label': '刚记下的画面' },
    h(
      'div',
      { class: 'record-head' },
      h('h2', null, '刚记下'),
      ui.editTime
        ? h('input', {
            class: 'time-input',
            value: d.time,
            inputmode: 'numeric',
            'aria-label': '时间',
            'aria-invalid': seconds == null ? 'true' : null,
            dataset: { key: 'rec-time' },
            oninput: (e) => {
              d.time = e.target.value;
            },
            onkeydown: (e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                ui.editTime = false;
                render();
              }
            },
            onblur: () => {
              ui.editTime = false;
              render();
            },
          })
        : h(
            'button',
            {
              type: 'button',
              class: 'time-chip' + (seconds == null ? ' is-invalid' : ''),
              title: '改时间',
              'aria-label': `时间 ${d.time}，点击修改`,
              onclick: () => {
                ui.editTime = true;
                render();
                requestAnimationFrame(() => {
                  const input = app.querySelector('[data-key="rec-time"]');
                  input?.focus();
                  input?.select();
                });
              },
            },
            d.time,
            icon('pen', 11),
          ),
      h('span', { class: 'spacer' }),
      iconButton('trash', '删掉这张', () => removeRow(batch, row), 'sm ghost'),
      iconButton('close', '收起并保留修改', saveRecord, 'sm ghost'),
    ),
    row.image
      ? h('img', { class: 'record-shot', src: row.image, alt: `${clock(row.seconds)} 的画面` })
      : h('p', { class: 'record-noshot' }, '这一帧没能截图，只记下了时间点'),
    h(
      'label',
      { class: 'record-note' },
      h('span', { class: 'sr-only' }, '此刻的想法'),
      h('textarea', {
        class: 'grow',
        rows: 2,
        maxlength: 1000,
        placeholder: '写一句此刻的想法（可不填）',
        dataset: { key: 'rec-text' },
        value: d.text,
        oninput: (e) => {
          d.text = e.target.value;
          grow(e.target);
        },
        onkeydown: (e) => {
          if (!e.isComposing && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) saveRecord();
        },
      }),
    ),
    h(
      'button',
      {
        type: 'button',
        class: 'btn btn-yellow btn-block',
        disabled: !!ui.busy || seconds == null,
        onclick: saveRecord,
      },
      ui.busy === 'edit' ? '保存中…' : '保存',
      h('kbd', null, 'Ctrl+Enter'),
    ),
  );
}
function recordDirty(d) {
  const row = recordRow()?.row;
  return (
    d.writing || !row || d.text.trim() !== (row.text || '') || parseClock(d.time) !== row.seconds
  );
}
function saveRecord() {
  const record = ui.record;
  const d = ui.recordDraft;
  if (!record || !d || ui.busy) return;
  if (parseClock(d.time) == null) return toast('请先修改时间，再保存这张画面', true);
  act('edit', async () => {
    if (recordDirty(d)) await persistRecord(record, d);
    if (ui.recordDraft !== d) return;
    // A capture or dock close may be waiting for this write, including after a retry.
    if (dockParams().get('record') !== record.batch + ':' + record.row) {
      await readHash();
      return;
    }
    toast('已保存');
    closeRecord();
  });
}
// Manual save and the next capture share the pending write for this editor.
function persistRecord(record, d) {
  if (!d.writing) {
    d.writing = (async () => {
      while (ui.recordDraft === d) {
        const time = d.time;
        const text = d.text.trim();
        const seconds = parseClock(time);
        if (seconds == null) throw Error('请先修改时间，再保存这张画面');
        await S.editRow(record.batch, record.row, seconds, text);
        if (time === d.time && text === d.text.trim()) break;
      }
    })().finally(() => {
      delete d.writing;
    });
  }
  return d.writing;
}
function removeRow(batch, row) {
  confirmDialog({
    title: '删掉这一帧？',
    body: '截图、时间点和随想会从这台电脑上删除。',
    action: '删掉',
    run: () =>
      act('remove-row', async () => {
        await S.removeRow(batch.id, row.id);
        closeRecord();
        toast('已删掉');
      }),
  });
}
function dockParams() {
  return new URLSearchParams(location.hash.slice(1));
}
function recordDone(params) {
  S.toDock('record-done', { tick: Number(params.get('t')), close: params.get('view') === 'close' });
}
function closeRecord() {
  if (!ui.record) return;
  ui.record = null;
  ui.recordDraft = null;
  ui.editTime = false;
  recordDone(dockParams());
  render();
}

// ---------- 待同步列表 ----------
function batchesView() {
  const list = data.batches || [];
  return [
    panelBar('待同步', () => openView('home'), h('span', { class: 'muted small' }, '最多 5 条')),
    list.length
      ? h('ul', { class: 'sheet' }, list.map(batchItem))
      : h('p', { class: 'empty' }, '没有待同步的记录。'),
  ];
}
function batchItem(b) {
  const work = workOf(b.binding);
  const name = work
    ? `${work.title}${work.episode ? ' · ' + work.episode : ''}`
    : b.meta?.title || '未识别的视频';
  const finishing = ui.busy === 'finish:' + b.id;
  const [state, tone, label, run] = S.needsTimeRepair(b)
    ? ['时间超出范围', 'need', '修正时间', () => repairTimes(b)]
    : b.receipt
      ? ['等网页保存', 'wait', '去保存', () => finish(b)]
      : !b.binding
        ? ['还没选集', 'need', '选集', () => openPick(b.id, b.meta?.title, b.meta?.episode)]
        : b.sealed
          ? ['未收到回执', 'wait', '重试同步', () => finish(b)]
          : ['还没同步', '', finishing ? '同步中…' : '同步', () => finish(b)];
  return h(
    'li',
    { class: 'batch' },
    work
      ? poster({ title: work.title, image_url: work.image_url })
      : h('span', { class: 'poster is-unknown', 'aria-hidden': 'true' }, '?'),
    h(
      'div',
      { class: 'batch-text' },
      h('strong', { title: name }, name),
      h(
        'span',
        null,
        h('span', { class: 'state' + (tone ? ' is-' + tone : '') }, state),
        ` · ${b.rows.length} 张`,
      ),
    ),
    h(
      'button',
      { type: 'button', class: 'btn btn-small', disabled: !!ui.busy, onclick: run },
      b.receipt ? label + ' ↗' : label,
    ),
    iconButton('trash', '删除这条待同步记录：' + name, () => confirmBatchDelete(b), 'sm ghost'),
  );
}
function finish(b) {
  act('finish:' + b.id, async () => {
    await S.finish(b.id);
    if (S.mode === 'mock') toast(b.receipt ? '已打开网页' : '已同步');
  });
}
function confirmBatchDelete(batch) {
  confirmDialog({
    title: '删除这条待同步记录？',
    body: '只删除这台电脑上的时间点、截图和随想。',
    action: '删除',
    run: () =>
      act('delete:' + batch.id, async () => {
        await S.deleteBatch(batch.id);
        if (ui.record?.batch === batch.id) closeRecord();
        if (ui.pickFor === batch.id) closePick();
      }),
  });
}
function confirmDialog({ title, body, action, run }) {
  const prompt = h(
    'dialog',
    { class: 'batch-limit', 'aria-labelledby': 'confirm-title' },
    h('h2', { id: 'confirm-title' }, title),
    h('p', null, body),
    h(
      'div',
      { class: 'row' },
      h(
        'button',
        { type: 'button', class: 'btn', autofocus: true, onclick: () => prompt.close() },
        '取消',
      ),
      h(
        'button',
        {
          type: 'button',
          class: 'btn btn-danger',
          onclick: () => {
            prompt.close();
            run();
          },
        },
        action,
      ),
    ),
  );
  prompt.addEventListener('close', () => prompt.remove(), { once: true });
  document.body.append(prompt);
  prompt.showModal();
}

// ---------- 设置 ----------
function settingsView() {
  const p = data.page || {};
  const version = globalThis.chrome?.runtime?.getManifest?.().version;
  return [
    panelBar('设置', () => openView('home')),
    h(
      'section',
      { class: 'settings' },
      settingRow(
        '截图画质',
        '从下一张生效，最高以视频源为准',
        segmented(
          '截图画质',
          [
            [720, '720p'],
            [1080, ['1080p', h('small', null, '限免')]],
          ],
          data.captureQuality,
          (q) =>
            act('quality', async () => {
              await S.setCaptureQuality(q);
              toast('新截图最高 ' + q + 'p，以视频源为准');
            }),
        ),
      ),
      settingRow(
        '专注模式',
        '按快捷键只记录，不弹出卡片',
        h(
          'label',
          { class: 'switch' },
          h('input', {
            type: 'checkbox',
            role: 'switch',
            'aria-label': '专注模式',
            checked: data.focus,
            onchange: (e) => void S.setFocus(e.target.checked),
          }),
        ),
      ),
      settingRow(
        '记录快捷键',
        data.shortcut || '还没设置',
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn-small btn-quiet',
            onclick: () => void S.openShortcutSettings(),
          },
          '修改',
        ),
      ),
      p.host
        ? settingRow(
            '这个网站自动待命',
            p.host,
            h(
              'label',
              {
                class: 'switch',
                // 插件只能开启站点权限；关闭要到扩展的站点访问设置里移除。
                title: p.enabled ? '要关闭，请在扩展的站点访问设置里移除这个网站' : '开启',
              },
              h('input', {
                type: 'checkbox',
                role: 'switch',
                'aria-label': '这个网站自动待命',
                checked: !!p.enabled,
                disabled: !!p.enabled || !!ui.busy,
                onchange: (e) => {
                  if (!e.target.checked) return;
                  act('enable', async () => {
                    await S.enable(p.pattern);
                    toast('已启用，以后在这个网站播放时自动待命');
                  });
                },
              }),
            ),
          )
        : null,
      settingRow(
        '选番列表',
        null,
        segmented(
          '候选显示方式',
          [
            ['rich', '带海报'],
            ['compact', '紧凑'],
          ],
          ui.density,
          (d) => {
            ui.density = d;
            try {
              localStorage.setItem('dango-companion:density', d);
            } catch {}
            render();
          },
        ),
      ),
    ),
    h(
      'footer',
      { class: 'set-foot' },
      iconButton(
        'help',
        '使用教程',
        () => void S.openRecent('https://dangonote.com/#/companion'),
        'sm',
      ),
      version ? h('span', { class: 'muted small' }, '团子陪看 ' + version) : null,
    ),
  ];
}
function settingRow(title, sub, control) {
  return h(
    'div',
    { class: 'set-row' },
    h('div', null, h('strong', null, title), sub ? h('small', null, sub) : null),
    control,
  );
}
function segmented(label, options, value, onpick) {
  return h(
    'div',
    { class: 'seg', role: 'group', 'aria-label': label },
    options.map(([v, text]) =>
      h(
        'button',
        {
          type: 'button',
          'aria-pressed': String(value === v),
          disabled: !!ui.busy,
          onclick: () => onpick(v),
        },
        text,
      ),
    ),
  );
}

// ---------- 选集面板 ----------
function pickView() {
  const batch = ui.pickFor && data.batches.find((b) => b.id === ui.pickFor);
  return [
    panelBar(batch ? `这批记录是哪一集` : ui.subject ? '选集' : '选番', () =>
      ui.subject ? ((ui.subject = null), render()) : closePick(),
    ),
    ui.subject ? episodeStep() : subjectStep(),
  ];
}

// ---------- 选番、选集 ----------
function openPick(batchId, query = '', episode = '') {
  ui.view = 'home';
  ui.picking = true;
  ui.pickFor = batchId;
  ui.query = query;
  ui.suggestEp = episode || '';
  ui.subject = null;
  ui.episodes = null;
  ui.episodeId = '';
  render();
  runSearch();
  requestAnimationFrame(() => app.querySelector('[data-key="q"]')?.focus());
}
function closePick() {
  searchController?.abort();
  episodeController?.abort();
  ui.picking = false;
  ui.pickFor = null;
  render();
}
function runSearch() {
  clearTimeout(searchTimer);
  searchController?.abort();
  const controller = (searchController = new AbortController());
  ui.loading = true;
  ui.error = '';
  render();
  const q = ui.query.trim();
  (q ? S.searchSubjects(q, controller.signal) : S.shelf(controller.signal))
    .then((items) => {
      if (controller.signal.aborted) return;
      ui.results = items;
      ui.loading = false;
      render();
    })
    .catch((e) => {
      if (controller.signal.aborted) return;
      ui.loading = false;
      ui.error = e.message || '搜索没有成功';
      render();
    });
}
function chooseSubject(s) {
  episodeController?.abort();
  const controller = (episodeController = new AbortController());
  ui.subject = s;
  ui.episodes = null;
  ui.episodeId = '';
  ui.epLoading = true;
  render();
  S.episodes(s.id, controller.signal)
    .then((eps) => {
      if (controller.signal.aborted) return;
      ui.episodes = eps;
      ui.epLoading = false;
      // 播放页标的集数只在正片里唯一匹配时预选，跨季或总集号对不上时让用户自己点。
      const hits = ui.suggestEp
        ? eps.filter((ep) => ep.type === 0 && String(ep.sort) === String(Number(ui.suggestEp)))
        : [];
      if (hits.length === 1) ui.episodeId = hits[0].id;
      render();
    })
    .catch((e) => {
      if (controller.signal.aborted) return;
      ui.epLoading = false;
      toast(e.message || '分集读取失败', true);
      render();
    });
}

function resultItem(s) {
  const compact = ui.density === 'compact';
  const y = year(s);
  const name = titleOf(s);
  const score = s.score
    ? h('span', { class: 'score', title: 'Bangumi 评分' }, star(), Number(s.score).toFixed(1))
    : null;
  const status =
    s.status === 'doing'
      ? h('span', { class: 'chip is-blue' }, s.watched ? `在看 · 已看 ${s.watched} 话` : '在看')
      : s.status === 'collect'
        ? h('span', { class: 'chip is-green' }, '看过')
        : null;
  return h(
    'li',
    null,
    h(
      'button',
      {
        type: 'button',
        class: 'result',
        onclick: () => chooseSubject(s),
        'aria-label': `${name}${y ? `（${y}）` : ''}${s.score ? `，评分 ${s.score}` : ''}`,
      },
      compact ? null : poster(s),
      h(
        'span',
        { class: 'result-body' },
        h('span', { class: 'result-title' }, compact ? `${name}（${y || '年份未知'}）` : name),
        compact
          ? null
          : [
              s.name && s.name !== name ? h('span', { class: 'result-sub' }, s.name) : null,
              h(
                'span',
                { class: 'result-meta' },
                y ? h('span', null, y) : h('span', null, '年份未知'),
                score,
                s.eps ? h('span', null, `${s.eps} 话`) : null,
                status,
              ),
            ],
      ),
      compact ? score : null,
    ),
  );
}

function subjectStep() {
  const q = ui.query.trim();
  const items = ui.results || [];
  return [
    // 播放页标题常很长：平时一行，聚焦后展开成多行，方便看全、改全文。
    h(
      'label',
      { class: 'search' },
      icon('search'),
      h('span', { class: 'sr-only' }, '搜索番剧'),
      h('textarea', {
        class: 'grow title-input',
        rows: 1,
        value: ui.query,
        placeholder: S.mode === 'live' ? '输入番名、译名或别名' : '番名、译名或别名，留空看书架',
        autocomplete: 'off',
        spellcheck: 'false',
        dataset: { key: 'q' },
        onfocus: (e) => grow(e.target),
        onblur: (e) => (e.target.style.height = ''),
        oninput: (e) => {
          ui.query = e.target.value.replace(/\n/g, ' ');
          grow(e.target);
          clearTimeout(searchTimer);
          searchTimer = setTimeout(runSearch, 250);
        },
        onkeydown: (e) => {
          if (e.key !== 'Enter' || e.shiftKey) return;
          e.preventDefault();
          if (items[0] && !ui.loading) chooseSubject(items[0]);
        },
      }),
    ),
    h(
      'div',
      { class: 'results-meta' },
      h(
        'p',
        { class: 'muted' },
        ui.loading
          ? '正在找…'
          : q
            ? `找到 ${items.length} 部`
            : S.mode === 'live'
              ? '搜索目录'
              : '书架 · 在看',
      ),
      h(
        'div',
        { class: 'seg', role: 'group', 'aria-label': '候选显示方式' },
        ['rich', 'compact'].map((d) =>
          h(
            'button',
            {
              type: 'button',
              dataset: { key: 'density-' + d },
              'aria-pressed': String(ui.density === d),
              onclick: () => {
                ui.density = d;
                try {
                  localStorage.setItem('dango-companion:density', d);
                } catch {}
                render();
              },
            },
            d === 'rich' ? '海报' : '紧凑',
          ),
        ),
      ),
    ),
    ui.error
      ? h('p', { class: 'empty', role: 'alert' }, ui.error)
      : ui.loading && !ui.results
        ? h(
            'div',
            { class: 'results' },
            h('div', { class: 'skeleton' }),
            h('div', { class: 'skeleton' }),
          )
        : items.length
          ? h(
              'ul',
              {
                class: 'results' + (ui.density === 'compact' ? ' is-compact' : ''),
                'aria-busy': String(ui.loading),
              },
              items.map(resultItem),
            )
          : h(
              'p',
              { class: 'empty' },
              q
                ? `没找到「${q}」。换个译名或原名试试。`
                : S.mode === 'live'
                  ? '输入番名搜索。'
                  : '书架里没有在看的番剧，输入番名搜索。',
            ),
  ];
}

function episodeButton(ep) {
  const selected = ui.episodeId === ep.id;
  const suggested =
    ui.suggestEp && ep.type === 0 && String(ep.sort) === String(Number(ui.suggestEp));
  return h(
    'li',
    null,
    h(
      'button',
      {
        type: 'button',
        class:
          'ep' +
          (ep.watched ? ' is-watched' : '') +
          (suggested ? ' is-suggested' : '') +
          (ep.aired === false ? ' is-unaired' : ''),
        'aria-pressed': String(selected),
        dataset: { key: 'ep-' + ep.id },
        'aria-label': `${epLabel(ep)}${ep.name_cn || ep.name ? ' ' + (ep.name_cn || ep.name) : ''}${ep.watched ? '，已看' : ''}${ep.aired === false ? '，未播出' : ''}${suggested ? '，播放页识别' : ''}`,
        title: [epLabel(ep), ep.name_cn || ep.name, ep.airdate].filter(Boolean).join(' · '),
        onclick: () => {
          ui.episodeId = ep.id;
          render();
        },
      },
      ep.sort,
      ep.watched ? h('span', { class: 'tick' }, icon('check', 9)) : null,
    ),
  );
}

function episodeStep() {
  const s = ui.subject;
  const eps = ui.episodes || [];
  const main = eps.filter((e) => e.type === 0),
    extra = eps.filter((e) => e.type !== 0);
  const chosen = eps.find((e) => e.id === ui.episodeId);
  const y = year(s);
  return [
    h(
      'section',
      { class: 'now is-compact' },
      h(
        'div',
        { class: 'now-main' },
        poster(s, true),
        h(
          'div',
          { class: 'now-text' },
          h('span', { class: 'work', title: titleOf(s) }, titleOf(s)),
          h(
            'span',
            { class: 'result-meta' },
            y ? h('span', null, y) : null,
            s.score ? h('span', { class: 'score' }, star(), Number(s.score).toFixed(1)) : null,
            s.eps ? h('span', null, `${s.eps} 话`) : null,
          ),
        ),
      ),
    ),
    ui.suggestEp && main.length && !(chosen && String(chosen.sort) === String(Number(ui.suggestEp)))
      ? h('p', { class: 'muted' }, `播放页标为第 ${ui.suggestEp} 话，没有对上的正片，请手动选。`)
      : null,
    ui.epLoading
      ? h('div', { class: 'skeleton' })
      : eps.length
        ? [
            extra.length ? h('p', { class: 'ep-group-title' }, `正片 · ${main.length} 话`) : null,
            h('ul', { class: 'ep-grid' }, main.map(episodeButton)),
            extra.length
              ? [
                  h('p', { class: 'ep-group-title' }, '特别篇'),
                  h('ul', { class: 'ep-grid' }, extra.map(episodeButton)),
                ]
              : null,
            h(
              'div',
              { class: 'ep-legend', 'aria-hidden': 'true' },
              h('span', null, h('i', { style: 'background:var(--green-soft)' }), '已看'),
              ui.suggestEp
                ? h(
                    'span',
                    null,
                    h('i', { style: 'border-style:dashed;border-color:rgb(var(--brand))' }),
                    '播放页识别',
                  )
                : null,
              h('span', null, h('i', { style: 'background:var(--yellow)' }), '选中'),
              main.some((e) => e.aired === false)
                ? h('span', null, h('i', { style: 'border-color:rgb(var(--line))' }), '未播出')
                : null,
            ),
          ]
        : h('p', { class: 'empty' }, '这部作品还没有分集资料。'),
    h(
      'button',
      {
        type: 'button',
        class: 'btn btn-yellow btn-block',
        disabled: !chosen || !!ui.busy,
        onclick: () =>
          act('choose', async () => {
            const binding = bindingOf(s, chosen);
            if (ui.pickFor) await S.bindBatch(ui.pickFor, binding);
            else await S.setChosen(binding);
            ui.picking = false;
            ui.pickFor = null;
            toast(`已选好：${binding.label}`);
          }),
      },
      icon('check'),
      chosen
        ? `${ui.pickFor ? '这批记到' : '就记'}${epLabel(chosen)}${chosen.name_cn || chosen.name ? ' · ' + (chosen.name_cn || chosen.name) : ''}`
        : '点选这次在看的那一集',
    ),
  ];
}

// ---------- 启动 ----------
async function refresh() {
  try {
    data = await S.state();
  } catch (e) {
    data = data || { page: {}, batches: [] };
    toast(e.message || '读取插件状态失败', true);
  }
  render();
}

/** 浮窗：宿主用 hash 告诉我们刚记下的是哪一条（#record=<batch>:<row>&t=…）。 */
let limitDialog;
function showBatchLimit(mode) {
  limitDialog?.remove();
  limitDialog = h(
    'dialog',
    { class: 'batch-limit', 'aria-labelledby': 'batch-limit-title' },
    h('h2', { id: 'batch-limit-title' }, mode === 'blocked' ? '截图失败' : '待同步记录已满'),
    h(
      'p',
      null,
      mode === 'blocked'
        ? '请先清理未同步记录，再截图。'
        : '最多只能保存最近五条待同步记录。请保存或删除一条后，再继续记录。',
    ),
    h(
      'button',
      {
        type: 'button',
        class: 'btn btn-yellow',
        autofocus: true,
        onclick: () => {
          const params = new URLSearchParams(location.hash.slice(1));
          params.delete('limit');
          history.replaceState(
            null,
            '',
            location.pathname + location.search + '#' + params.toString(),
          );
          limitDialog.remove();
          limitDialog = null;
        },
      },
      '我知道了',
    ),
  );
  limitDialog.addEventListener('cancel', (event) => event.preventDefault());
  document.body.append(limitDialog);
  limitDialog.showModal();
}

async function readHash() {
  const hash = location.hash;
  const params = dockParams();
  const [batch, row] = (params.get('record') || '').split(':');
  const next = batch && row ? { batch, row } : null;
  if (next?.row !== ui.record?.row || next?.batch !== ui.record?.batch) {
    const d = ui.recordDraft;
    if (d && recordDirty(d)) {
      try {
        await persistRecord(ui.record, d);
      } catch (e) {
        toast((e.message || '未能写入本机') + '，请重试保存', true);
        return;
      }
      if (hash !== location.hash || d !== ui.recordDraft) return;
    }
    ui.recordDraft = null;
  }
  ui.record = next;
  ui.editTime = false;
  // 浮窗顶栏的设置按钮：#view=settings
  const view = params.get('view');
  if (!next && (view === 'close' || view === 'settings' || view === 'batches')) recordDone(params);
  if (view === 'settings' || view === 'batches') {
    ui.view = view;
    ui.picking = false;
  } else if (next) ui.view = 'home';
  if (next) {
    ui.picking = false;
    // 等数据刷新到这一条后再聚焦随想输入框。
    void refresh().then(() => app.querySelector('[data-key="rec-text"]')?.focus());
  } else render();
  const limit = params.get('limit');
  if (limit === 'reached' || limit === 'blocked') showBatchLimit(limit);
}

S.onChange(() => void refresh());
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229) return;
  if (limitDialog?.open) {
    e.preventDefault();
    return;
  }
  if (document.querySelector('dialog[open]')) return;
  if (ui.editTime) return;
  if (ui.view !== 'home') {
    e.preventDefault();
    openView('home');
  } else if (ui.picking) {
    e.preventDefault();
    if (ui.subject) {
      ui.subject = null;
      render();
    } else closePick();
  } else if (ui.record) {
    e.preventDefault();
    saveRecord();
  } else if (EMBED) S.toDock('close', { tick: Number(dockParams().get('t')) });
});

if (EMBED) {
  document.documentElement.classList.add('is-embed');
  window.addEventListener('hashchange', readHash);
  // 内容高度报给宿主，浮窗随内容伸缩；超过可用高度时在浮窗里滚动。
  new ResizeObserver(() => S.toDock('size', { height: app.offsetHeight })).observe(app);
  if (location.hash) readHash();
  // 浮窗常开：重新可见或获得焦点时重读一次状态，快捷键等设置改了也能跟上。
  // The editor already refreshes on hash and storage changes. Replacing its
  // controls on focus can swallow the first pointer-up.
  window.addEventListener('focus', () => {
    if (!ui.record) void refresh();
  });
  document.addEventListener('visibilitychange', () => {
    if (!ui.record && document.visibilityState === 'visible') void refresh();
  });
}
// A record hash starts its own refresh before focusing the caption.
if (!EMBED || !ui.record) void refresh();
