/*
 * 团子陪看桌面客户端界面（第三版设计稿）。
 * 数据都经 window.DangoSource（插件的 popup-data.js + worker.js，由 desktop.js 适配到本机）。
 * 宿主（App.cs）消息由 desktop.js 接收，界面相关的部分转给这里的 DangoUI。
 */
const S = window.DangoSource;
const app = document.getElementById('app');
const SITE = 'https://dangonote.com/';
const MASCOT = (name) => `dango/${name}.svg`;
const TINTS = ['--t-pink', '--t-green', '--t-yellow', '--t-blue', '--t-purple'];

const pref = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem('dango-desktop:' + key);
      return v == null ? fallback : JSON.parse(v);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    localStorage.setItem('dango-desktop:' + key, JSON.stringify(value));
  },
};

let data = null;
const ui = {
  pop: null, // 'match' | 'queue' | 'settings'
  mini: false,
  sel: null, // 选中的名场面 id
  draft: null, // { batch, row, time, text }
  confirm: '', // 二次确认删除的对象 id
  busy: '',
  alert: null, // { kind, text, action?: { label, run } }
  toast: null,
  listening: false,
  bindError: '',
  pinned: false,
  strip: null, // 迷你条上刚记下的一条 { batch, row }
  returnFocus: false,
  pick: null,
  fresh: new Set(), // 本次渲染要播放出现动画的元素
};
/** 首次出现的元素带上 enter 类。 */
function enter(name, cls) {
  return cls + (ui.fresh.has(name) ? ' enter' : '');
}

// ---------- 小工具 ----------
function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k === 'value') el.value = v;
    else if (k === 'key') el.dataset.key = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}
const ICONS = {
  mini: '<rect x="3" y="14" width="13" height="6" rx="2"/><path d="M14 4h6v6M20 4l-7 7"/>',
  pin: '<path d="M12 17v5M9 3h6l-1 6 4 4v2H6v-2l4-4z"/>',
  site: '<path d="M5 4h10l4 4v12H5z"/><path d="M9 12h6M9 16h4"/>',
  gear: '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',
  caret: '<path d="M6 9l6 6 6-6"/>',
  camera: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>',
  expand: '<path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7"/>',
};
function icon(name, size = 18) {
  const wrap = document.createElement('span');
  wrap.style.display = 'contents';
  wrap.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
  return wrap.firstChild;
}
function logo(size = 34) {
  const wrap = document.createElement('span');
  wrap.style.display = 'contents';
  wrap.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 48 48" aria-hidden="true"><path d="M11.3 37C6.4 37 4 33.7 4 28.7C4 18 13.3 11 24 11C34.7 11 44 18 44 28.7C44 33.7 41.6 37 36.7 37Z" fill="#E89AA8" stroke="#A9506A" stroke-width="2.2" stroke-linejoin="round"/><path d="M13.7 19.6L14.3 27.1M18.7 19.6L19.3 27.1" stroke="#3A2A2E" stroke-width="2.1" stroke-linecap="round"/></svg>`;
  return wrap.firstChild;
}
function beads(n) {
  const on = n > 0;
  const c = (fill) => (on ? fill : 'var(--surface)');
  const stroke = on ? 'var(--line)' : 'var(--faint)';
  const wrap = document.createElement('span');
  wrap.style.display = 'contents';
  wrap.innerHTML = `<svg width="74" height="26" viewBox="0 0 74 26" aria-hidden="true"><path d="M2 13H72" stroke="#A9506A" stroke-width="2.5" stroke-linecap="round"/><circle cx="15" cy="13" r="10" fill="${c('#FF9EC2')}" stroke="${stroke}" stroke-width="2"/><circle cx="37" cy="13" r="10" fill="var(--surface)" stroke="${stroke}" stroke-width="2"/><circle cx="59" cy="13" r="10" fill="${c('#9FD3B4')}" stroke="${stroke}" stroke-width="2"/></svg>`;
  return wrap.firstChild;
}
function mascot(name, w, hgt, cls) {
  return h('img', { src: MASCOT(name), alt: '', width: w, height: hgt, class: cls });
}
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
const epLabel = (ep) => (ep.type === 0 ? `第 ${ep.sort} 话` : `特别篇 ${ep.sort}`);
const titleOf = (s) => s.name_cn || s.name || '未命名作品';
const tint = (i) => `var(${TINTS[i % TINTS.length]})`;
function hashTint(text) {
  let n = 0;
  for (const ch of String(text)) n = (n * 31 + ch.codePointAt(0)) >>> 0;
  return tint(n);
}

/** 作品海报；没有海报或加载失败时显示首字色块。 */
function poster(s) {
  const fallback = h(
    'span',
    { class: 'poster-none', style: `background:${hashTint(titleOf(s))}` },
    titleOf(s).slice(0, 1),
  );
  const box = h('span', { class: 'poster' });
  if (s.image_url) {
    const img = h('img', {
      src: s.image_url,
      alt: '',
      loading: 'lazy',
      referrerpolicy: 'no-referrer',
    });
    img.addEventListener('error', () => img.replaceWith(fallback));
    box.append(img);
  } else box.append(fallback);
  return box;
}
function toast(text, err) {
  ui.toast = { text, err: !!err };
  ui.fresh.add('toast');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => {
    ui.toast = null;
    render();
  }, 2600);
  render();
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
const send = (m) => sendNative(m);

// ---------- 派生状态 ----------
function currentBatch() {
  if (!data || !S.playback) return null;
  return data.batches.find((b) => !b.sealed && b.playback === S.playback) || null;
}
function splitBinding(b) {
  const parts = String(b.label || '').split(' · ');
  return {
    title: b.title || parts[0] || '已选作品',
    ep: b.episodeLabel || (parts.length > 1 ? parts.at(-1) : ''),
  };
}
function episodeInfo() {
  const cur = currentBatch();
  const b = data.chosen || cur?.binding;
  if (b) return { ...splitBinding(b), sure: true };
  const p = data.page?.parsed;
  if (p?.title) return { title: p.title, ep: p.episode ? `第 ${p.episode} 话` : '', sure: false };
  return { title: '选一集', ep: '', sure: false };
}
function selectedRow() {
  const cur = currentBatch();
  if (!cur?.rows.length) return null;
  const row = cur.rows.find((r) => r.id === ui.sel) || cur.rows.at(-1);
  return { batch: cur, row };
}
/** 供 smoke.js 使用：刚记下、正在编辑的那一条。 */
function recordRow() {
  if (!ui.sel) return null;
  for (const batch of data?.batches || []) {
    const row = batch.rows.find((r) => r.id === ui.sel);
    if (row) return { batch, row };
  }
  return null;
}
function closeRecord() {
  ui.draft = null;
  S.toDock('record-done');
  render();
}
function draftFor(batch, row) {
  if (ui.draft?.row !== row.id)
    ui.draft = { batch: batch.id, row: row.id, time: clock(row.seconds), text: row.text || '' };
  return ui.draft;
}
function draftDirty() {
  const d = ui.draft;
  if (!d) return false;
  const row = data.batches.find((b) => b.id === d.batch)?.rows.find((r) => r.id === d.row);
  return !!row && (d.text.trim() !== (row.text || '') || parseClock(d.time) !== row.seconds);
}
async function saveDraft({ quiet } = {}) {
  const d = ui.draft;
  if (!d) return true;
  if (!draftDirty()) {
    ui.draft = null;
    S.toDock('record-done');
    return true;
  }
  const sec = parseClock(d.time);
  if (sec == null) {
    toast('时间写成 12:34 这样', true);
    return false;
  }
  await S.editRow(d.batch, d.row, sec, d.text.trim());
  ui.draft = null;
  S.toDock('record-done');
  if (!quiet) toast('存好了');
  return true;
}
function giveBackFocus() {
  if (!ui.returnFocus) return;
  ui.returnFocus = false;
  send({ type: 'yield' });
}

// ---------- 渲染 ----------
function render() {
  if (!data) return;
  const active = document.activeElement;
  const key = active?.dataset?.key;
  const range =
    key && 'selectionStart' in active ? [active.selectionStart, active.selectionEnd] : null;
  const scroll = app.querySelector('.shots')?.scrollTop;
  document.documentElement.classList.toggle('mini-mode', ui.mini);
  app.replaceChildren(ui.mini ? miniView() : mainView());
  ui.fresh.clear();
  if (scroll) {
    const list = app.querySelector('.shots');
    if (list) list.scrollTop = scroll;
  }
  if (key) {
    const el = app.querySelector(`[data-key="${key}"]`);
    if (el) {
      el.focus({ preventScroll: true });
      if (range && 'setSelectionRange' in el)
        try {
          el.setSelectionRange(...range);
        } catch {}
    }
  }
  if (ui.mini) syncMiniSize();
}

function mainView() {
  const detected = !!data.page?.detected;
  return h(
    'div',
    { class: 'win' },
    topBar(detected),
    ui.alert ? h('div', { class: 'alerts' }, alertBar()) : null,
    detected ? workBody() : idleBody(),
    bottomBar(detected),
    ui.pop ? h('div', { class: 'scrim', onclick: closePop }) : null,
    ui.pop === 'match' ? matchPop() : null,
    ui.pop === 'queue' ? queuePop() : null,
    ui.pop === 'settings' ? settingsPop() : null,
    ui.toast
      ? h(
          'div',
          {
            class: enter('toast', 'toast' + (ui.toast.err ? ' err' : '')),
            role: ui.toast.err ? 'alert' : 'status',
          },
          ui.toast.text,
        )
      : null,
  );
}

function topBar(detected) {
  const info = episodeInfo();
  const capsule = detected
    ? h(
        'button',
        {
          type: 'button',
          class: 'capsule' + (info.sure ? '' : ' unsure'),
          title: info.sure ? '换一集' : '确认这是哪一集',
          'aria-label': `当前记到：${info.title} ${info.ep}，点击换一集`,
          onclick: () => openMatch(),
        },
        h(
          'span',
          { class: 'tile', style: `background:${hashTint(info.title)}`, 'aria-hidden': 'true' },
          info.title.slice(0, 1),
        ),
        h('strong', null, info.title),
        info.ep ? h('span', { class: 'chip' }, info.ep) : null,
        icon('caret', 12),
      )
    : h('span', { class: 'capsule off' }, '还没开播');
  return h(
    'header',
    { class: 'top' },
    logo(),
    capsule,
    h('span', {
      class: 'dot' + (detected ? ' on' : ''),
      role: 'status',
      title: detected
        ? 'PotPlayer 正在播放'
        : S.running
          ? 'PotPlayer 没在放本地视频'
          : 'PotPlayer 未运行',
      'aria-label': detected ? 'PotPlayer 正在播放' : 'PotPlayer 未播放',
    }),
    h('span', { class: 'spacer' }),
    iconButton('mini', '收成迷你条', () => setMini(true)),
    iconButton('pin', ui.pinned ? '取消置顶' : '置顶', () => send({ type: 'pin' }), ui.pinned),
    iconButton('site', '打开团子手记', () => send({ type: 'open', url: SITE })),
    iconButton('gear', '设置', () => openPop('settings')),
  );
}
function iconButton(name, label, onclick, pressed) {
  return h(
    'button',
    {
      type: 'button',
      class: 'icon-btn',
      title: label,
      'aria-label': label,
      'aria-pressed': pressed == null ? null : String(!!pressed),
      onclick,
    },
    icon(name),
  );
}

function alertBar() {
  const a = ui.alert;
  return h(
    'div',
    { class: enter('alert', 'alert'), role: 'alert' },
    mascot('soda', 54, 46),
    h('strong', null, a.text),
    a.action
      ? h(
          'button',
          { type: 'button', class: 'btn sm', onclick: () => a.action.run() },
          a.action.label,
        )
      : null,
    h(
      'button',
      {
        type: 'button',
        class: 'icon-btn plain',
        title: '先不管',
        'aria-label': '先不管',
        onclick: () => setAlert(null),
      },
      icon('close', 14),
    ),
  );
}
function setAlert(alert) {
  if (alert && alert.kind !== ui.alert?.kind) ui.fresh.add('alert');
  ui.alert = alert;
  render();
}
const ALERTS = {
  hotkey: () => ({
    kind: 'hotkey',
    text: `快捷键 ${data?.shortcut || 'Alt+Shift+D'} 被别的程序占了`,
    action: { label: '改键', run: () => startListening() },
  }),
  capture: () => ({ kind: 'capture', text: '没截到图，只记了时间点。看看 FFmpeg 装好没有' }),
  offline: (retry) => ({
    kind: 'offline',
    text: '没连上团子手记，记下的先存在本机',
    action: retry ? { label: '重试', run: retry } : null,
  }),
  auth: () => ({
    kind: 'auth',
    text: '登录过期了，记下的先存在本机',
    action: { label: '重新登录', run: () => send({ type: 'open', url: SITE + '#/login' }) },
  }),
  elevated: () => ({ kind: 'elevated', text: '读不到 PotPlayer，它是用管理员身份开的' }),
  limit: () => ({
    kind: 'limit',
    text: '待同步已经 5 批了，这一帧没记上',
    action: { label: '去同步', run: () => openPop('queue') },
  }),
};

function workBody() {
  const cur = currentBatch();
  const rows = cur?.rows || [];
  if (!rows.length)
    return h(
      'div',
      { class: 'body' },
      h(
        'div',
        { class: 'empty' },
        mascot('lemon', 150, 128),
        h('h1', null, '这一集还没记'),
        data.shortcut
          ? h('span', { class: 'muted' }, '按 ', h('kbd', null, data.shortcut), ' 记下这一帧')
          : null,
      ),
    );
  const picked = selectedRow();
  return h(
    'div',
    { class: 'body' },
    h(
      'ol',
      { class: 'shots', 'aria-label': '本集名场面' },
      rows.map((row, i) =>
        h(
          'li',
          null,
          h(
            'button',
            {
              type: 'button',
              class: 'shot',
              style: `background:${tint(i)}`,
              'aria-pressed': String(row.id === picked.row.id),
              onclick: () => selectRow(row.id),
            },
            h(
              'span',
              { class: 'thumb' },
              row.image
                ? h('img', { src: row.image, alt: '' })
                : h('span', { class: 'none' }, '没截到图'),
              h('span', { class: 'time' }, clock(row.seconds)),
            ),
            h('span', { class: 'text' }, row.text || ''),
          ),
        ),
      ),
    ),
    editor(picked.batch, picked.row),
  );
}
async function selectRow(id) {
  if (ui.sel === id) return;
  if (draftDirty()) {
    try {
      if (!(await saveDraft({ quiet: true }))) return;
    } catch (e) {
      return toast(e.message, true);
    }
  }
  ui.draft = null;
  ui.sel = id;
  ui.confirm = '';
  render();
}

function editor(batch, row) {
  const d = draftFor(batch, row);
  const bad = parseClock(d.time) == null;
  const confirming = ui.confirm === row.id;
  return h(
    'aside',
    { class: 'editor', 'aria-label': '编辑名场面' },
    row.image
      ? h('img', { class: 'big', src: row.image, alt: `${clock(row.seconds)} 的画面` })
      : h('div', { class: 'big none' }, '这一帧没截到图'),
    h(
      'div',
      { class: 'row' },
      h(
        'label',
        null,
        h('span', { class: 'sr' }, '时间'),
        h('input', {
          class: 'time-input',
          key: 'time',
          value: d.time,
          inputmode: 'numeric',
          'aria-invalid': bad ? 'true' : null,
          oninput: (e) => {
            d.time = e.target.value;
            e.target.setAttribute('aria-invalid', String(parseClock(d.time) == null));
          },
        }),
      ),
      h('span', { class: 'spacer' }),
      confirming
        ? h(
            'button',
            {
              type: 'button',
              class: 'btn sm',
              style: 'background:var(--t-pink);color:var(--danger)',
              key: 'del',
              onclick: () => removeRow(batch.id, row.id),
            },
            '确定删除',
          )
        : h(
            'button',
            {
              type: 'button',
              class: 'icon-btn danger',
              title: '删除这个名场面',
              'aria-label': '删除这个名场面',
              key: 'del',
              onclick: () => {
                ui.confirm = row.id;
                render();
              },
            },
            icon('trash', 16),
          ),
    ),
    h(
      'label',
      { style: 'flex:1;min-height:0;display:flex' },
      h('span', { class: 'sr' }, '随想'),
      h('textarea', {
        key: 'text',
        maxlength: 1000,
        placeholder: '写点什么…',
        value: d.text,
        oninput: (e) => {
          d.text = e.target.value;
        },
        onkeydown: (e) => {
          if (!e.isComposing && e.key === 'Enter' && e.ctrlKey) {
            e.preventDefault();
            save();
          }
        },
      }),
    ),
    h(
      'button',
      { type: 'button', class: 'btn primary', disabled: !!ui.busy, onclick: save },
      ui.busy === 'save' ? '保存中…' : '保存',
    ),
  );
  function save() {
    act('save', async () => {
      if (!draftDirty()) {
        ui.draft = null;
        S.toDock('record-done');
        giveBackFocus();
        return;
      }
      if (await saveDraft()) giveBackFocus();
    });
  }
}
function removeRow(batchId, rowId) {
  act('remove', async () => {
    await S.removeRow(batchId, rowId);
    if (ui.draft?.row === rowId) ui.draft = null;
    if (ui.sel === rowId) ui.sel = null;
    if (ui.strip?.row === rowId) ui.strip = null;
    ui.confirm = '';
    S.toDock('record-done');
  });
}

function idleBody() {
  const recent = data.recent;
  return h(
    'div',
    { class: 'body' },
    h(
      'div',
      { class: 'empty' },
      mascot('matcha', 200, 170),
      h('h1', null, '在 PotPlayer 里开一集吧'),
      recent
        ? h(
            'div',
            { class: 'recent' },
            h(
              'a',
              {
                href: recent.url,
                onclick: (e) => {
                  e.preventDefault();
                  S.openRecent(recent.url);
                },
              },
              h(
                'span',
                { class: 'tile', style: `background:${hashTint(recent.title)}` },
                String(recent.title).slice(0, 1),
              ),
              recent.title,
              h('span', { class: 'chip', style: 'background:var(--yellow)' }, '没保存'),
            ),
          )
        : null,
    ),
  );
}

function bottomBar(detected) {
  const cur = currentBatch();
  const n = cur?.rows.length || 0;
  const pending = data.batches.length;
  return h(
    'footer',
    { class: 'bottom' },
    h(
      'span',
      {
        class: 'count',
        role: 'img',
        title: `已记 ${n} / 25`,
        'aria-label': `已记 ${n} 个，最多 25 个`,
      },
      beads(n),
      h('span', null, n, h('small', null, ' / 25')),
    ),
    h('span', { class: 'spacer' }),
    h(
      'button',
      {
        type: 'button',
        class: 'btn yellow mark',
        disabled: !detected || ui.busy === 'mark',
        onclick: () => act('mark', () => S.mark()),
      },
      icon('camera', 20),
      '记下这一帧',
      data.shortcut ? h('kbd', null, data.shortcut) : null,
    ),
    h('span', { class: 'spacer' }),
    pending
      ? h(
          'button',
          { type: 'button', class: 'btn', onclick: () => openPop('queue') },
          '待同步',
          h('span', { class: 'badge' }, pending),
        )
      : null,
    h(
      'button',
      {
        type: 'button',
        class: 'btn primary',
        disabled: !n || !!ui.busy,
        onclick: () => finishBatch(cur),
      },
      ui.busy === 'finish:' + cur?.id ? '正在打开…' : '看完了，同步',
    ),
  );
}

function finishBatch(b) {
  if (!b) return;
  if (!b.binding?.subjectId || !b.binding?.episodeId) return openMatch(b.id, true);
  act('finish:' + b.id, async () => {
    if (ui.draft?.batch === b.id && !(await saveDraft({ quiet: true }))) return;
    await S.finish(b.id);
    toast('在团子手记里打开了这一集');
  });
}

// ---------- 浮层 ----------
function openPop(name) {
  if (ui.pop !== name) ui.fresh.add('pop');
  ui.pop = name;
  ui.confirm = '';
  if (name !== 'settings') ui.listening = false;
  render();
  app.querySelector('.pop [data-key], .pop button')?.focus();
}
function closePop() {
  ui.pop = null;
  ui.listening = false;
  ui.bindError = '';
  ui.pick?.controller?.abort();
  ui.pick?.epController?.abort();
  ui.pick = null;
  ui.confirm = '';
  render();
}

// 换一集
function openMatch(forBatch = null, thenFinish = false) {
  const batch = forBatch && data.batches.find((b) => b.id === forBatch);
  const parsed = data.page?.parsed;
  const query = (batch ? batch.meta?.title : parsed?.title) || '';
  ui.pick = {
    for: forBatch,
    thenFinish,
    query,
    suggest: String((batch ? batch.meta?.episode : parsed?.episode) || ''),
    results: null,
    loading: false,
    error: '',
    subject: null,
    episodes: null,
    epLoading: false,
    episodeId: '',
  };
  openPop('match');
  if (query) runSearch();
}
function runSearch() {
  const p = ui.pick;
  clearTimeout(runSearch.t);
  p.controller?.abort();
  const q = p.query.trim();
  if (!q) {
    Object.assign(p, { results: null, loading: false, error: '' });
    return render();
  }
  p.loading = true;
  p.error = '';
  render();
  runSearch.t = setTimeout(async () => {
    const controller = (p.controller = new AbortController());
    try {
      const items = await S.searchSubjects(q, controller.signal);
      if (controller.signal.aborted || ui.pick !== p) return;
      p.results = items;
      p.loading = false;
      if (items.length && !items.some((s) => s.id === p.subject?.id)) chooseSubject(items[0]);
      else render();
    } catch (e) {
      if (e.name === 'AbortError' || ui.pick !== p) return;
      p.loading = false;
      p.error = '没连上团子手记的目录';
      render();
    }
  }, 280);
}
async function chooseSubject(s) {
  const p = ui.pick;
  p.subject = s;
  p.episodes = null;
  p.episodeId = '';
  p.epLoading = true;
  p.epController?.abort();
  const controller = (p.epController = new AbortController());
  render();
  try {
    const list = (await S.episodes(s.id, controller.signal)).filter(
      (e) => e.type === 0 || e.type === 1,
    );
    if (ui.pick !== p || p.subject !== s) return;
    p.episodes = list;
    const want = list.find((e) => e.type === 0 && String(e.sort) === p.suggest);
    p.episodeId = (want || list.find((e) => e.type === 0 && !e.watched) || list[0])?.id || '';
  } catch (e) {
    if (e.name === 'AbortError') return;
    p.episodes = [];
    p.error = '这部的分集没读出来';
  } finally {
    if (ui.pick === p) {
      p.epLoading = false;
      render();
    }
  }
}
function confirmPick() {
  const p = ui.pick;
  const ep = p?.episodes?.find((e) => e.id === p.episodeId);
  if (!p?.subject || !ep) return;
  const title = titleOf(p.subject);
  const binding = {
    subjectId: p.subject.id,
    episodeId: ep.id,
    label: `${title} · ${epLabel(ep)}`,
    title,
    episodeLabel: epLabel(ep),
    year: (p.subject.air_date || '').slice(0, 4),
  };
  act('pick', async () => {
    if (p.for) {
      if (p.thenFinish && ui.draft?.batch === p.for && !(await saveDraft({ quiet: true }))) return;
      await S.bindBatch(p.for, binding);
      closePop();
      if (p.thenFinish) {
        await S.finish(p.for);
        toast('在团子手记里打开了这一集');
      }
      return;
    }
    await S.setChosen(binding);
    const cur = currentBatch();
    if (cur && !cur.binding) await S.bindBatch(cur.id, binding);
    closePop();
  });
}
function matchPop() {
  const p = ui.pick;
  const ep = p.episodes?.find((e) => e.id === p.episodeId);
  const anyWatched = p.episodes?.some((e) => e.watched);
  return h(
    'section',
    {
      class: enter('pop', 'pop match'),
      role: 'dialog',
      'aria-label': '换一集',
      onkeydown: escClose,
    },
    !p.for && data.prepared
      ? h(
          'div',
          { class: 'prepared' },
          h('span', null, '网页里选好的：', data.prepared.label),
          h(
            'button',
            {
              type: 'button',
              class: 'btn sm',
              onclick: () =>
                act('attach', async () => {
                  await S.attachPrepared();
                  closePop();
                }),
            },
            '用这一集',
          ),
        )
      : null,
    h(
      'label',
      { class: 'search' },
      icon('search', 18),
      h('span', { class: 'sr' }, '搜番剧'),
      h('input', {
        key: 'q',
        value: p.query,
        placeholder: '搜番剧',
        oninput: (e) => {
          p.query = e.target.value;
          runSearch();
        },
      }),
    ),
    p.loading && !p.results
      ? h('div', { class: 'state' }, '正在找…')
      : p.error && !p.results?.length
        ? h(
            'div',
            { class: 'state' },
            p.error,
            ' ',
            h('button', { type: 'button', class: 'link', onclick: runSearch }, '再试一次'),
          )
        : p.results && !p.results.length
          ? h('div', { class: 'state' }, '没找到这部')
          : null,
    p.results?.length
      ? h(
          'ul',
          {
            class: 'cands',
            role: 'radiogroup',
            'aria-label': '作品',
            // 鼠标滚轮横向滚动候选
            onwheel: (e) => {
              if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
                e.currentTarget.scrollLeft += e.deltaY;
                e.preventDefault();
              }
            },
          },
          p.results.slice(0, 8).map((s) =>
            h(
              'li',
              null,
              h(
                'button',
                {
                  type: 'button',
                  class: 'cand',
                  role: 'radio',
                  'aria-checked': String(p.subject?.id === s.id),
                  title: [titleOf(s), s.name]
                    .filter((v, i, a) => v && a.indexOf(v) === i)
                    .join(' / '),
                  onclick: () => chooseSubject(s),
                },
                poster(s),
                h('strong', null, titleOf(s)),
                h(
                  'small',
                  null,
                  [(s.air_date || '').slice(0, 4), s.eps ? `${s.eps} 话` : '']
                    .filter(Boolean)
                    .join(' · ') || ' ',
                ),
              ),
            ),
          ),
        )
      : null,
    p.subject
      ? p.epLoading
        ? h('div', { class: 'state' }, '正在读分集…')
        : p.episodes?.length
          ? h(
              'div',
              { class: 'eps', role: 'radiogroup', 'aria-label': '集数' },
              p.episodes.map((e) =>
                h(
                  'button',
                  {
                    type: 'button',
                    role: 'radio',
                    class: 'ep' + (e.watched ? ' seen' : '') + (e.type === 0 ? '' : ' wide'),
                    'aria-checked': String(e.id === p.episodeId),
                    title: e.name_cn || e.name || epLabel(e),
                    onclick: () => {
                      p.episodeId = e.id;
                      render();
                    },
                    ondblclick: confirmPick,
                  },
                  e.type === 0 ? e.sort : `SP${e.sort}`,
                ),
              ),
            )
          : h('div', { class: 'state' }, '这部还没有分集')
      : null,
    h(
      'div',
      { class: 'foot' },
      anyWatched ? h('span', { class: 'legend' }, h('i'), '看过') : null,
      h('button', { type: 'button', class: 'btn', onclick: closePop }, '先不选'),
      h(
        'button',
        { type: 'button', class: 'btn primary', disabled: !ep || !!ui.busy, onclick: confirmPick },
        ep ? `记到${epLabel(ep)}` : '记到这一集',
      ),
    ),
  );
}

// 待同步
function queuePop() {
  const cur = currentBatch();
  return h(
    'section',
    {
      class: enter('pop', 'pop queue'),
      role: 'dialog',
      'aria-label': '待同步',
      onkeydown: escClose,
    },
    h('h2', null, '待同步'),
    data.batches.length
      ? h(
          'ul',
          null,
          data.batches.map((b, i) => {
            const bound = !!(b.binding?.subjectId && b.binding?.episodeId);
            const name = bound ? b.binding.label : b.meta?.title || '';
            const meta = [
              `${b.rows.length} 个`,
              b.receipt ? '等网页保存' : b === cur ? '正在记' : '',
            ]
              .filter(Boolean)
              .join(' · ');
            const confirming = ui.confirm === b.id;
            return h(
              'li',
              { class: 'batch', style: `background:${tint(i + 3)}` },
              name
                ? h('span', { class: 'tile', style: 'background:var(--surface)' }, name.slice(0, 1))
                : mascot('taro', 34, 29, 'mascot'),
              h(
                'div',
                null,
                h('strong', { title: b.meta?.raw || name }, name || '没认出来的视频'),
                h('small', null, meta),
              ),
              confirming
                ? [
                    h(
                      'button',
                      {
                        type: 'button',
                        class: 'btn sm',
                        key: 'del-' + b.id,
                        style: 'color:var(--danger)',
                        onclick: () => deleteBatch(b),
                      },
                      '确定删除',
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        class: 'btn sm ghost',
                        onclick: () => ((ui.confirm = ''), render()),
                      },
                      '不删',
                    ),
                  ]
                : [
                    b.receipt
                      ? h(
                          'button',
                          {
                            type: 'button',
                            class: 'btn sm primary',
                            disabled: !!ui.busy,
                            onclick: () => finishBatch(b),
                          },
                          '去保存 ↗',
                        )
                      : bound
                        ? h(
                            'button',
                            {
                              type: 'button',
                              class: 'btn sm yellow',
                              disabled: !!ui.busy,
                              onclick: () => finishBatch(b),
                            },
                            '同步',
                          )
                        : h(
                            'button',
                            {
                              type: 'button',
                              class: 'btn sm',
                              disabled: !!ui.busy,
                              onclick: () => openMatch(b.id),
                            },
                            '选集',
                          ),
                    h(
                      'button',
                      {
                        type: 'button',
                        class: 'icon-btn plain',
                        title: '删除本机这份',
                        'aria-label': '删除本机这份：' + (name || '没认出来的视频'),
                        key: 'del-' + b.id,
                        onclick: () => {
                          ui.confirm = b.id;
                          render();
                        },
                      },
                      icon('trash', 16),
                    ),
                  ],
            );
          }),
        )
      : h('div', { class: 'state' }, '都同步完了'),
  );
}
function deleteBatch(b) {
  act('delete:' + b.id, async () => {
    await S.deleteBatch(b.id);
    if (ui.draft?.batch === b.id) ui.draft = null;
    ui.confirm = '';
    S.toDock('record-done');
  });
}

// 设置
function startListening() {
  ui.pop = 'settings';
  ui.listening = true;
  ui.bindError = '';
  render();
}
function settingsPop() {
  const theme = pref.get('theme', 'system');
  const quality = pref.get('captureQuality', 720) === 1080 ? 1080 : 720;
  const autoFinish = pref.get('autoFinish', true);
  const pinDefault = pref.get('pinDefault', true);
  const toggle = (label, on, flip) =>
    h(
      'div',
      { class: 'set' },
      h('span', null, label),
      h('button', {
        type: 'button',
        class: 'switch',
        role: 'switch',
        'aria-checked': String(!!on),
        'aria-label': label,
        onclick: flip,
      }),
    );
  return h(
    'section',
    {
      class: enter('pop', 'pop settings'),
      role: 'dialog',
      'aria-label': '设置',
      onkeydown: escClose,
    },
    h(
      'header',
      null,
      mascot('orange', 54, 46),
      h('h2', null, '设置'),
      h(
        'button',
        {
          type: 'button',
          class: 'icon-btn plain',
          title: '关闭',
          'aria-label': '关闭',
          onclick: closePop,
        },
        icon('close', 16),
      ),
    ),
    h(
      'div',
      { class: 'rows' },
      h(
        'div',
        { class: 'set' },
        h('span', null, '记下这一帧'),
        ui.listening
          ? h(
              'span',
              {
                class: ui.bindError ? '' : 'listening',
                style: ui.bindError ? 'color:var(--danger);font-weight:700' : 'font-weight:700',
              },
              ui.bindError || '按下新的组合键…',
            )
          : h('kbd', null, data.shortcut || '没设'),
        ui.listening
          ? h(
              'button',
              {
                type: 'button',
                class: 'btn sm',
                key: 'listen',
                onclick: () => ((ui.listening = false), (ui.bindError = ''), render()),
              },
              '取消',
            )
          : h(
              'button',
              { type: 'button', class: 'btn sm', key: 'listen', onclick: startListening },
              '改键',
            ),
      ),
      h(
        'div',
        { class: 'set', title: '仅影响新截图，最高以视频源为准' },
        h('span', null, '截图画质'),
        h(
          'span',
          { class: 'seg', role: 'group', 'aria-label': '截图画质' },
          [720, 1080].map((value) =>
            h(
              'button',
              {
                type: 'button',
                'aria-pressed': String(quality === value),
                key: 'quality-' + value,
                onclick: () => {
                  pref.set('captureQuality', value);
                  send({ type: 'quality', value });
                  render();
                },
              },
              value === 1080 ? '1080p 限免' : '720p',
            ),
          ),
        ),
      ),
      toggle('记下后直接继续看', data.focus, () => act('focus', () => S.setFocus(!data.focus))),
      toggle('片尾自动同步', autoFinish, () => {
        pref.set('autoFinish', !autoFinish);
        render();
      }),
      toggle('默认置顶', pinDefault, () => {
        pref.set('pinDefault', !pinDefault);
        render();
      }),
      h(
        'div',
        { class: 'set' },
        h('span', null, '外观'),
        h(
          'span',
          { class: 'seg', role: 'radiogroup', 'aria-label': '外观' },
          [
            ['light', '浅色'],
            ['dark', '深色'],
            ['system', '跟随系统'],
          ].map(([v, label]) =>
            h(
              'button',
              {
                type: 'button',
                role: 'radio',
                'aria-checked': String(theme === v),
                onclick: () => {
                  pref.set('theme', v);
                  applyTheme();
                  render();
                },
              },
              label,
            ),
          ),
        ),
      ),
      h(
        'div',
        { class: 'set' },
        h('span', null, '账号'),
        h(
          'button',
          {
            type: 'button',
            class: 'btn sm',
            onclick: () => send({ type: 'open', url: SITE + '#/settings/account' }),
          },
          '在团子手记里查看',
        ),
      ),
      h(
        'div',
        { class: 'set' },
        h('span', null, '本机记录'),
        h(
          'button',
          { type: 'button', class: 'btn sm', onclick: () => send({ type: 'folder' }) },
          '打开文件夹',
        ),
      ),
    ),
    h(
      'footer',
      null,
      h(
        'button',
        { type: 'button', class: 'link', onclick: () => send({ type: 'open', url: SITE }) },
        '反馈问题',
      ),
      h('span', { class: 'muted', style: 'font-size:12px' }, '团子陪看 · PotPlayer'),
    ),
  );
}
function escClose(e) {
  if (e.key !== 'Escape') return;
  e.preventDefault();
  if (ui.listening) {
    ui.listening = false;
    ui.bindError = '';
    render();
  } else closePop();
}
window.addEventListener('keydown', (e) => {
  if (ui.listening) {
    if (e.key === 'Escape') return;
    e.preventDefault();
    const mods = Number(e.altKey) + 2 * Number(e.ctrlKey) + 4 * Number(e.shiftKey);
    if (mods && /^(Key[A-Z]|Digit\d|F([1-9]|1[012]))$/.test(e.code))
      send({ type: 'bind', mods, code: e.keyCode });
    return;
  }
  if (e.key === 'Escape' && ui.pop) closePop();
});

// ---------- 迷你条 ----------
function setMini(on) {
  ui.mini = on;
  ui.pop = null;
  ui.strip = null;
  if (!on) {
    syncMiniSize.last = null;
    send({ type: 'mode', mode: 'full' });
  }
  render();
}
function syncMiniSize() {
  const box = app.querySelector('.mini');
  if (!box) return;
  // 胶囊固定 54 + 上下描边 4；胶囊本身会撑满窗口，不能拿它的实际高度来算
  const strip = box.querySelector('.strip');
  const height = 58 + (strip ? strip.offsetHeight : 0);
  // 只有胶囊时整窗是药丸形，下面多一条时用 18px 圆角
  const radius = box.classList.contains('pill') ? Math.floor(height / 2) : 18;
  if (height !== syncMiniSize.last)
    send({ type: 'mode', mode: 'mini', width: 440, height, radius });
  syncMiniSize.last = height;
}
function miniView() {
  const detected = !!data.page?.detected;
  const info = episodeInfo();
  const n = currentBatch()?.rows.length || 0;
  const strip = ui.alert ? miniAlert() : ui.strip ? miniStrip() : null;
  return h(
    'div',
    { class: strip ? 'mini' : 'mini pill' },
    h(
      'div',
      {
        class: 'bar',
        role: 'toolbar',
        'aria-label': '团子陪看迷你条',
        onmousedown: (e) => {
          if (e.button === 0 && !e.target.closest('button,input')) send({ type: 'drag' });
        },
      },
      h('span', { class: 'logo' }, logo(30)),
      h(
        'strong',
        { title: detected ? [info.title, info.ep].filter(Boolean).join(' ') : null },
        detected ? info.title : '还没开播',
        ' ',
        detected && info.ep
          ? h('span', { class: 'chip' }, info.ep.replace(/^第 | 话$/g, ''))
          : null,
      ),
      h('span', { class: 'n', title: `已记 ${n} / 25` }, n),
      h(
        'button',
        {
          type: 'button',
          class: 'btn yellow',
          style: 'height:38px',
          title: data.shortcut ? '记下这一帧 ' + data.shortcut : '记下这一帧',
          disabled: !detected,
          onclick: () => act('mark', () => S.mark()),
        },
        icon('camera', 16),
        '记下',
      ),
      iconButton('expand', '展开窗口', () => setMini(false)),
    ),
    strip,
  );
}
function miniAlert() {
  const a = ui.alert;
  return h(
    'div',
    { class: 'strip alert-strip', role: 'alert' },
    mascot('soda', 47, 40),
    h('strong', null, a.text),
    a.action
      ? h(
          'button',
          {
            type: 'button',
            class: 'btn sm',
            style: 'border-radius:999px',
            onclick: () => {
              if (['hotkey', 'limit'].includes(a.kind)) setMini(false);
              a.action.run();
            },
          },
          a.action.label,
        )
      : null,
    h(
      'button',
      {
        type: 'button',
        class: 'icon-btn plain',
        style: 'width:32px;height:32px',
        'aria-label': '先不管',
        title: '先不管',
        onclick: () => setAlert(null),
      },
      icon('close', 14),
    ),
  );
}
function miniStrip() {
  const found = data.batches.find((b) => b.id === ui.strip.batch);
  const row = found?.rows.find((r) => r.id === ui.strip.row);
  if (!row) return null;
  const d = draftFor(found, row);
  const done = async (save) => {
    clearTimeout(miniStrip.t);
    try {
      if (save) await saveDraft({ quiet: true });
      else ui.draft = null;
    } catch (e) {
      return toast(e.message, true);
    }
    ui.strip = null;
    render();
    giveBackFocus();
  };
  return h(
    'section',
    { class: 'strip', 'aria-label': '刚记下 ' + clock(row.seconds) },
    h(
      'span',
      { class: 'thumb' },
      row.image
        ? h('img', { src: row.image, alt: '' })
        : h('span', { class: 'none', style: 'font-size:11px' }, '没截到图'),
      h('span', { class: 'time' }, clock(row.seconds)),
    ),
    h(
      'label',
      { style: 'flex:1;min-width:0;display:flex' },
      h('span', { class: 'sr' }, '随想'),
      h('input', {
        key: 'strip',
        value: d.text,
        maxlength: 1000,
        placeholder: '写点什么…',
        oninput: (e) => {
          d.text = e.target.value;
          clearTimeout(miniStrip.t);
        },
        onkeydown: (e) => {
          if (e.isComposing) return;
          if (e.key === 'Enter') done(true);
          if (e.key === 'Escape') done(true);
        },
        onblur: () => {
          if (draftDirty()) void saveDraft({ quiet: true }).catch(() => {});
        },
      }),
    ),
    h(
      'button',
      {
        type: 'button',
        class: 'btn ghost sm',
        onclick: async () => {
          try {
            await S.removeRow(found.id, row.id);
          } catch (e) {
            return toast(e.message, true);
          }
          S.toDock('record-done');
          ui.draft = null;
          ui.strip = null;
          render();
          giveBackFocus();
        },
      },
      '撤销',
    ),
  );
}

// ---------- 宿主事件（desktop.js 调用） ----------
window.DangoUI = {
  /** 新截图已加入批次。 */
  async captured(batchId, row, { focus } = {}) {
    if (ui.alert?.kind === 'capture' || ui.alert?.kind === 'limit') ui.alert = null;
    if (!row.image) ui.alert = ALERTS.capture();
    await refresh();
    if (draftDirty() && !(await saveDraft({ quiet: true }))) return;
    if (focus) {
      if (!ui.mini) {
        ui.sel = row.id;
        ui.draft = null;
      }
      render();
      if (!ui.mini) toast('已记下 ' + clock(row.seconds));
      return;
    }
    ui.draft = null;
    ui.sel = row.id;
    ui.returnFocus = true;
    if (ui.mini) {
      ui.strip = { batch: batchId, row: row.id };
      render();
      app.querySelector('[data-key="strip"]')?.focus();
      clearTimeout(miniStrip.t);
      miniStrip.t = setTimeout(() => {
        if (ui.strip?.row === row.id && !draftDirty()) {
          ui.strip = null;
          render();
          giveBackFocus();
        }
      }, 8000);
    } else {
      ui.pop = null;
      render();
      app.querySelector('[data-key="text"]')?.focus();
    }
  },
  /** 当前正在编辑这批里的文字：片尾时先不自动同步。 */
  editing(batchId) {
    return ui.draft?.batch === batchId && draftDirty();
  },
  limit(mode) {
    if (mode === 'blocked') setAlert(ALERTS.limit());
    else toast('待同步满 5 批了，记得同步', true);
  },
  bound() {
    ui.listening = false;
    ui.bindError = '';
    if (ui.alert?.kind === 'hotkey') ui.alert = null;
    render();
  },
  pin(value) {
    ui.pinned = !!value;
    render();
  },
  error(message, kind) {
    if (kind && ALERTS[kind]) return setAlert(ALERTS[kind]());
    if (/快捷键/.test(message)) {
      if (ui.listening) {
        ui.bindError = '这组被占了，换一组';
        return render();
      }
      return setAlert(ALERTS.hotkey());
    }
    toast(message, true);
  },
};
const showBatchLimit = (mode) => DangoUI.limit(mode);

// ---------- 主题与启动 ----------
const darkQuery = matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  const t = pref.get('theme', 'system');
  document.documentElement.dataset.theme =
    t === 'system' ? (darkQuery.matches ? 'dark' : 'light') : t;
}
darkQuery.addEventListener('change', applyTheme);
applyTheme();

let restoredFor = null;
/** 重开客户端后，同一个视频文件沿用之前确认过的那一集。 */
function restoreChoice() {
  if (!data.page?.detected || data.chosen || !S.playback || restoredFor === S.playback) return;
  restoredFor = S.playback;
  const known = currentBatch();
  if (!known?.binding?.episodeId) return;
  void S.setChosen(known.binding).catch((e) => toast(e.message, true));
}
async function refresh() {
  try {
    data = await S.state();
    restoreChoice();
  } catch (e) {
    data ??= { page: {}, batches: [], shortcut: '' };
    toast(e.message || '读取本机记录失败', true);
  }
  render();
}
S.onChange(() => void refresh());
send({ type: 'quality', value: pref.get('captureQuality', 720) === 1080 ? 1080 : 720 });
refresh();
if (pref.get('pinDefault', true)) send({ type: 'pin', value: true });
