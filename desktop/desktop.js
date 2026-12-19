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
const local = {
  async setAccessLevel() {},
  get(key) {
    return transaction('readonly', (store) => {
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
  },
  getKeys() {
    return transaction('readonly', (store) => {
      const r = store.getAllKeys();
      return () => r.result;
    });
  },
  async set(items) {
    await transaction('readwrite', (store) => {
      for (const [key, value] of Object.entries(items)) {
        if (key.startsWith('batch:')) value.created ??= Date.now();
        store.put(value, key);
      }
      return () => {};
    });
    changed();
  },
  async remove(keys) {
    await transaction('readwrite', (store) => {
      for (const key of [keys].flat()) store.delete(key);
      return () => {};
    });
    changed();
  },
};
const sessionData = {};
const session = {
  async get(key) {
    return structuredClone({ [key]: sessionData[key] });
  },
  async set(values) {
    Object.assign(sessionData, structuredClone(values));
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
      if (url !== 'chrome://extensions/shortcuts') sendNative({ type: 'open', url });
    },
    async sendMessage(_, msg) {
      if (msg.type === 'inspect') return detection;
      if (['deleted', 'sealed'].includes(msg.type) && activeBatch?.id === msg.id)
        activeBatch = null;
    },
  },
};
async function relay(event) {
  const { message, token } = JSON.parse(event.request);
  if (!['prepare', 'read', 'ack', 'noteSaved', 'noteMissing'].includes(message?.type)) return;
  const sender = { url: event.url, frameId: 0, tab: { id: 2 } };
  if (['read', 'ack'].includes(message.type)) {
    const key = 'batch:' + message.id;
    const b = (await local.get(key))[key];
    if (
      !b?.sealed ||
      !b.binding ||
      (b.binding.account && message.type === 'ack' && b.binding.account !== message.account) ||
      (b.receipt &&
        message.type === 'ack' &&
        (b.receipt.noteId !== message.noteId || b.receipt.account !== message.account))
    )
      return;
  }
  const result = await dispatch(message, sender);
  if (result.batch) {
    const { id, rows, binding } = result.batch;
    result.batch = { id, rows, binding };
  }
  sendNative({ type: 'reply', url: event.url, reply: { token, result } });
}
let deferredEnd;
async function finishPlayback(id) {
  const result = await dispatch({ type: 'finish', id }, { tab: playerTab });
  if (result.error) DangoUI.error(result.error);
}
async function capture(event) {
  const { name, seconds, image, playback } = event;
  const row = { id: crypto.randomUUID(), seconds, image, text: '' };
  if (playback !== detection.playback) throw Error('视频已切换，请重新截图');
  if (activeBatch?.playback !== playback) activeBatch = null;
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
    if (result.limit === 'blocked') return;
    if (result.imageDropped) row.image = '';
    if (!result.focus) sendNative({ type: 'show' });
    await DangoUI.captured(id, row, { focus: !!result.focus });
    return;
  }
}
native.addEventListener('message', async ({ data: m }) => {
  try {
    switch (m.type) {
      case 'catalog':
        pending.get(m.id)?.(new Response(m.body, { status: m.status }));
        pending.delete(m.id);
        break;
      case 'site':
        await relay(m);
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
        await capture(m);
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
