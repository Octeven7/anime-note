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
  capturing: false,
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
  if (/^\d{1,6}$/.test(t)) return Number(t) <= 359999 ? Number(t) : null;
  const m = t.match(/^(?:(\d{1,2})[:：])?(\d{1,3})[:：](\d{1,2})$/);
  if (!m || Number(m[3]) > 59 || (m[1] && Number(m[2]) > 59)) return null;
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

// ---------- 自动更新 ----------
const updating = { state: '', version: '', current: '' };
/** 重启更新前先存好名场面描述；取帧和上传途中不关窗口。 */
async function updateNow() {
  if (ui.capturing || syncing.size || ui.busy) return toast('等这一步做完再更新', true);
  try {
    if (!(await saveDraft({ quiet: true }))) return;
  } catch (e) {
    return toast(e.message, true);
  }
  send({ type: 'updateNow' });
}
function updateText() {
  const v = updating.version;
  return (
    {
      checking: '正在检查…',
      downloading: `正在下载 ${v}…`,
      ready: `${v} 已就绪，关闭时自动安装`,
      latest: '已经是最新版',
      failed: '没连上主站，稍后再试',
      manual: `${v} 没能自动装上，请到主站下载`,
    }[updating.state] || ''
  );
}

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
  if (ui.draft?.row !== row.id) {
    ui.draft = { batch: batch.id, row: row.id, time: clock(row.seconds), text: row.text || '' };
    // Keep the editor on this frame while the next storage notification is in flight.
    ui.sel = row.id;
  }
  return ui.draft;
}
function draftDirty() {
  const d = ui.draft;
  if (!d) return false;
  const batch = data.batches.find((b) => b.id === d.batch);
  // 已进入同步的批次改不了，残留的编辑内容不算未保存，否则会挡住之后的同步和「去保存」。
  if (!batch || batch.sealed) return false;
  const row = batch.rows.find((r) => r.id === d.row);
  return !!row && (d.text.trim() !== (row.text || '') || parseClock(d.time) !== row.seconds);
}
async function saveDraft({ quiet } = {}) {
  const d = ui.draft;
  if (!d) return true;
  // Blur, Enter and a new capture can all be waiting for the same local write.
  if (d.writing) return d.writing;
  if (!draftDirty()) {
    ui.draft = null;
    S.toDock('record-done');
    return true;
  }
  d.writing = (async () => {
    while (ui.draft === d) {
      const time = d.time;
      const sec = parseClock(time);
      if (sec == null) {
        toast('时间写成 12:34 这样', true);
        return false;
      }
      const text = d.text.trim();
      await S.editRow(d.batch, d.row, sec, text);
      // IndexedDB commits before the async state reload. Keep the rendered row current.
      const row = data.batches.find((b) => b.id === d.batch)?.rows.find((r) => r.id === d.row);
      if (row) Object.assign(row, { seconds: sec, text });
      if (ui.draft !== d) return true;
      if (d.text.trim() !== text || d.time !== time) continue;
      ui.draft = null;
      S.toDock('record-done');
      if (!quiet) toast('存好了');
      return true;
    }
    return true;
  })()
    .catch((e) => {
      if (ui.mini && ui.strip?.row === d.row && ui.draft === d) {
        d.error = '未能保存，请按 Enter 重试';
        render();
      }
      throw e;
    })
    .finally(() => {
      delete d.writing;
    });
  return d.writing;
}
function giveBackFocus() {
  if (!ui.returnFocus) return;
  ui.returnFocus = false;
  send({ type: 'yield' });
}

// ---------- 渲染 ----------
// Keep decoded frames across player ticks, focus changes and save notifications.
// Keep only the current view, never retain images after a batch disappears.
const frames = new Map();
function frame(row, large = false) {
  const key = (large ? 'full' : 'thumb') + row.id;
  let img = frames.get(key);
  if (!img) {
    img = h('img', { src: row.image, alt: '' });
    if (large) img.className = 'big';
    frames.set(key, img);
  }
  if (large) img.alt = clock(row.seconds) + ' 的画面';
  return img;
}
function render() {
  if (!data) return;
  // 改键时宿主先不把当前快捷键当作截图。
  if (render.listening !== ui.listening) {
    render.listening = ui.listening;
    send({ type: 'listen', value: ui.listening });
  }
  const active = document.activeElement;
  const key = active?.dataset?.key;
  const range =
    key && 'selectionStart' in active ? [active.selectionStart, active.selectionEnd] : null;
  const scroll = app.querySelector('.shots')?.scrollTop;
  document.documentElement.classList.toggle('mini-mode', ui.mini);
  // Replacing a focused input also fires blur. It is not a request to save.
  render.replacing = true;
  try {
    app.replaceChildren(ui.mini ? miniView() : mainView());
  } finally {
    render.replacing = false;
  }
  for (const [key, img] of frames) if (!img.isConnected) frames.delete(key);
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
      'aria-label': detected
        ? 'PotPlayer 正在播放'
        : S.running
          ? 'PotPlayer 没在放本地视频'
          : 'PotPlayer 未运行',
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
    {
      class: enter('alert', 'alert' + (a.kind === 'update' ? ' good' : '')),
      role: a.kind === 'update' ? 'status' : 'alert',
    },
    mascot(a.mascot || 'soda', 54, 46),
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
  update: (version, notes) => ({
    kind: 'update',
    mascot: 'matcha',
    text: `新版 ${version} 下好了，关掉客户端时会自动装上` + (notes ? '。' + notes : ''),
    action: { label: '现在更新', run: updateNow },
  }),
  otherClient: () => ({
    kind: 'hotkey',
    text: '另一个团子陪看正开着，占用了快捷键。退出它就能用，不用改键',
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
              row.image ? frame(row) : h('span', { class: 'none' }, '没截到图'),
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
    row.image ? frame(row, true) : h('div', { class: 'big none' }, '这一帧没截到图'),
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
      { class: 'scene-text' },
      // 对应主站手记里的「名场面」描述，不是笔记正文。
      h('span', null, '名场面描述', h('small', null, '笔记正文同步后在网页里写')),
      h('textarea', {
        key: 'text',
        maxlength: 1000,
        placeholder: '想记住的那个瞬间……',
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
  // 正在记的这一集由右边的按钮同步，不算进待同步的数字。
  const pending = data.batches.length;
  const waiting = data.batches.filter((b) => b !== cur).length;
  return h(
    'footer',
    { class: 'bottom' },
    h(
      'span',
      {
        class: 'count',
        role: 'img',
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
        disabled: !detected || ui.capturing || !!ui.busy,
        onclick: () => act('mark', () => S.mark()),
      },
      icon('camera', 20),
      ui.capturing ? '正在取帧…' : '记下这一帧',
      data.shortcut ? h('kbd', null, data.shortcut) : null,
    ),
    h('span', { class: 'spacer' }),
    pending
      ? h(
          'button',
          { type: 'button', class: 'btn', onclick: () => openPop('queue') },
          '待同步',
          waiting ? h('span', { class: 'badge' }, waiting) : null,
        )
      : null,
    h(
      'button',
      {
        type: 'button',
        class: 'btn primary',
        disabled: !n || !!ui.busy || ui.capturing || syncing.has(cur?.id),
        onclick: () => finishBatch(cur),
      },
      syncing.has(cur?.id) || ui.busy === 'finish:' + cur?.id ? '正在同步…' : '看完了，同步',
    ),
  );
}

function finishBatch(b) {
  if (!b) return;
  if (ui.capturing) return toast('正在取帧，完成后再同步');
  if (!b.binding?.subjectId || !b.binding?.episodeId) return openMatch(b.id, true);
  act('finish:' + b.id, async () => {
    // 已进入同步的批次不能再改。残留的编辑内容曾让「去保存」只弹出「记录已进入同步」，不打开主站。
    if (ui.draft?.batch === b.id && !b.sealed && !(await saveDraft({ quiet: true }))) return;
    await S.finish(b.id);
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
                    'aria-label': [epLabel(e), e.name_cn || e.name].filter(Boolean).join(' '),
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
            const repair = S.needsTimeRepair(b);
            const meta = [
              `${b.rows.length} 个`,
              syncing.has(b.id)
                ? '正在同步'
                : repair
                  ? '时间超出范围，保留在本机'
                  : b.receipt
                    ? '草稿已收到，等网页保存'
                    : b.sealed
                      ? '未收到回执，保留在本机'
                      : b === cur
                        ? '正在记'
                        : '',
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
              h('div', null, h('strong', null, name || '没认出来的视频'), h('small', null, meta)),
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
                    syncing.has(b.id)
                      ? '正在同步'
                      : repair
                        ? h(
                            'button',
                            {
                              type: 'button',
                              class: 'btn sm yellow',
                              disabled: !!ui.busy,
                              onclick: () => repairTimes(b),
                            },
                            '修正时间',
                          )
                        : b.receipt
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
                                b.sealed ? '重试上传' : '同步',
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
  if (syncing.has(b.id)) return toast('正在同步，请稍后再试');
  act('delete:' + b.id, async () => {
    await S.deleteBatch(b.id);
    if (ui.draft?.batch === b.id) ui.draft = null;
    ui.confirm = '';
    S.toDock('record-done');
  });
}

// 设置
/**
 * 把按键读成快捷键，返回 { mods, code }，或给用户看的 { hint } / { error }。
 * 中文输入法开着时 e.keyCode 一律是 229，要看 e.code；远程控制和按键工具发来的键
 * 又可能没有 e.code，只能看 e.keyCode。两种都要认。
 */
function readShortcut(e) {
  const mods = Number(e.altKey) + 2 * Number(e.ctrlKey) + 4 * Number(e.shiftKey);
  if (/^(Control|Alt|Shift|Meta)/.test(e.code || e.key)) {
    const held = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift'].filter(Boolean);
    return { hint: held.length ? held.join('+') + '+…' : '' };
  }
  const m = (e.code || '').match(/^(?:Key([A-Z])|Digit(\d)|F([1-9]|1[012]))$/);
  let code = m ? (m[3] ? 111 + Number(m[3]) : (m[1] || m[2]).charCodeAt(0)) : 0;
  if (!e.code) {
    const k = e.keyCode;
    if ((k >= 65 && k <= 90) || (k >= 48 && k <= 57) || (k >= 112 && k <= 123)) code = k;
    else if (/^[a-z0-9]$/i.test(e.key || '')) code = e.key.toUpperCase().charCodeAt(0);
  }
  if (!code) return { error: '这个键不能用，换字母、数字或 F1–F12' };
  if (!(mods & 3)) return { error: '要和 Ctrl 或 Alt 一起按' };
  return { mods, code };
}
function startListening() {
  ui.keyHint = '';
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
  const autoUpdate = pref.get('autoUpdate', true);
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
              ui.bindError || ui.keyHint || '按下新的组合键…',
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
        { class: 'set' },
        h(
          'span',
          null,
          '截图画质',
          h('small', { class: 'set-hint' }, '从下一张生效，最高以视频源为准'),
        ),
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
        h(
          'span',
          { role: 'status' },
          '自动更新',
          h(
            'small',
            { class: 'set-hint' },
            ['当前 ' + updating.current, updateText()].filter(Boolean).join(' · '),
          ),
        ),
        updating.state === 'ready'
          ? h('button', { type: 'button', class: 'btn sm primary', onclick: updateNow }, '现在更新')
          : updating.state === 'manual'
            ? h(
                'button',
                {
                  type: 'button',
                  class: 'btn sm',
                  onclick: () => send({ type: 'open', url: SITE + '#/companion?client=desktop' }),
                },
                '去下载',
              )
            : h(
                'button',
                {
                  type: 'button',
                  class: 'btn sm',
                  disabled: ['checking', 'downloading'].includes(updating.state),
                  onclick: () => send({ type: 'updateCheck' }),
                },
                '检查更新',
              ),
        h('button', {
          type: 'button',
          class: 'switch',
          role: 'switch',
          'aria-checked': String(!!autoUpdate),
          'aria-label': '自动更新',
          onclick: () => {
            pref.set('autoUpdate', !autoUpdate);
            send({ type: 'updateAuto', value: !autoUpdate });
            render();
          },
        }),
      ),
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
        h('span', null, connected ? '已连接 · ' + connected.name : '账号'),
        h(
          'button',
          { type: 'button', class: 'btn sm', onclick: toggleDevice },
          connected ? '断开连接' : '连接主站',
        ),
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
        h('span', null, window.lastCapture || '本机记录'),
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
    if (e.repeat) return;
    const key = readShortcut(e);
    ui.bindError = key.error || '';
    ui.keyHint = key.hint || '';
    render();
    if (key.code) send({ type: 'bind', mods: key.mods, code: key.code });
    return;
  }
  if (e.key === 'Escape' && ui.pop) closePop();
});
// 按住了 Ctrl / Alt 却一直没等到后面的键：多半被别的软件（如显卡录屏）先截走了。
window.addEventListener('keyup', (e) => {
  if (!ui.listening || !ui.keyHint || e.ctrlKey || e.altKey || e.shiftKey) return;
  ui.keyHint = '';
  ui.bindError = '没收到按键，可能被别的软件占了，换一组';
  render();
});

// ---------- 迷你条 ----------
function setMini(on) {
  ui.mini = on;
  ui.pop = null;
  ui.strip = null;
  if (on && ui.alert?.kind === 'update') ui.alert = null;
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
        null,
        detected ? info.title : '还没开播',
        ' ',
        detected && info.ep
          ? h('span', { class: 'chip' }, info.ep.replace(/^第 | 话$/g, ''))
          : null,
      ),
      h('span', { class: 'n', role: 'img', 'aria-label': `已记 ${n} 个，最多 25 个` }, n),
      h(
        'button',
        {
          type: 'button',
          class: 'btn yellow',
          style: 'height:38px',
          disabled: !detected || ui.capturing,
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
  const done = async (close) => {
    clearTimeout(miniStrip.t);
    try {
      if (!(await saveDraft({ quiet: true }))) return;
    } catch (e) {
      if (!ui.mini) toast(e.message, true);
      return;
    }
    if (ui.strip?.row !== row.id) return;
    if (close) ui.strip = null;
    render();
    if (close) giveBackFocus();
  };
  return h(
    'section',
    { class: 'strip', 'aria-label': '刚记下 ' + clock(row.seconds) },
    h(
      'span',
      { class: 'thumb' },
      row.image ? frame(row) : h('span', { class: 'none', style: 'font-size:11px' }, '没截到图'),
      h('span', { class: 'time' }, clock(row.seconds)),
    ),
    h(
      'label',
      { style: 'flex:1;min-width:0;display:flex;flex-direction:column' },
      h('span', { class: 'sr' }, '名场面描述'),
      h('input', {
        key: 'strip',
        value: d.text,
        maxlength: 1000,
        placeholder: '名场面描述……',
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
          if (!render.replacing && ui.draft === d && draftDirty()) void done(false);
        },
      }),
      d.error ? h('small', { role: 'alert', style: 'color:var(--danger)' }, d.error) : null,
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
  update({ state, version, notes, current }) {
    if (state !== 'version') Object.assign(updating, { state, version: version || '' });
    updating.current = current;
    // 迷你条只留给刚记下的画面，更新提示等展开后再看。
    if (state === 'ready' && !ui.mini && !ui.alert && updating.told !== version) {
      updating.told = version;
      return setAlert(ALERTS.update(version, notes));
    }
    render();
  },
  notice: toast,
  capturing(value) {
    ui.capturing = value;
    render();
  },
  /** 新截图已加入批次。 */
  async captured(batchId, row, { focus } = {}) {
    if (ui.alert?.kind === 'capture' || ui.alert?.kind === 'limit') ui.alert = null;
    if (!row.image) ui.alert = ALERTS.capture();
    await refresh();
    if ((ui.draft?.writing || draftDirty()) && !(await saveDraft({ quiet: true }))) return;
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
    return ui.draft?.batch === batchId && (!!ui.draft.writing || draftDirty());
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
        ui.bindError = /不支持/.test(message) ? '这组不能用，换一组' : '这组被占了，换一组';
        ui.keyHint = '';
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
let refreshVersion = 0;
async function refresh() {
  const ticket = ++refreshVersion;
  try {
    const next = await S.state();
    if (ticket !== refreshVersion) return;
    data = next;
    restoreChoice();
  } catch (e) {
    data ??= { page: {}, batches: [], shortcut: '' };
    toast(e.message || '读取本机记录失败', true);
  }
  render();
}
S.onChange(() => void refresh());
send({ type: 'quality', value: pref.get('captureQuality', 720) === 1080 ? 1080 : 720 });
// 宿主按界面的实际缩放来定窗口大小；换到缩放不同的显示器时重报。
let pageScale = 0;
function reportScale() {
  if (devicePixelRatio === pageScale) return;
  pageScale = devicePixelRatio;
  send({ type: 'scale', value: pageScale });
  if (ui.mini) {
    syncMiniSize.last = null;
    syncMiniSize();
  }
}
reportScale();
window.addEventListener('resize', reportScale);
refresh();
if (pref.get('pinDefault', true)) send({ type: 'pin', value: true });
send({ type: 'updateAuto', value: pref.get('autoUpdate', true) });
