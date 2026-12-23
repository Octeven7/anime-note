const store = chrome.storage.local;
void store.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
const syncOrigin = 'https://dangonote.com';
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const batchLimit = 5;
// A full batch of 25 HD frames can exceed Chrome's default local quota.
const expandedStorage = chrome.runtime.getManifest?.().permissions?.includes('unlimitedStorage');
const catalogRequests = new Map();
async function get(key) {
  return (await store.get(key))[key];
}
chrome.runtime.onInstalled.addListener(async () => {
  const recent = await get('recent');
  await store.remove(
    recent && (!recent.draft || !recent.url?.startsWith(syncOrigin + '/#/'))
      ? ['site', 'recent']
      : 'site',
  );
});
function noteUrl({ noteId, subjectId }) {
  return (
    syncOrigin +
    (subjectId ? '/#/subject/' + subjectId + '?note=' + noteId : '/#/companion/' + noteId)
  );
}
// Older batches only recorded the account in the receipt. Never let one
// conflicting field override another, or forget ownership when a link expires.
function batchAccounts(batch) {
  return [batch.owner, batch.binding?.account, batch.receipt?.account].filter(Boolean);
}
function keepAccount(batch, account) {
  if (batch.binding) batch.binding.account = account;
  else batch.owner = account;
}
const validSeconds = (n) => Number.isInteger(n) && n >= 0 && n <= 359999;
function checkTimes(batch) {
  if (batch.rows.some((row) => !validSeconds(row.seconds)))
    throw Error('请先在「待同步」里修正时间，再重试同步。');
}
async function openBatch(id, active = true) {
  const batch = await get('batch:' + id);
  if (!batch) throw Error('这批记录已同步');
  if (batch.site !== syncOrigin) throw Error('请为这条记录重新选择正式站的集数');
  if (batch.receipt) {
    await chrome.tabs.create({ url: noteUrl(batch.receipt), active });
    return;
  }
  batch.sealed = true;
  await store.set({ ['batch:' + id]: batch });
  if (Number.isInteger(batch.tab))
    void chrome.tabs.sendMessage(batch.tab, { type: 'sealed', id }).catch(() => {});
  checkTimes(batch);
  if (!batch.binding) {
    if (Number.isInteger(batch.tab))
      await chrome.action.setBadgeText({ tabId: batch.tab, text: '…' }).catch(() => {});
    return;
  }
  const url = syncOrigin + '/#/subject/' + batch.binding.subjectId + '?watchBatch=' + id;
  await chrome.tabs.create({ url, active });
  if (batch.selectionId) {
    const key = 'attach:' + batch.tab;
    const selection = (await chrome.storage.session.get(key))[key];
    if (selection?.id === batch.selectionId) await chrome.storage.session.remove(key);
  }
}
async function inject(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['parser.js', 'dock.js', 'capture.js'],
  });
}
async function markVideo(tabId) {
  const [quality] = await Promise.all([get('captureQuality'), inject(tabId)]);
  // The add message from capture.js also uses the worker queue. Don't await its reply here.
  void chrome.tabs
    .sendMessage(tabId, { type: 'mark', quality })
    .catch(() => chrome.action.setBadgeText({ tabId, text: '!' }).catch(() => {}));
}
async function inspectTab(tab) {
  if (!tab?.id || !tab.url || !/^https?:/.test(tab.url)) return null;
  const url = new URL(tab.url);
  if (
    url.hostname === 'www.bilibili.com' &&
    !/^\/(?:[^/]+\/)?(?:video\/|bangumi\/play\/)/.test(url.pathname)
  )
    return null;
  const origins = [url.protocol + '//' + url.hostname + '/*'];
  if (!(await chrome.permissions.contains({ origins }))) return null;
  const inspect = () => chrome.tabs.sendMessage(tab.id, { type: 'inspect' }, { frameId: 0 });
  try {
    return await inspect();
  } catch {
    await inject(tab.id);
    return inspect();
  }
}
chrome.tabs.onUpdated.addListener((_, change, tab) => {
  if (change.status === 'complete' && tab.url && !tab.url.startsWith(syncOrigin + '/'))
    void inspectTab(tab).catch(() => {});
});
async function pageFingerprint(url) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
}
async function pendingBinding(tab, binding) {
  const detected = await chrome.tabs
    .sendMessage(tab.id, { type: 'inspect' }, { frameId: 0 })
    .catch(() => null);
  const playback = detected?.playback;
  const selectionId = crypto.randomUUID();
  await chrome.storage.session.set({
    ['attach:' + tab.id]: {
      binding,
      id: selectionId,
      page: await pageFingerprint(tab.url),
      playback: playback || null,
    },
  });
  if (!playback) return;
  const contentKey = detected.parsed?.key;
  const updates = {};
  // Older B 站 batches already carry the stable video/part key.
  for (const [key, batch] of Object.entries(await store.get(null))) {
    if (
      !key.startsWith('batch:') ||
      batch.tab !== tab.id ||
      batch.site !== binding.site ||
      batch.sealed ||
      batch.binding
    )
      continue;
    const matches = batch.playback
      ? batch.playback === playback
      : contentKey && batch.meta?.key === contentKey;
    if (matches) updates[key] = { ...batch, playback, binding, selectionId };
  }
  if (Object.keys(updates).length) await store.set(updates);
}
async function selectionFor(tab, playback) {
  if (!tab?.id || !tab.url) return null;
  const key = 'attach:' + tab.id;
  const entry = (await chrome.storage.session.get(key))[key];
  if (!entry?.id) return null;
  if (
    entry.binding.site !== syncOrigin ||
    entry.page !== (await pageFingerprint(tab.url)) ||
    (entry.playback && playback && entry.playback !== playback)
  ) {
    await chrome.storage.session.remove(key);
    return null;
  }
  return entry;
}
function availablePrepared(prepared) {
  return prepared?.site === syncOrigin && Date.now() - prepared.preparedAt < 30 * 60 * 1000
    ? prepared
    : null;
}
async function current() {
  return (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
}
async function run(msg, sender) {
  // 播放页浮窗 panel.html 与弹窗共用界面，按弹窗身份处理（URL 会带 #record=… 的 hash）。
  const page = String(sender.url || '').split(/[?#]/)[0];
  const popup = ['popup.html', 'panel.html'].some((p) => page === chrome.runtime.getURL(p));
  const id = String(msg.id || ''),
    key = 'batch:' + id;
  // Legacy rows rejected before server import can be corrected without
  // reopening the batch, changing ownership, or issuing another batch ID.
  if (msg.type === 'repairTimes') {
    if (!popup || !uuid.test(id)) throw Error('请从待同步列表操作');
    const batch = await get(key);
    if (
      !batch?.sealed ||
      batch.receipt ||
      batch.site !== syncOrigin ||
      new Set(batchAccounts(batch)).size > 1
    )
      throw Error('这批记录不能修改，请重新检查待同步列表');
    const rows = batch.rows.filter((row) => !validSeconds(row.seconds));
    if (!rows.length || !Array.isArray(msg.changes) || rows.length !== msg.changes.length)
      throw Error('记录有变化，请重新打开待同步列表');
    for (const [i, row] of rows.entries()) {
      const change = msg.changes[i];
      if (
        !row.id ||
        row.id !== change?.mark ||
        row.seconds !== change.previous ||
        !validSeconds(change.seconds)
      )
        throw Error('请重新核对要修正的时间');
    }
    rows.forEach((row, i) => {
      row.seconds = msg.changes[i].seconds;
    });
    await store.set({ [key]: batch });
    return {};
  }
  if (msg.type === 'prepare' && sender.tab && sender.frameId === 0) {
    const site = new URL(sender.url).origin,
      b = msg.binding;
    if (
      site !== syncOrigin ||
      !/^subject_[a-f0-9-]+$/.test(b?.subjectId) ||
      !/^bgm-episode-\d+$/.test(b?.episodeId)
    )
      throw Error('选集无效');
    await store.set({ prepared: { ...b, site, preparedAt: Date.now() } });
    return {};
  }
  if (popup) {
    const tabForPopup = () => sender.tab || current();
    if (msg.type === 'pageState') {
      const tab = await tabForPopup();
      const detection = await inspectTab(tab).catch(() => null);
      const selection = await selectionFor(tab, detection?.playback);
      return {
        tab: { id: tab?.id, url: tab?.url },
        detection,
        chosen: selection?.binding || null,
        prepared: availablePrepared(await get('prepared')),
      };
    }
    if (msg.type === 'cancelCatalog') {
      catalogRequests.get(msg.requestId)?.abort();
      return {};
    }
    if (msg.type === 'catalog') {
      const subject = /^subject_[a-f0-9-]+$/.test(msg.subjectId || '') ? msg.subjectId : '';
      const path = subject
        ? '/api/catalog/' + subject
        : '/api/catalog/companion?q=' +
          encodeURIComponent(
            String(msg.query || '')
              .trim()
              .slice(0, 100),
          );
      const controller = new AbortController();
      catalogRequests.set(msg.requestId, controller);
      try {
        const options = {
          credentials: 'omit',
          redirect: 'error',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
        };
        let reply = await fetch(syncOrigin + path, options);
        if (!subject && reply.status === 404)
          reply = await fetch(
            syncOrigin +
              path.replace('/api/catalog/companion?', '/api/catalog?limit=10&minVotes=0&'),
            options,
          );
        if (!reply.ok) throw Error('暂时无法读取团子手记目录');
        return { result: await reply.json() };
      } finally {
        catalogRequests.delete(msg.requestId);
      }
    }
    if (msg.type === 'currentBinding') {
      const tab = await tabForPopup();
      if (!tab?.id) throw Error('当前播放页不可用');
      const attachKey = 'attach:' + tab.id;
      if (!msg.binding) {
        await chrome.storage.session.remove(attachKey);
        if (availablePrepared(await get('prepared'))) await store.remove('prepared');
        return {};
      }
      if (!tab.url) throw Error('先授权当前播放页');
      const b = msg.binding;
      if (!/^subject_[a-f0-9-]+$/.test(b.subjectId) || !/^bgm-episode-\d+$/.test(b.episodeId))
        throw Error('请选择作品和章节');
      await pendingBinding(tab, { ...b, site: syncOrigin });
      return {};
    }
    if (['choose', 'bind'].includes(msg.type) && uuid.test(id)) {
      const batch = await get(key);
      if (
        !batch ||
        !/^subject_[a-f0-9-]+$/.test(msg.subjectId) ||
        !/^bgm-episode-\d+$/.test(msg.episodeId)
      )
        throw Error('请选择作品和章节');
      if (
        batch.site === syncOrigin &&
        batch.binding &&
        (batch.binding.subjectId !== msg.subjectId || batch.binding.episodeId !== msg.episodeId)
      )
        throw Error('这批记录已有确定的分集，请重试同步');
      if (batch.site !== syncOrigin) {
        delete batch.binding;
        delete batch.receipt;
        delete batch.selectionId;
      }
      batch.site = syncOrigin;
      batch.binding = {
        ...batch.binding,
        subjectId: msg.subjectId,
        episodeId: msg.episodeId,
        label: String(msg.label || '已选单集').slice(0, 200),
      };
      await store.set({ [key]: batch });
      if (msg.type === 'choose') await openBatch(id);
      return {};
    }
    if (msg.type === 'attach') {
      const tab = await tabForPopup();
      const binding = availablePrepared(await get('prepared'));
      if (!binding) throw Error('网页选集已失效，请重新选择');
      if (!tab?.url) throw Error('先授权当前播放页');
      await pendingBinding(tab, { ...binding, fromWeb: true });
      await store.remove('prepared');
      return {};
    }
    if (msg.type === 'enable') {
      const tab = await tabForPopup(),
        url = new URL(tab.url),
        origin = url.protocol + '//' + url.hostname;
      if (origin === 'https://www.bilibili.com') {
        await inject(tab.id);
        return {};
      }
      const scriptId =
        'dango-' +
        [...new TextEncoder().encode(origin)].map((x) => x.toString(16).padStart(2, '0')).join('');
      const script = {
        id: scriptId,
        matches: [origin + '/*'],
        js: ['parser.js', 'dock.js', 'capture.js'],
      };
      if (!(await chrome.scripting.getRegisteredContentScripts({ ids: [scriptId] })).length)
        await chrome.scripting.registerContentScripts([script]);
      else await chrome.scripting.updateContentScripts([script]);
      await inject(tab.id);
      return {};
    }
    if (msg.type === 'dock') {
      const tab = await tabForPopup();
      await inject(tab.id);
      await chrome.tabs.sendMessage(tab.id, { type: 'dock' });
      return {};
    }
    if (msg.type === 'mark') {
      const tab = await tabForPopup();
      await markVideo(tab.id);
      return {};
    }
    if (msg.type === 'open' && uuid.test(id)) {
      await openBatch(id);
      return {};
    }
    // 删掉刚记下的一帧；批次删空时整批删除。已封存（进入同步）的批次只能在网页里改。
    if (msg.type === 'removeRow' && uuid.test(id)) {
      const batch = await get(key);
      if (!batch || batch.sealed) throw Error('记录已进入同步，可在网页修改');
      batch.rows = batch.rows.filter((r) => r.id !== msg.mark);
      const tab = Number.isInteger(batch.tab) ? batch.tab : null;
      if (batch.rows.length) {
        await store.set({ [key]: batch });
        if (tab != null)
          await chrome.action
            .setBadgeText({ tabId: tab, text: String(batch.rows.length) })
            .catch(() => {});
      } else {
        await store.remove(key);
        if (tab != null) {
          void chrome.tabs.sendMessage(tab, { type: 'deleted', id }).catch(() => {});
          await chrome.action.setBadgeText({ tabId: tab, text: '' }).catch(() => {});
        }
      }
      return {};
    }
    if (msg.type === 'deleteBatch' && typeof msg.id === 'string' && id) {
      const batch = await get(key);
      if (batch) {
        await store.remove(key);
        if (Number.isInteger(batch.tab)) {
          void chrome.tabs.sendMessage(batch.tab, { type: 'deleted', id }).catch(() => {});
          await chrome.action.setBadgeText({ tabId: batch.tab, text: '' }).catch(() => {});
        }
      }
      return {};
    }
  }
  if (
    ['noteSaved', 'noteMissing'].includes(msg.type) &&
    sender.tab &&
    sender.frameId === 0 &&
    new URL(sender.url).origin === syncOrigin &&
    /^note_[a-f0-9-]+$/.test(msg.noteId)
  ) {
    const data = await store.get(null);
    for (const [batchKey, batch] of Object.entries(data)) {
      if (
        !batchKey.startsWith('batch:') ||
        batch?.site !== syncOrigin ||
        batch.receipt?.noteId !== msg.noteId ||
        !batch.receipt.account ||
        batchAccounts(batch).some((owner) => owner !== msg.account)
      )
        continue;
      if (msg.type === 'noteSaved') await store.remove(batchKey);
      else {
        keepAccount(batch, batch.receipt.account);
        delete batch.receipt;
        await store.set({ [batchKey]: batch });
      }
    }
    const recent = data.recent;
    if (
      recent?.url?.startsWith(syncOrigin + '/#/') &&
      (recent.url.endsWith('?note=' + msg.noteId) ||
        recent.url.endsWith('/companion/' + msg.noteId)) &&
      (!recent.account || recent.account === msg.account)
    )
      await store.remove('recent');
    return {};
  }
  if (msg.type === 'playing' && sender.tab && sender.frameId === 0) {
    await chrome.action.setTitle({
      tabId: sender.tab.id,
      title: '团子陪看 · 已检测到视频，可按快捷键记录',
    });
    return {};
  }
  if (!sender.tab || !uuid.test(id)) throw Error('无效记录');
  const batch = await get(key);
  if (msg.type === 'read' || msg.type === 'ack') {
    if (
      !batch ||
      sender.frameId !== 0 ||
      batch.site !== syncOrigin ||
      new URL(sender.url).origin !== syncOrigin ||
      !['/companion?' + id, '/subject/' + batch.binding?.subjectId + '?watchBatch=' + id].includes(
        sender.url.split('#')[1],
      )
    )
      throw Error('记录不可用');
    if (typeof msg.account !== 'string' || !msg.account.trim())
      throw Error('请登录并刷新网页后重试。');
    const owners = batchAccounts(batch);
    if (owners.some((owner) => owner !== msg.account))
      throw Error('请切回这批记录原来的账号，刷新后重试。');
    if (!batch.receipt) checkTimes(batch);
    if (!owners.length) {
      if (msg.type !== 'read') throw Error('请先用原账号打开这批记录。');
      keepAccount(batch, msg.account);
      await store.set({ [key]: batch });
    }
    if (msg.type === 'ack') {
      if (!/^note_[a-f0-9-]+$/.test(msg.noteId)) throw Error('无效手记');
      if (batch.receipt && batch.receipt.noteId !== msg.noteId) throw Error('手记与回执不匹配');
      const subjectId = /^subject_[a-f0-9-]+$/.test(msg.subjectId)
        ? msg.subjectId
        : batch.binding?.subjectId;
      if (msg.saved === true) await store.remove(key);
      else {
        batch.receipt = {
          noteId: msg.noteId,
          subjectId,
          account: msg.account,
        };
        batch.sealed = true;
        await store.set({ [key]: batch });
      }
      return {};
    }
    return { batch };
  }
  if (batch && batch.tab !== sender.tab.id) throw Error('标签页与记录不匹配');
  if (msg.type === 'add') {
    const keys = store.getKeys ? await store.getKeys() : Object.keys(await store.get(null));
    const pendingCount = keys.filter((key) => key.startsWith('batch:')).length;
    if (pendingCount >= batchLimit) {
      await chrome.action.setBadgeText({ tabId: sender.tab.id, text: '!' }).catch(() => {});
      return { limit: 'blocked' };
    }
    if ((batch && batch.site !== syncOrigin) || batch?.sealed || batch?.rows.length >= 25)
      return { sealed: true };
    const data = batch || {
      id,
      tab: sender.tab.id,
      site: syncOrigin,
      meta: msg.meta,
      playback: msg.playback,
      rows: [],
    };
    const pending = await selectionFor(sender.tab, msg.playback);
    if (
      batch &&
      ((batch.selectionId && batch.selectionId !== pending?.id) ||
        (batch.binding &&
          pending &&
          (batch.binding.subjectId !== pending.binding.subjectId ||
            batch.binding.episodeId !== pending.binding.episodeId)))
    )
      return { sealed: true };
    if (pending && !data.binding && pending.binding.site === data.site) {
      data.binding = pending.binding;
      data.selectionId = pending.id;
    }
    const row = { ...msg.row };
    if (
      row.image &&
      !expandedStorage &&
      store.getBytesInUse &&
      (await store.getBytesInUse(null)) + row.image.length + 512 * 1024 > store.QUOTA_BYTES
    )
      row.image = '';
    data.rows.push(row);
    try {
      await store.set({ [key]: data });
    } catch (error) {
      if (!row.image || !/quota/i.test(error.message)) throw error;
      row.image = '';
      await store.set({ [key]: data });
    }
    await chrome.action.setBadgeText({ tabId: sender.tab.id, text: String(data.rows.length) });
    return {
      imageDropped: !!msg.row.image && !row.image,
      focus: !!(await get('focus')),
      limit: !batch && pendingCount + 1 === batchLimit ? 'reached' : null,
    };
  }
  if (msg.type === 'edit') {
    const row = batch?.rows.find((r) => r.id === msg.mark);
    if (!row || batch.sealed) throw Error('记录已进入同步，可在网页修改');
    Object.assign(row, { seconds: msg.seconds, text: msg.text });
    await store.set({ [key]: batch });
    return {};
  }
  if (msg.type === 'finish' && batch && !batch.sealed) {
    if (!batch.binding) {
      await chrome.action.setBadgeText({ tabId: batch.tab, text: '…' }).catch(() => {});
      return {};
    }
    await openBatch(id, false);
    return {};
  }
  return {};
}
let queue = Promise.resolve();
chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  const independent = msg.type === 'catalog' || msg.type === 'cancelCatalog';
  const work = independent ? run(msg, sender) : queue.then(() => run(msg, sender));
  if (!independent) queue = work.catch(() => {});
  work.then(
    (value) => respond({ ok: true, ...value }),
    (error) => respond({ error: error.message }),
  );
  return true;
});
chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'mark') return;
  const tab = await current();
  try {
    await markVideo(tab.id);
  } catch {
    await chrome.action.setBadgeText({ tabId: tab.id, text: '!' });
  }
});
