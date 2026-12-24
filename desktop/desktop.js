// Adapter for the extension worker. Only the local WebView gets this interface.
const native = window.chrome.webview;
const sendNative = (message) => native.postMessage(message);
const playerTab = { id: 1, url: 'https://potplayer.invalid/' };
let detection = { detected: false },
  shortcut = '',
  listener,
  activeBatch;
const observers = new Set();
const changed = () => observers.forEach((fn) => fn());
const db = new Promise((resolve, reject) => {
  const req = indexedDB.open('dango', 1);
  req.onupgradeneeded = () => req.result.createObjectStore('local');
  req.onerror = () => reject(req.error);
  req.onsuccess = () => resolve(req.result);
});
async function transaction(mode, work) {
  const connection = await db;
  return new Promise((resolve, reject) => {
    const tx = connection.transaction('local', mode);
    const result = work(tx.objectStore('local'));
    tx.oncomplete = () => resolve(result());
    tx.onabort = () => reject(tx.error);
  });
}
// Single WebView writer. Keep committed batches in memory so a UI refresh
// doesn't deserialize up to 125 JPEGs from IndexedDB after every capture/save.
// Copy mutable metadata on read; JPEG strings can safely share their storage.
let snapshot;
function copyRecord(value) {
  if (!Array.isArray(value?.rows)) return structuredClone(value);
  const { rows, ...meta } = value;
  return { ...structuredClone(meta), rows: rows.map((r) => ({ ...r })) };
}
const local = {
  async setAccessLevel() {},
  async get(key) {
    if (snapshot) {
      if (key != null) return { [key]: copyRecord(snapshot[key]) };
      return Object.fromEntries(
        Object.entries(snapshot)
          .sort(([, a], [, b]) => (a?.created || 0) - (b?.created || 0))
          .map(([k, v]) => [k, copyRecord(v)]),
      );
    }
    const result = await transaction('readonly', (store) => {
      if (key != null) {
        const r = store.get(key);
        return () => ({ [key]: r.result });
      }
      const keys = store.getAllKeys(),
        values = store.getAll();
      return () =>
        Object.fromEntries(
          keys.result
            .map((k, i) => [k, values.result[i]])
            .sort((a, b) => (a[1]?.created || 0) - (b[1]?.created || 0)),
        );
    });
    if (key == null)
      snapshot = Object.fromEntries(Object.entries(result).map(([k, v]) => [k, copyRecord(v)]));
    return result;
  },
  getKeys() {
    if (snapshot) return Promise.resolve(Object.keys(snapshot));
    return transaction('readonly', (store) => {
      const r = store.getAllKeys();
      return () => r.result;
    });
  },
  async set(items) {
    await transaction('readwrite', (store) => {
      for (const [key, value] of Object.entries(items)) {
        if (key.startsWith('batch:')) {
          value.created ??= Date.now();
          if (snapshot && !snapshot[key] && connected) value.owner = connected.account;
        }
        store.put(value, key);
      }
      return () => {};
    });
    if (snapshot) for (const [k, v] of Object.entries(items)) snapshot[k] = copyRecord(v);
    changed();
  },
  async remove(keys) {
    await transaction('readwrite', (store) => {
      for (const key of [keys].flat()) store.delete(key);
      return () => {};
    });
    if (snapshot) for (const k of [keys].flat()) delete snapshot[k];
    changed();
  },
};
const sessionData = {};
const session = {
  async get(key) {
    return structuredClone({ [key]: sessionData[key] });
  },
  async set(values) {
    const next = structuredClone(values);
    const attach = next['attach:' + playerTab.id];
    if (attach?.playback && !activeBatch) {
      const b = currentBatch();
      if (
        b?.selectionId &&
        b.playback === attach.playback &&
        b.binding &&
        b.binding.account === attach.binding.account &&
        b.binding.site === attach.binding.site &&
        b.binding.subjectId === attach.binding.subjectId &&
        b.binding.episodeId === attach.binding.episodeId
      )
        attach.id = b.selectionId;
    }
    Object.assign(sessionData, next);
  },
  async remove(key) {
    delete sessionData[key];
  },
};
// Desktop-only writes (including single-frame removal) share ordering with worker messages.
let writes = Promise.resolve();
function ordered(fn) {
  const result = writes.then(fn);
  writes = result.catch(() => {});
  return result;
}
function dispatch(message, sender = { url: 'popup.html', tab: playerTab }) {
  const run = () => new Promise((resolve) => listener(message, sender, resolve));
  return ['catalog', 'cancelCatalog'].includes(message.type) ? run() : ordered(run);
}
const pending = new Map();
const openings = new Map();
function catalogFetch(url, { signal }) {
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    signal.throwIfAborted();
    signal.addEventListener(
      'abort',
      () => {
        pending.delete(id);
        reject(signal.reason);
      },
      { once: true },
    );
    pending.set(id, resolve);
    sendNative({ type: 'catalog', id, url });
  });
}
const unused = { addListener() {} };
const desktopChrome = {
  runtime: {
    id: 'desktop',
    getURL: (p) => p,
    onInstalled: unused,
    onMessage: {
      addListener(fn) {
        listener = fn;
      },
    },
    async sendMessage(m) {
      if (m.type === 'mark') {
        sendNative({ type: 'capture' });
        return {};
      }
      return dispatch(m);
    },
  },
  storage: {
    local,
    session,
    onChanged: {
      addListener(fn) {
        observers.add(fn);
      },
    },
  },
  commands: {
    onCommand: unused,
    async getAll() {
      return [{ name: 'mark', shortcut }];
    },
  },
  permissions: {
    async contains() {
      return true;
    },
  },
  action: { async setBadgeText() {} },
  tabs: {
    onUpdated: unused,
    async query() {
      return [playerTab];
    },
    async create({ url }) {
      if (url === 'chrome://extensions/shortcuts') return;
      const id = crypto.randomUUID();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          openings.delete(id);
          reject(Error('主站窗口未响应，记录仍在待同步中，请重新打开'));
        }, 12000);
        openings.set(id, (error) => {
          clearTimeout(timer);
          openings.delete(id);
          if (error) reject(Error(error));
          else resolve();
        });
        sendNative({ type: 'open', url, id });
      });
    },
    async sendMessage(_, msg) {
      if (msg.type === 'inspect') return detection;
      if (['deleted', 'sealed'].includes(msg.type) && activeBatch?.id === msg.id)
        activeBatch = null;
    },
  },
};
let deferredEnd;
const finishPlayback = (id) => syncBatch(id, true);
async function capture(event) {
  const received = performance.now();
  const { name, seconds, image, playback } = event;
  const row = { id: crypto.randomUUID(), seconds, image, text: '' };
  if (playback !== detection.playback) throw Error('视频已切换，请重新截图');
  // Decode while IndexedDB commits. Never wait for decoding to persist a capture.
  if (image && !ui.mini)
    void frame(row, true)
      .decode()
      .catch(() => {});
  if (activeBatch?.playback !== playback) activeBatch = null;
  // A restart loses the in-memory pointer, but not the unfinished batch. Resume
  // only this exact video; the worker still enforces binding and selection IDs.
  if (!activeBatch) {
    const current = currentBatch();
    if (current && current.playback === playback && current.rows.length < 25)
      activeBatch = { id: current.id, playback };
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    activeBatch ??= { id: crypto.randomUUID(), playback };
    const { id } = activeBatch;
    const result = await dispatch(
      { type: 'add', id, row, playback, meta: parseFilename(name, playback) },
      { tab: playerTab },
    );
    if (result.error) throw Error(result.error);
    if (result.sealed) {
      activeBatch = null;
      continue;
    }
    if (result.limit) DangoUI.limit(result.limit);
    if (result.limit === 'blocked') {
      activeBatch = null;
      return;
    }
    if (result.imageDropped) row.image = '';
    if (!result.focus) sendNative({ type: 'show' });
    await DangoUI.captured(id, row, { focus: !!result.focus });
    if (row.image) {
      const shown = app.querySelector('img.big');
      if (shown)
        shown
          .decode()
          .then(() => {
            if (shown.isConnected || ui.sel === row.id)
              window.lastCapture =
                '取帧 ' +
                event.frameMs +
                ' ms · 本机写入和解码 ' +
                Math.round(performance.now() - received) +
                ' ms';
          })
          .catch(() => {});
    }
    return;
  }
}
native.addEventListener('message', async ({ data: m }) => {
  try {
    switch (m.type) {
      case 'opened':
        openings.get(m.id)?.(m.error);
        break;
      case 'capturing':
        DangoUI.capturing(true);
        break;
      case 'catalog':
        pending.get(m.id)?.(new Response(m.body, { status: m.status }));
        pending.delete(m.id);
        break;
      case 'update':
        DangoUI.update(m);
        break;
      case 'deviceReply':
        requests.get(m.id)?.(m);
        break;
      case 'player':
        detection = {
          detected: !!m.playback,
          playback: m.playback,
          parsed: m.name ? parseFilename(m.name, m.playback) : null,
        };
        DangoSource.running = m.running;
        DangoSource.playback = m.playback || null;
        shortcut = m.shortcut;
        changed();
        break;
      case 'ended': {
        if (activeBatch?.playback !== m.previous) break;
        const id = activeBatch.id;
        activeBatch = null;
        if (localStorage.getItem('dango-desktop:autoFinish') === 'false') break;
        if (DangoUI.editing(id)) deferredEnd = id;
        else await finishPlayback(id);
        break;
      }
      case 'capture':
        try {
          await capture(m);
        } finally {
          DangoUI.capturing(false);
        }
        break;
      case 'bound':
        shortcut = m.shortcut;
        localStorage.setItem('keys', JSON.stringify({ mods: m.mods, code: m.code }));
        DangoUI.bound();
        changed();
        break;
      case 'pin':
        DangoUI.pin(m.value);
        break;
      case 'error':
        if (m.captureFailed) DangoUI.capturing(false);
        DangoUI.error(m.error || '', m.kind);
        break;
    }
  } catch (error) {
    DangoUI.error(error.message);
  }
});
window.addEventListener('DOMContentLoaded', () => {
  DangoSource.toDock = (type) => {
    if (type === 'record-done' && deferredEnd) {
      const id = deferredEnd;
      deferredEnd = null;
      if (ui.busy !== 'delete:' + id && ui.busy !== 'finish:' + id) void finishPlayback(id);
    }
  };
  /** 删除一个名场面。worker 没有单条删除，批次未封存时直接改本机记录。 */
  DangoSource.removeRow = (id, rowId) =>
    ordered(async () => {
      const key = 'batch:' + id;
      const batch = (await local.get(key))[key];
      if (!batch || batch.sealed) throw Error('这批已经进入同步，去网页里改');
      batch.rows = batch.rows.filter((r) => r.id !== rowId);
      if (batch.rows.length) await local.set({ [key]: batch });
      else {
        await local.remove(key);
        if (activeBatch?.id === id) activeBatch = null;
      }
    });
  sendNative({
    type: 'ready',
    ...JSON.parse(localStorage.getItem('keys') || '{"mods":5,"code":68}'),
  });
});
