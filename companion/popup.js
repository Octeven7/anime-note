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
  recordDraft: null, // { time, text, row, saved, known, restored, failed, lost, copied }
  unread: false, // 新一条读过了，但没有读到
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
  // 重画会换掉输入框，打断正在进行的组字。选完词再补画。
  if (ui.recordDraft?.composing) {
    ui.recordDraft.redraw = true;
    return;
  }
  const active = document.activeElement;
  const key = active?.dataset?.key,
    start = active?.selectionStart,
    end = active?.selectionEnd;
  app.replaceChildren(...[view()].flat(Infinity).filter(Boolean));
  stash();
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
  const fresh = recordRow()?.row;
  if (!fresh && !ui.recordDraft) return unreadBlock();
  if (!ui.recordDraft)
    ui.recordDraft = {
      time: clock(fresh.seconds),
      text: fresh.text || '',
      known: [{ seconds: fresh.seconds, text: fresh.text || '' }],
    };
  const d = ui.recordDraft;
  // 草稿还在就一直画出来。这次没读到原记录时，用上次读到的。
  if (fresh) d.row = fresh;
  if (d.lost) return lostBlock(d);
  const { row } = d;
  const batch = { id: ui.record.batch };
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
              stash();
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
          stash();
        },
        oncompositionstart: () => compose(d),
        oncompositionend: (e) => {
          d.text = e.target.value;
          stash();
          d.composed?.();
        },
        onblur: () => d.composed?.(),
        'aria-describedby': d.failed ? 'record-failed' : null,
        onkeydown: (e) => {
          if (!e.isComposing && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) saveRecord();
        },
      }),
    ),
    h(
      'p',
      { class: 'record-tip is-error record-unsafe', role: 'status', hidden: !d.unprotected },
      '这几个字暂时没有临时保护。换集前请先保存，或复制一份。',
    ),
    d.failed
      ? h(
          'p',
          { class: 'record-tip is-error', id: 'record-failed' },
          '还没存上，内容都在，可以再保存一次。',
        )
      : null,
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
/** 新一条还没读到。读过仍没有时给出口，不猜是不是被删了。 */
function unreadBlock() {
  if (!ui.unread)
    return h('section', { class: 'record' }, h('p', { class: 'muted' }, '正在读取刚记下的画面…'));
  return h(
    'section',
    { class: 'record' },
    h('p', { class: 'record-tip' }, '暂时没读到刚记下的画面。'),
    h(
      'div',
      { class: 'row' },
      h('button', { type: 'button', class: 'btn', onclick: closeRecord }, '收起'),
      h('button', { type: 'button', class: 'btn btn-yellow', onclick: openRecord }, '重新读取'),
    ),
  );
}
/** 原记录已删除或已封存，字存不进去了。留住原文，由用户复制或放弃。 */
function lostBlock(d) {
  return h(
    'section',
    { class: 'record', 'aria-label': '没保存的文字' },
    h(
      'div',
      { class: 'record-head' },
      h('h2', null, '这段字没保存'),
      h('span', { class: 'time-chip' }, d.time),
    ),
    h(
      'p',
      { class: 'record-tip', role: 'alert' },
      d.lost === 'deleted'
        ? '这张截图已不在这台电脑上，字存不进去了。'
        : d.lost === 'changed'
          ? '这张的内容和刚才不一样了，没有覆盖它。可以把字复制下来。'
          : d.lost === 'unknown'
            ? '暂时读不到这张的状态，字先留在这里。'
            : // 有上传回执才说明网页里有这份草稿。
              recordRow()?.batch.receipt
              ? '这批记录已进入同步，不能再改。可以复制后到网页里补上。'
              : '这批记录已进入同步，不能再改。可以先把字复制下来。',
    ),
    h(
      'label',
      { class: 'record-note' },
      h('span', { class: 'sr-only' }, '没保存的文字'),
      h('textarea', {
        class: 'grow',
        rows: 2,
        readonly: true,
        dataset: { key: 'rec-text' },
        value: d.text,
        oncopy: (e) => {
          const { selectionStart, selectionEnd, value } = e.target;
          if (selectionStart === 0 && selectionEnd === value.length) d.copied = true;
        },
      }),
    ),
    h(
      'div',
      { class: 'row' },
      h(
        'button',
        {
          type: 'button',
          class: 'btn btn-yellow',
          dataset: { key: 'rec-copy' },
          onclick: () => copyLost(d),
        },
        d.copied ? icon('check', 14) : null,
        d.copied ? '已复制' : '复制文字',
      ),
      h(
        'button',
        {
          type: 'button',
          class: 'btn',
          dataset: { key: 'rec-drop' },
          onclick: () => dropLost(d),
        },
        recordWaiting() ? '放弃，写新截图' : '放弃文字',
      ),
      d.lost === 'unknown'
        ? h('button', { type: 'button', class: 'btn', onclick: () => void refresh() }, '重新读取')
        : null,
    ),
  );
}
/** 浮窗里没有剪贴板权限，用选中加复制命令，只在用户点击时执行。 */
function copyLost(d) {
  const field = app.querySelector('[data-key="rec-text"]');
  field.focus();
  field.select();
  if (!document.execCommand('copy')) return toast('没能复制，请选中文字后按 Ctrl+C', true);
  d.copied = true;
  render();
  app.querySelector('[data-key="rec-copy"]')?.focus();
}
function dropLost(d) {
  const drop = () => {
    if (ui.recordDraft !== d) return;
    // 浮窗地址还停在这一条时直接收起，否则打开地址里最新的那一条。
    if (dockParams().get('record') === recordKey()) return closeRecord();
    ui.record = null;
    dropDraft();
    void readHash();
  };
  if (d.copied) return drop();
  if (document.querySelector('dialog[open]')) return;
  confirmDialog({
    title: '放弃这段字？',
    body: '还没有复制，放弃后找不回来。',
    action: '放弃',
    run: drop,
    cancel: stay,
  });
}
/** 不关了、先不看设置：请宿主换回之前的地址，等着写的新截图还在里面。 */
function stay() {
  const params = dockParams();
  if (params.get('view')) S.toDock('stay', { tick: Number(params.get('t')) });
}
const recordKey = () => ui.record.batch + ':' + ui.record.row;
/** 地址里已经是另一张截图，正等着编辑。 */
function recordWaiting() {
  const target = dockParams().get('record');
  return !!target && target !== recordKey();
}
/** 输入法组字期间不重画也不切换画面，等选完词。 */
function compose(d) {
  if (d.composing) return;
  d.composing = new Promise((resolve) => {
    d.composed = () => {
      delete d.composing;
      delete d.composed;
      resolve();
      if (d.redraw) setTimeout(render);
      delete d.redraw;
    };
  });
}
function recordDirty(d) {
  // 刚写入的内容可能还没读回 data，以写入成功的那次为准。
  const row = d.saved || recordRow()?.row;
  return (
    d.writing || !row || d.text.trim() !== (row.text || '') || parseClock(d.time) !== row.seconds
  );
}
function saveRecord() {
  const record = ui.record;
  const d = ui.recordDraft;
  if (!record || !d || ui.busy) return;
  if (d.lost) return dropLost(d);
  if (parseClock(d.time) == null) return toast('请先修改时间，再保存这张画面', true);
  act('edit', async () => {
    if (!(await settleRecord(record, d))) return;
    // A capture or dock close may be waiting for this write, including after a retry.
    if (dockParams().get('record') !== recordKey()) {
      await readHash();
      return;
    }
    toast('已保存');
    closeRecord();
  });
}
/**
 * 离开这条之前调用：等选完词，把最后的内容写进本机。返回 true 时调用方要立刻换掉输入框，
 * 中间不能再有等待，否则这段时间打的字没有归属。返回 false 表示已经换到别的画面。
 */
async function settleRecord(record, d) {
  for (;;) {
    await d.composing;
    if (ui.recordDraft !== d || d.lost) return false;
    if (recordDirty(d)) {
      try {
        await persistRecord(record, d);
        d.failed = false;
      } catch (e) {
        const lost = await whyLost(record);
        if (ui.recordDraft !== d) return false;
        if (d.composing) continue;
        if (!lost) {
          d.failed = parseClock(d.time) != null;
          throw e;
        }
        const kept = d.saved || d.row;
        if (d.text.trim() && d.text.trim() !== (kept.text || '')) {
          d.lost = lost;
          return false;
        }
        // 没有要留住的字，不拦着用户。已封存的记录还在，要说明改动没进去。
        if (lost === 'sealed') toast('这批记录已进入同步，刚才的改动没有保存', true);
        return true;
      }
    }
    if (ui.recordDraft !== d) return false;
    if (!d.composing) return true;
  }
}
/**
 * 写入被拒后，查原记录还能不能写。封存有明确标记，读到就算。
 * 一次没读到不能说明已删除，要连着两次读取成功都没有。其余都当临时失败，返回空。
 */
async function whyLost(record) {
  for (let turn = 0; turn < 2; turn++) {
    if (turn) await new Promise((done) => setTimeout(done, 150));
    if (!(await load())) return '';
    const batch = data.batches.find((x) => x.id === record.batch);
    if (batch?.sealed) return 'sealed';
    if (batch?.rows.some((r) => r.id === record.row)) return '';
  }
  return 'deleted';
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
        // 先记下发出去的值。浮窗若在回应前被拆掉，晚到的这一笔不算别人改的。
        if (!d.known.some((value) => holds(value, { seconds, text })))
          d.known.push({ seconds, text });
        stash();
        await S.editRow(record.batch, record.row, seconds, text);
        d.saved = { seconds, text };
        d.known = [d.saved];
        stash();
        if (d.composing || (time === d.time && text === d.text.trim())) break;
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
  dropDraft();
  ui.unread = false;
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
function confirmDialog({ title, body, action, run, cancel }) {
  let agreed = false;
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
            agreed = true;
            prompt.close();
            run();
          },
        },
        action,
      ),
    ),
  );
  // 按钮和 Esc 都走这里。
  prompt.addEventListener(
    'close',
    () => {
      prompt.remove();
      if (!agreed) cancel?.();
    },
    { once: true },
  );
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
let asked = 0,
  shown = 0;
/** 读回插件状态，返回是否成功。先发出的请求晚到时，不能盖掉更新的结果。 */
async function load() {
  const turn = ++asked;
  try {
    const next = await S.state();
    if (turn < shown) return true;
    shown = turn;
    data = next;
  } catch (e) {
    data = data || { page: {}, batches: [] };
    toast(e.message || '读取插件状态失败', true);
    return false;
  }
  if (ui.recordDraft?.lost) recheckLost(ui.record, ui.recordDraft);
  return true;
}
/** 停在恢复界面时，状态还会变。按最新读到的更新原因。 */
function recheckLost(record, d) {
  const found = recordRow();
  if (found?.batch.sealed) d.lost = 'sealed';
  // 又能读到、也没封存，说明之前判断错了，回到正常编辑。重建取回的字还要核对内容。
  else if (found?.row) d.lost = d.restored ? against(d, found.row) : '';
  else if (d.lost !== 'deleted' && !d.checking) {
    // 一次没读到不算已删除，再确认一遍。确认不了就保持原样，下次读取再看。
    d.checking = true;
    void whyLost(record)
      .then((lost) => {
        if (lost && d.lost) d.lost = lost;
      })
      .finally(() => {
        delete d.checking;
        if (ui.recordDraft === d) render();
      });
  }
}
async function refresh() {
  await load();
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

/** 读到当前这一条后聚焦随想输入框。没读到就给「重新读取」。 */
async function openRecord() {
  const record = ui.record;
  if (ui.unread) {
    ui.unread = false;
    render();
  }
  await refresh();
  if (ui.record === record) focusRecord();
}
function focusRecord() {
  if (!ui.recordDraft && !recordRow()?.row) {
    ui.unread = true;
    render();
  }
  app.querySelector('[data-key="rec-text"]')?.focus();
}
function readLimit(params) {
  const limit = params.get('limit');
  if (limit === 'reached' || limit === 'blocked') showBatchLimit(limit);
}
async function readHash() {
  const hash = location.hash;
  const params = dockParams();
  const [batch, row] = (params.get('record') || '').split(':');
  const next = batch && row ? { batch, row } : null;
  const record = ui.record;
  const d = ui.recordDraft;
  const leaving = d && (next?.row !== record?.row || next?.batch !== record?.batch);
  if (leaving) {
    // 先读到新一条，再写完上一条。这期间旧输入框照常归上一条，写完就在同一步换成新的。
    if (next) await load();
    try {
      const settled = await settleRecord(record, d);
      if (hash !== location.hash) return;
      if (!settled) {
        if (ui.recordDraft !== d) return;
        // 有字没保存。先停在这一条，等用户复制或放弃。
        render();
        const asked = params.get('view');
        if (asked === 'close') dropLost(d);
        else if (asked) {
          toast('先复制或放弃这段字', true);
          stay();
        }
        readLimit(params);
        return;
      }
    } catch (e) {
      toast((e.message || '未能写入本机') + '，请重试保存', true);
      render();
      return;
    }
    dropDraft();
  }
  ui.record = next;
  ui.unread = false;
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
    if (leaving) {
      render();
      focusRecord();
    } else void openRecord();
  } else render();
  readLimit(params);
}

// ---------- 浮窗被网页拆掉时保住没保存的字 ----------
// 只在播放页浮窗里用扩展自己的 sessionStorage，随输入同步写，不依赖后台和卸载事件。
// 只存当前这一条的字、时间和核对用的值。写进记录仍只走原来的保存。
const KEPT = 'dango-draft:';
const instance = EMBED ? new URLSearchParams(location.search).get('i') : '';
const keptKey = /^[0-9a-f]{32}$/.test(instance || '') ? KEPT + instance : '';
const ownersOf = (b) => [b.owner, b.binding?.account, b.receipt?.account].filter(Boolean);
const holds = (row, value) =>
  row.seconds === value.seconds && (row.text || '') === (value.text || '');

function forget() {
  try {
    if (keptKey) sessionStorage.removeItem(keptKey);
  } catch {}
}
/** 这条编辑结束：保存确认、换到下一张，或用户明确放弃。 */
function dropDraft() {
  forget();
  ui.recordDraft = null;
}
function stash() {
  const d = ui.recordDraft;
  const record = ui.record;
  if (!keptKey || !d || !record) return;
  // 和确认写入过的内容一致、也没有在途写入时，不留副本。
  const clean =
    !d.lost &&
    d.known.length === 1 &&
    holds(d.known[0], { seconds: parseClock(d.time), text: d.text.trim() });
  let unprotected = false;
  if (clean) forget();
  else {
    const batch = data.batches.find((x) => x.id === record.batch);
    if (batch) d.owner = { site: batch.site, owners: ownersOf(batch) };
    try {
      sessionStorage.setItem(
        keptKey,
        JSON.stringify({
          v: 1,
          batch: record.batch,
          row: record.row,
          time: d.time,
          text: d.text,
          known: d.known,
          ...(d.owner || { owners: [] }),
          at: Date.now(),
        }),
      );
    } catch {
      // 更早的那份已经过时，留着会在重建后冒充最新的字。
      forget();
      unprotected = true;
    }
  }
  d.unprotected = unprotected;
  const tip = app.querySelector('.record-unsafe');
  if (tip) tip.hidden = !unprotected;
}
/** 取回本实例的副本。别的实例（换过页、恢复的浏览器会话）留下的，过期后清掉。 */
function readKept() {
  if (!keptKey) return null;
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (!key.startsWith(KEPT) || key === keptKey) continue;
      let at = 0;
      try {
        at = JSON.parse(sessionStorage.getItem(key)).at;
      } catch {}
      if (!(Date.now() - at < 12 * 60 * 60 * 1000)) sessionStorage.removeItem(key);
    }
    const kept = JSON.parse(sessionStorage.getItem(keptKey));
    if (
      kept?.v === 1 &&
      [kept.batch, kept.row, kept.time, kept.text].every((x) => typeof x === 'string') &&
      Array.isArray(kept.known) &&
      Array.isArray(kept.owners)
    )
      return kept;
  } catch {}
  forget();
  return null;
}
/** 重建取回的字能不能接着写：记录须是拆掉前见过或发出过的样子。 */
function against(d, row) {
  const mine = { seconds: parseClock(d.time), text: d.text.trim() };
  return holds(row, mine) || d.known.some((value) => holds(row, value)) ? '' : 'changed';
}
/** 浮窗刚载入时取回没保存的字。返回 true 表示编辑框已经还给它，地址里的指令先不执行。 */
async function restoreDraft() {
  const kept = readKept();
  if (!kept) return false;
  const record = { batch: kept.batch, row: kept.row };
  // 第二次读取排在后台队列之后，拆掉前发出的写入这时已经落盘。
  let read = (await load()) && (await load());
  const find = () => data.batches.find((x) => x.id === record.batch);
  let gone = '';
  if (read && !find()?.rows.some((r) => r.id === record.row)) {
    gone = await whyLost(record);
    if (!gone && !find()?.rows.some((r) => r.id === record.row)) read = false;
  }
  const batch = find();
  // 站点或归属账号对不上的批次，不显示这段字。
  if (
    batch &&
    ((kept.site && batch.site !== kept.site) ||
      (kept.owners.length && ownersOf(batch).some((owner) => !kept.owners.includes(owner))))
  )
    return false;
  const row = batch?.rows.find((r) => r.id === record.row);
  const d = { time: kept.time, text: kept.text, known: kept.known, restored: true, row };
  d.owner = { site: kept.site, owners: kept.owners };
  d.lost = gone || (!read ? 'unknown' : batch.sealed ? 'sealed' : against(d, row));
  // 已经原样写进去了，没有要留的。
  if (
    row &&
    d.lost !== 'unknown' &&
    holds(row, { seconds: parseClock(d.time), text: d.text.trim() })
  ) {
    forget();
    return false;
  }
  ui.record = record;
  ui.recordDraft = d;
  ui.view = 'home';
  ui.picking = false;
  render();
  app.querySelector('[data-key="rec-text"]')?.focus();
  return true;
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
  const restoring = restoreDraft().catch(() => false);
  window.addEventListener('hashchange', () => void restoring.then(readHash));
  // 内容高度报给宿主，浮窗随内容伸缩；超过可用高度时在浮窗里滚动。
  // 多报一个物理像素：缩放后高度带小数，取整少了会多出一条没用的滚动条。
  new ResizeObserver(() =>
    S.toDock('size', { height: app.getBoundingClientRect().height + 1 / devicePixelRatio }),
  ).observe(app);
  if (location.hash)
    void restoring.then((restored) => (restored ? readLimit(dockParams()) : readHash()));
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
