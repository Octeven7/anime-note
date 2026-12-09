const store = chrome.storage.local;
void store.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
const sites = ['https://dangonote.com', 'http://localhost:5173', 'http://127.0.0.1:5173'];
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const batchLimit = 5;
async function get(key) {
  return (await store.get(key))[key];
}
async function openBatch(id, active = true) {
  const batch = await get('batch:' + id);
  if (!batch) throw Error('这批记录已同步');
  batch.sealed = true;
  await store.set({ ['batch:' + id]: batch });
  void chrome.tabs.sendMessage(batch.tab, { type: 'sealed', id }).catch(() => {});
  if (!batch.binding) {
    await chrome.action.setBadgeText({ tabId: batch.tab, text: '…' }).catch(() => {});
    return;
  }
  const url = batch.site + '/#/subject/' + batch.binding.subjectId + '?watchBatch=' + id;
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
  if (
    change.status === 'complete' &&
    tab.url &&
    !sites.some((site) => tab.url.startsWith(site + '/'))
  )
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
  const site = (await get('site')) || sites[0];
  if (
    entry.binding.site !== site ||
    entry.page !== (await pageFingerprint(tab.url)) ||
    (entry.playback && playback && entry.playback !== playback)
  ) {
    await chrome.storage.session.remove(key);
    return null;
  }
  return entry;
}
function availablePrepared(prepared, site) {
  return prepared?.site === site && Date.now() - prepared.preparedAt < 30 * 60 * 1000
    ? prepared
    : null;
}
async function current() {
  return (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
}
async function run(msg, sender) {
  // 播放页浮窗 panel.html 与弹窗共用界面，按弹窗身份处理（URL 会带 #record=… 的 hash）。
  const page = String(sender.url || '').split('#')[0];
  const popup = ['popup.html', 'panel.html'].some((p) => page === chrome.runtime.getURL(p));
  const id = String(msg.id || ''),
    key = 'batch:' + id;
  if (msg.type === 'prepare' && sender.tab && sender.frameId === 0) {
    const site = new URL(sender.url).origin,
      b = msg.binding;
    if (
      !sites.includes(site) ||
      !/^subject_[a-f0-9-]+$/.test(b?.subjectId) ||
      !/^bgm-episode-\d+$/.test(b?.episodeId)
    )
      throw Error('选集无效');
    await store.set({ prepared: { ...b, site, preparedAt: Date.now() }, site });
    return {};
  }
  if (popup) {
    const tabForPopup = () => sender.tab || current();
    if (msg.type === 'pageState') {
      const tab = await tabForPopup();
      const detection = await inspectTab(tab).catch(() => null);
      const selection = await selectionFor(tab, detection?.playback);
      const site = (await get('site')) || sites[0];
      return {
        tab: { id: tab?.id, url: tab?.url },
        detection,
        chosen: selection?.binding || null,
        prepared: availablePrepared(await get('prepared'), site),
      };
    }
    if (msg.type === 'catalog') {
      const site = sites.includes(msg.site) ? msg.site : sites[0];
      const subject = /^subject_[a-f0-9-]+$/.test(msg.subjectId || '') ? msg.subjectId : '';
      const path = subject
        ? '/api/catalog/' + subject
        : '/api/catalog/companion?q=' +
          encodeURIComponent(
            String(msg.query || '')
              .trim()
              .slice(0, 100),
          );
      const options = {
        credentials: 'omit',
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      };
      let reply = await fetch(site + path, options);
      if (!subject && reply.status === 404)
        reply = await fetch(
          site + path.replace('/api/catalog/companion?', '/api/catalog?limit=10&minVotes=0&'),
          options,
        );
      if (!reply.ok) throw Error('暂时无法读取团子手记目录');
      return { result: await reply.json() };
    }
    if (msg.type === 'currentBinding') {
      const tab = await tabForPopup();
      if (!tab?.id) throw Error('当前播放页不可用');
      const attachKey = 'attach:' + tab.id;
      if (!msg.binding) {
        await chrome.storage.session.remove(attachKey);
        const site = (await get('site')) || sites[0];
        if (availablePrepared(await get('prepared'), site)) await store.remove('prepared');
        return {};
      }
      if (!tab.url) throw Error('先授权当前播放页');
      const b = msg.binding;
      if (!/^subject_[a-f0-9-]+$/.test(b.subjectId) || !/^bgm-episode-\d+$/.test(b.episodeId))
        throw Error('请选择作品和章节');
      const site = await get('site');
      await pendingBinding(tab, { ...b, site: sites.includes(site) ? site : sites[0] });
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
        batch.binding &&
        (batch.binding.subjectId !== msg.subjectId || batch.binding.episodeId !== msg.episodeId)
      )
        throw Error('这批记录已有确定的分集，请重试同步');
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
      const site = (await get('site')) || sites[0];
      const binding = availablePrepared(await get('prepared'), site);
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
      await inject(tab.id);
      void chrome.tabs.sendMessage(tab.id, { type: 'mark' }).catch(() => {});
      return {};
    }
    if (msg.type === 'open' && uuid.test(id)) {
      await openBatch(id);
      return {};
    }
    if (msg.type === 'deleteBatch' && uuid.test(id)) {
      const batch = await get(key);
      if (batch) {
        await store.remove(key);
        void chrome.tabs.sendMessage(batch.tab, { type: 'deleted', id }).catch(() => {});
        await chrome.action.setBadgeText({ tabId: batch.tab, text: '' }).catch(() => {});
      }
      return {};
    }
  }
  if (
    ['noteSaved', 'noteMissing'].includes(msg.type) &&
    sender.tab &&
    sender.frameId === 0 &&
    /^note_[a-f0-9-]+$/.test(msg.noteId)
  ) {
    const recent = await get('recent');
    if (recent?.url) {
      const expected = new URL(recent.url);
      const route = new URL(sender.url);
      if (
        expected.origin === route.origin &&
        (expected.hash.endsWith('?note=' + msg.noteId) ||
          expected.hash === '#/companion/' + msg.noteId)
      ) {
        if (msg.type === 'noteSaved' && recent.draft)
          await store.set({ recent: { ...recent, draft: false } });
        if (
          msg.type === 'noteMissing' &&
          expected.hash === route.hash &&
          (!recent.account || recent.account === msg.account)
        )
          await store.remove('recent');
      }
    }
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
      new URL(sender.url).origin !== batch.site ||
      !['/companion?' + id, '/subject/' + batch.binding?.subjectId + '?watchBatch=' + id].includes(
        sender.url.split('#')[1],
      )
    )
      throw Error('记录不可用');
    if (msg.type === 'ack') {
      if (!/^note_[a-f0-9-]+$/.test(msg.noteId)) throw Error('无效手记');
      const subjectId = /^subject_[a-f0-9-]+$/.test(msg.subjectId)
        ? msg.subjectId
        : batch.binding?.subjectId;
      await store.set({
        recent: {
          url:
            batch.site +
            (subjectId
              ? '/#/subject/' + subjectId + '?note=' + msg.noteId
              : '/#/companion/' + msg.noteId),
          title: batch.binding?.label || batch.meta.title,
          draft: true,
          account: typeof msg.account === 'string' ? msg.account : null,
        },
      });
      await store.remove(key);
      return {};
    }
    return { batch };
  }
  if (batch && batch.tab !== sender.tab.id) throw Error('标签页与记录不匹配');
  if (msg.type === 'add') {
    const pendingCount = Object.keys(await store.get(null)).filter((key) =>
      key.startsWith('batch:'),
    ).length;
    if (pendingCount >= batchLimit) {
      await chrome.action.setBadgeText({ tabId: sender.tab.id, text: '!' }).catch(() => {});
      return { limit: 'blocked' };
    }
    if (batch?.sealed || batch?.rows.length >= 25) return { sealed: true };
    const site = await get('site');
    const data = batch || {
      id,
      tab: sender.tab.id,
      site: sites.includes(site) ? site : sites[0],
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
    data.rows.push(msg.row);
    await store.set({ [key]: data });
    await chrome.action.setBadgeText({ tabId: sender.tab.id, text: String(data.rows.length) });
    return {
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
  queue = queue
    .then(() => run(msg, sender))
    .then(
      (value) => respond({ ok: true, ...value }),
      (e) => respond({ error: e.message }),
    );
  return true;
});
chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'mark') return;
  const tab = await current();
  try {
    await inject(tab.id);
    await chrome.tabs.sendMessage(tab.id, { type: 'mark' });
  } catch {
    await chrome.action.setBadgeText({ tabId: tab.id, text: '!' });
  }
});
