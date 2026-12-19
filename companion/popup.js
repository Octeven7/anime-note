/*
 * 团子陪看界面，工具栏弹窗（popup.html）和播放页浮窗（panel.html）共用。
 *   工作区卡片：这一集记到哪（选番、选集）、刚记下的一条（改时间、写随想）和「记下当前画面」放在一起。
 *   待同步：每批一行，番名和「X 个名场面」，按钮直接结束并同步。
 *   上次笔记：一行链接，网页里还有没保存的草稿时标「未保存笔记」。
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
  busy: '',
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
  back: ['<path d="m12 19-7-7 7-7"/>', '<path d="M19 12H5"/>'],
  trash: ['<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v7m4-7v7"/>'],
  camera: [
    '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3z"/>',
    '<circle cx="12" cy="13" r="3"/>',
  ],
  check: ['<path d="M20 6 9 17l-5-5"/>'],
  upload: [
    '<path d="M12 15V3"/>',
    '<path d="m7 8 5-5 5 5"/>',
    '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>',
  ],
  external: [
    '<path d="M15 3h6v6"/>',
    '<path d="M10 14 21 3"/>',
    '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  ],
  sparkle: [
    '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/>',
  ],
  dock: [
    '<rect x="3" y="4" width="18" height="16" rx="2"/>',
    '<path d="M14 4v16"/>',
    '<path d="M17 9h1M17 12h1"/>',
  ],
};
function icon(name, size = 16) {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.4');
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
    '<path d="M11.3 37C6.4 37 4 33.7 4 28.7C4 18 13.3 11 24 11C34.7 11 44 18 44 28.7C44 33.7 41.6 37 36.7 37Z" fill="#E89AA8" stroke-width="2.2" stroke-linejoin="round" style="stroke:var(--dango-outline)"/>' +
    '<path d="M13.7 19.6L14.3 27.1M18.7 19.6L19.3 27.1" stroke="#3A2A2E" stroke-width="2.1" stroke-linecap="round"/>';
  return svg;
}
const BUBBLES = ['#FFE1EC', '#E0F4E8', '#FFF2C4', '#E3E9FF', '#F1E6FF'];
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
  if (/^\d{1,6}$/.test(t)) return Number(t);
  const m = t.match(/^(?:(\d{1,2})[:：])?(\d{1,3})[:：](\d{1,2})$/);
  if (!m || Number(m[3]) > 59) return null;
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
  app.replaceChildren(...homeView().flat(Infinity).filter(Boolean));
  if (key) {
    const again = app.querySelector(`[data-key="${key}"]`);
    if (again) {
      again.focus();
      if (start != null && again.setSelectionRange) again.setSelectionRange(start, end);
    }
  }
  for (const el of app.querySelectorAll('textarea.grow'))
    if (el === document.activeElement || !el.classList.contains('title-input')) grow(el);
}

function focusSwitch() {
  return h(
    'label',
    { class: 'switch', title: '开启后按快捷键只记录，不弹出记录窗' },
    h('input', {
      type: 'checkbox',
      role: 'switch',
      checked: data.focus,
      onchange: (e) => void S.setFocus(e.target.checked),
    }),
    '专注',
  );
}

function topBar() {
  return h(
    'header',
    { class: 'top' },
    dango(30),
    h('h1', null, '团子陪看'),
    S.mode === 'mock'
      ? h(
          'span',
          { class: 'chip is-tilt', title: '在浏览器里预览，所有数据都是模拟的' },
          '模拟数据',
        )
      : null,
    h('span', { class: 'spacer' }),
    focusSwitch(),
  );
}

function pageStrip() {
  const p = data.page || {};
  const on = !!p.enabled;
  const text = !p.host
    ? '当前页不是视频网页'
    : on
      ? p.detected === false
        ? `已在 ${p.host} 待命 · 还没检测到视频`
        : `已在 ${p.host} 待命`
      : `${p.host} 还没启用`;
  return h(
    'div',
    { class: 'page-strip' },
    h('span', { class: 'dot' + (on ? ' is-on' : ''), 'aria-hidden': 'true' }),
    h('span', { class: 'text', title: text }, text),
    p.host && !on
      ? h(
          'button',
          {
            type: 'button',
            class: 'btn btn-small',
            disabled: !!ui.busy,
            onclick: () =>
              act('enable', async () => {
                await S.enable(p.pattern);
                toast('已启用，以后在这个网站播放时自动待命');
              }),
          },
          '在此站自动待命',
        )
      : on && p.detected !== false
        ? h(
            'button',
            {
              type: 'button',
              class: 'btn btn-small',
              title: '在播放器旁打开团子陪看，边看边选集、记录',
              onclick: () => act('dock', () => S.openDock()),
            },
            icon('dock', 14),
            '播放页浮窗',
          )
        : null,
  );
}

// ---------- 工作区：这一集 + 刚记下 + 记下当前画面 ----------
function workspaceCard() {
  return h(
    'section',
    { class: 'card workspace', 'aria-labelledby': 'ws-title' },
    h(
      'div',
      { class: 'card-head' },
      h('h2', { id: 'ws-title' }, '这一集记到'),
      h('span', { class: 'spacer' }),
      h(
        'button',
        {
          type: 'button',
          class: 'btn btn-small',
          disabled: !!ui.busy,
          onclick: () => act('reset-selection', returnHome),
        },
        '返回首页',
      ),
    ),
    ui.picking ? pickBlock() : [recordBlock(), bindingBlock()],
    ui.picking ? null : qualityPicker(),
    markButton(),
  );
}

function qualityPicker() {
  return h(
    'div',
    {
      class: 'quality',
      role: 'group',
      'aria-label': '截图画质',
      title: '仅影响新截图，最高以视频源为准',
    },
    h('span', null, '截图画质'),
    [720, 1080].map((quality) =>
      h(
        'button',
        {
          type: 'button',
          'aria-pressed': String(data.captureQuality === quality),
          disabled: !!ui.busy,
          onclick: () =>
            act('quality', async () => {
              await S.setCaptureQuality(quality);
              toast('新截图最高 ' + quality + 'p，以视频源为准');
            }),
        },
        quality + 'p',
        quality === 1080 ? h('small', null, '限免') : null,
      ),
    ),
  );
}

async function returnHome() {
  const found = recordRow();
  const draft = ui.recordDraft;
  if (
    found?.row &&
    draft &&
    (draft.time !== clock(found.row.seconds) || draft.text !== (found.row.text || ''))
  ) {
    const seconds = parseClock(draft.time);
    if (seconds == null) throw Error('请先修正记录里的时间');
    await S.editRow(found.batch.id, found.row.id, seconds, draft.text);
  }
  await S.setChosen(null);
  closeRecord();
  closePick();
}

function bindingBlock() {
  const chosen = data.chosen;
  const parsed = data.page?.parsed;
  if (chosen)
    return [
      h(
        'div',
        { class: 'binding drop-in' },
        poster(chosen),
        h(
          'div',
          { class: 'binding-text' },
          h(
            'strong',
            null,
            `${chosen.title || chosen.label?.split(' · ')[0] || '已选作品'}${chosen.year ? `（${chosen.year}）` : ''}`,
          ),
          h(
            'span',
            { class: 'binding-episode' },
            chosen.episodeLabel || chosen.label?.split(' · ').at(-1) || '已选单集',
          ),
        ),
        h(
          'div',
          { class: 'binding-actions' },
          h(
            'button',
            {
              type: 'button',
              class: 'btn btn-small',
              onclick: () => openPick(null, parsed?.title, parsed?.episode),
            },
            '更换',
          ),
        ),
      ),
    ];
  return [
    data.prepared
      ? h(
          'button',
          {
            type: 'button',
            class: 'suggest',
            onclick: () =>
              act('attach', async () => {
                await S.attachPrepared();
                toast('下一次记录将归到这一集');
              }),
          },
          icon('sparkle'),
          h('span', null, `网页里选好的：${data.prepared.label}`),
          '用这一集',
        )
      : null,
    parsed?.title
      ? h(
          'button',
          {
            type: 'button',
            class: 'suggest',
            title: parsed.raw || parsed.title,
            onclick: () => openPick(null, parsed.title, parsed.episode),
          },
          icon('sparkle'),
          h(
            'span',
            null,
            `页面识别：${parsed.title}${parsed.episode ? ` · 第 ${parsed.episode} 话` : ''}`,
          ),
          '确认',
        )
      : null,
    h(
      'button',
      { type: 'button', class: 'btn btn-block', onclick: () => openPick(null) },
      icon('search'),
      '搜索番剧选集',
    ),
  ];
}

function recordRow() {
  if (!ui.record) return null;
  const b = data.batches.find((x) => x.id === ui.record.batch);
  return b && { batch: b, row: b.rows.find((r) => r.id === ui.record.row) };
}

function recordBlock() {
  if (!ui.record) return null;
  const found = recordRow();
  if (!found?.row)
    return h('div', { class: 'record' }, h('p', { class: 'muted' }, '正在读取刚记下的画面…'));
  const { batch, row } = found;
  if (!ui.recordDraft) ui.recordDraft = { time: clock(row.seconds), text: row.text || '' };
  const d = ui.recordDraft;
  const seconds = parseClock(d.time);
  const done = () => closeRecord();
  return h(
    'div',
    { class: 'record drop-in', role: 'group', 'aria-label': '刚记下的画面' },
    h(
      'div',
      { class: 'card-head' },
      h('h2', null, '刚记下'),
      h('span', { class: 'chip is-pink is-tilt' }, clock(row.seconds)),
      h('span', { class: 'spacer' }),
      h(
        'span',
        { class: 'muted record-to', title: batch.binding?.label || batch.meta.title },
        batch.binding?.label || batch.meta.title || '',
      ),
    ),
    row.image
      ? h('img', { class: 'record-shot', src: row.image, alt: `${clock(row.seconds)} 的画面` })
      : h('p', { class: 'record-noshot' }, '此画面无法截图，只记下了时间点'),
    h(
      'div',
      { class: 'record-fields' },
      h(
        'label',
        { class: 'record-time' },
        h('span', null, '时间'),
        h('input', {
          value: d.time,
          inputmode: 'numeric',
          dataset: { key: 'rec-time' },
          'aria-invalid': seconds == null ? 'true' : null,
          oninput: (e) => {
            d.time = e.target.value;
          },
          onblur: () => render(),
        }),
      ),
      h(
        'label',
        { class: 'record-note' },
        h('span', { class: 'sr-only' }, '此刻的想法'),
        h('textarea', {
          class: 'grow',
          rows: 2,
          maxlength: 1000,
          placeholder: '记下此刻的想法（可不填）',
          dataset: { key: 'rec-text' },
          value: d.text,
          oninput: (e) => {
            d.text = e.target.value;
            grow(e.target);
          },
          onkeydown: (e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) save();
          },
        }),
      ),
    ),
    h(
      'div',
      { class: 'row' },
      h(
        'button',
        {
          type: 'button',
          class: 'btn btn-primary btn-small',
          disabled: !!ui.busy || seconds == null,
          onclick: () => save(),
        },
        icon('check', 14),
        ui.busy === 'edit' ? '保存中…' : '保存',
      ),
      h('button', { type: 'button', class: 'btn btn-ghost btn-small', onclick: done }, '不改了'),
    ),
  );
  function save() {
    const sec = parseClock(d.time);
    if (sec == null) return toast('时间格式写成 12:34', true);
    act('edit', async () => {
      await S.editRow(batch.id, row.id, sec, d.text.trim());
      toast('已保存');
      closeRecord();
    });
  }
}

function closeRecord() {
  if (!ui.record) return;
  ui.record = null;
  ui.recordDraft = null;
  S.toDock('record-done');
  render();
}

function markButton() {
  const p = data.page || {};
  const disabled = S.mode === 'live' && !p.host;
  return h(
    'button',
    {
      type: 'button',
      class: 'btn btn-yellow btn-block mark',
      disabled: disabled || !!ui.busy,
      onclick: () =>
        act('mark', async () => {
          await S.mark();
          if (S.mode === 'live' && !EMBED) window.close();
          else if (data.focus || !EMBED) toast('已记下当前画面');
        }),
    },
    icon('camera', 20),
    h('span', { class: 'label' }, ui.busy === 'mark' ? '正在记录…' : '记下当前画面'),
    data.shortcut ? h('kbd', null, data.shortcut) : null,
  );
}

// ---------- 待同步 ----------
function batchItem(b) {
  const label =
    b.binding?.label || [b.binding?.title, b.binding?.episodeLabel].filter(Boolean).join(' · ');
  const finishing = ui.busy === 'finish:' + b.id;
  const name = label || b.meta?.title || '未识别的视频';
  return h(
    'li',
    { class: 'batch' },
    h(
      'button',
      {
        type: 'button',
        class: 'btn btn-ghost batch-delete',
        disabled: !!ui.busy,
        title: '删除待同步记录',
        'aria-label': '删除待同步记录：' + name,
        onclick: () => confirmBatchDelete(b),
      },
      icon('trash', 15),
    ),
    h(
      'div',
      { class: 'batch-main' },
      h('span', { class: 'batch-name', title: name }, name),
      h('span', { class: 'batch-count' }, `${b.rows.length} 个名场面`),
    ),
    b.binding?.subjectId && b.binding?.episodeId
      ? h(
          'button',
          {
            type: 'button',
            class: 'btn btn-primary btn-small',
            disabled: !!ui.busy,
            onclick: () => finish(b),
          },
          icon('upload', 14),
          finishing ? '同步中…' : b.receipt ? '继续保存手记' : '结束并同步',
        )
      : h(
          'button',
          {
            type: 'button',
            class: 'btn btn-small',
            disabled: !!ui.busy,
            title: '先选好这批记录是哪一集',
            onclick: () => openPick(b.id, b.meta?.title, b.meta?.episode),
          },
          '选集',
        ),
  );
}

function finish(b) {
  act('finish:' + b.id, async () => {
    await S.finish(b.id);
    if (S.mode === 'mock') toast('已同步');
  });
}

function confirmBatchDelete(batch) {
  const prompt = h(
    'dialog',
    { class: 'batch-limit', 'aria-labelledby': 'batch-delete-title' },
    h('h2', { id: 'batch-delete-title' }, '删除这条待同步记录？'),
    h('p', null, '这条记录的本机时间点、截图和随想会一起删除。'),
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
          class: 'btn btn-primary',
          onclick: () => {
            prompt.close();
            void act('delete:' + batch.id, async () => {
              await S.deleteBatch(batch.id);
              if (ui.record?.batch === batch.id) closeRecord();
              if (ui.pickFor === batch.id) closePick();
            });
          },
        },
        '删除',
      ),
    ),
  );
  prompt.addEventListener('close', () => prompt.remove(), { once: true });
  document.body.append(prompt);
  prompt.showModal();
}

function batchesCard() {
  const list = data.batches || [];
  if (!list.length) return null;
  return h(
    'section',
    { class: 'card', 'aria-labelledby': 'batch-title' },
    h(
      'div',
      { class: 'card-head' },
      h('h2', { id: 'batch-title' }, '待同步'),
      h('span', { class: 'count' }, list.length),
    ),
    h('ul', { class: 'batches' }, list.map(batchItem)),
  );
}

function recentLink() {
  const r = data.recent;
  if (!r) return null;
  return h(
    'a',
    {
      class: 'recent',
      href: r.url,
      target: '_blank',
      title: r.title,
      onclick: (e) => {
        e.preventDefault();
        void S.openRecent(r.url);
      },
    },
    h('span', { class: 'recent-label' }, '未保存笔记'),
    icon('external', 13),
  );
}

function footer() {
  return h(
    'footer',
    { class: 'foot' },
    EMBED ? focusSwitch() : null,
    h(
      'button',
      { type: 'button', class: 'link', onclick: () => void S.openShortcutSettings() },
      '快捷键',
    ),
  );
}

function homeView() {
  return [
    EMBED ? null : topBar(),
    EMBED ? null : pageStrip(),
    workspaceCard(),
    batchesCard(),
    recentLink(),
    footer(),
  ];
}

// ---------- 选番、选集（在工作区卡片里展开） ----------
function openPick(batchId, query = '', episode = '') {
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
      'div',
      { class: 'binding' },
      poster(s, true),
      h(
        'div',
        { class: 'binding-text' },
        h('strong', null, `${titleOf(s)}${y ? `（${y}）` : ''}`),
        h(
          'span',
          { class: 'result-meta' },
          s.score ? h('span', { class: 'score' }, star(), Number(s.score).toFixed(1)) : null,
          s.eps ? h('span', null, `${s.eps} 话`) : null,
        ),
      ),
      h(
        'button',
        { type: 'button', class: 'btn btn-small', onclick: () => ((ui.subject = null), render()) },
        '换一部',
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
        class: 'btn btn-primary btn-block',
        disabled: !chosen || !!ui.busy,
        onclick: () =>
          act('choose', async () => {
            const binding = {
              subjectId: s.id,
              episodeId: chosen.id,
              title: titleOf(s),
              year: y,
              image_url: s.image_url || null,
              episodeLabel: epLabel(chosen),
              label: `${titleOf(s)} · ${epLabel(chosen)}`,
            };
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

function pickBlock() {
  const batch = ui.pickFor && data.batches.find((b) => b.id === ui.pickFor);
  return [
    h(
      'div',
      { class: 'view-head' },
      h(
        'button',
        {
          type: 'button',
          class: 'btn btn-ghost btn-icon',
          onclick: () => (ui.subject ? ((ui.subject = null), render()) : closePick()),
          'aria-label': ui.subject ? '返回搜索' : '收起选集',
          title: ui.subject ? '返回搜索' : '收起',
        },
        icon('back'),
      ),
      h(
        'h2',
        null,
        batch ? `为「${batch.meta.title || '这批记录'}」选集` : ui.subject ? '选集' : '选番',
      ),
      S.mode === 'mock' ? h('span', { class: 'chip is-tilt' }, '模拟') : null,
    ),
    ui.subject ? episodeStep() : subjectStep(),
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
        class: 'btn btn-primary',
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

function readHash() {
  const params = new URLSearchParams(location.hash.slice(1));
  const [batch, row] = (params.get('record') || '').split(':');
  const next = batch && row ? { batch, row } : null;
  if (next?.row !== ui.record?.row) ui.recordDraft = null;
  ui.record = next;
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
  if (e.key !== 'Escape') return;
  if (limitDialog?.open) {
    e.preventDefault();
    return;
  }
  if (document.querySelector('dialog[open]')) return;
  if (ui.picking) {
    e.preventDefault();
    if (ui.subject) {
      ui.subject = null;
      render();
    } else closePick();
  } else if (ui.record) {
    e.preventDefault();
    closeRecord();
  } else if (EMBED) S.toDock('close');
});

if (EMBED) {
  document.documentElement.classList.add('is-embed');
  window.addEventListener('hashchange', readHash);
  // 内容高度报给宿主，浮窗随内容伸缩；超过可用高度时在浮窗里滚动。
  new ResizeObserver(() => S.toDock('size', { height: app.offsetHeight })).observe(app);
  if (location.hash) readHash();
}
void refresh();
