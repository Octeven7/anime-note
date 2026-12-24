// Only the native host holds the device credential. No browser message can remove a batch.
const requests = new Map(),
  syncing = new Set();
let connected,
  pairing,
  checking = false;
// The host gives up first: 300 seconds for an upload, 45 for everything else.
const deviceTimeout = (action) => (action === 'upload' ? 310000 : 50000);
function device(action, payload = {}) {
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    const timer = setTimeout(() => {
      requests.delete(id);
      reject(Error('连接超时，本机记录仍保留'));
    }, deviceTimeout(action));
    requests.set(id, (m) => {
      clearTimeout(timer);
      requests.delete(id);
      let result;
      try {
        result = JSON.parse(m.body);
      } catch {}
      if (m.status === 200 && result) resolve(result);
      else
        reject(
          Error(
            result?.message ||
              result?.error?.message ||
              (typeof result?.error === 'string' && result.error) ||
              '无法连接主站，本机记录仍保留，请稍后重试',
          ),
        );
    });
    sendNative({ type: 'device', id, action, body: JSON.stringify(payload) });
  });
}
function showConnection(state) {
  connected = state.connected ? state : null;
  render();
}
const openSite = (path) => desktopChrome.tabs.create({ url: SITE + '#/' + path });
const pauseDevice = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** 连接码弹窗：大号数字、剩余时间、重新打开网页。移出页面即表示取消或结束。 */
function pairDialog(code, reopen) {
  const until = Date.now() + 180000;
  const left = h('span', { class: 'pair-left' });
  const box = h(
    'div',
    { class: 'pair-scrim', role: 'dialog', 'aria-modal': 'true', 'aria-label': '连接主站' },
    h(
      'section',
      { class: 'pair-card' },
      mascot('orange', 84, 71),
      h('h2', null, '把这 6 位数字填到网页里'),
      h(
        'div',
        { class: 'pair-code', role: 'img', 'aria-label': '连接码 ' + [...code].join(' ') },
        [...code].map((n) => h('b', null, n)),
      ),
      h('p', null, '网页已在浏览器打开。填好后这里会自动继续，30 天内不用再填。'),
      h(
        'div',
        { class: 'foot' },
        left,
        h('button', { type: 'button', class: 'btn', onclick: reopen }, '重新打开网页'),
        h('button', { type: 'button', class: 'btn', onclick: () => box.remove() }, '取消'),
      ),
    ),
  );
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') box.remove();
  });
  (function tick() {
    const s = Math.max(0, Math.ceil((until - Date.now()) / 1000));
    left.textContent = `剩余 ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    setTimeout(() => box.isConnected && tick(), 500);
  })();
  return box;
}
async function connectDevice() {
  if (pairing) return pairing;
  pairing = (async () => {
    const state = await device('start');
    if (state.connected) return state;
    if (!/^[a-f0-9]{64}$/.test(state.pair)) throw Error('连接地址无效');
    if (ui.mini) setMini(false);
    const wasPinned = ui.pinned;
    const link = 'desktop?pair=' + state.pair;
    const pin = pairDialog(state.pin, () => void openSite(link).catch(() => {}));
    document.body.append(pin);
    pin.querySelector('button').focus();
    try {
      await openSite(link);
      // 浏览器会盖住客户端，连接期间置顶，让数字一直看得见。
      sendNative({ type: 'pin', value: true });
      while (pin.isConnected) {
        await pauseDevice(1800);
        if (!pin.isConnected) break;
        const s = await device('state');
        if (s.connected) return s;
        if (!s.pending) throw Error('连接码已失效，请重新连接');
      }
      await device('disconnect');
      throw Error('已取消连接，本机记录仍保留');
    } finally {
      pin.remove();
      if (!wasPinned) sendNative({ type: 'pin', value: false });
      sendNative({ type: 'show' });
    }
  })();
  try {
    const s = await pairing;
    showConnection(s);
    return s;
  } finally {
    pairing = null;
  }
}
async function toggleDevice() {
  try {
    if (!connected) {
      await connectDevice();
      toast('已连接主站');
      return;
    }
    if (syncing.size) throw Error('正在同步，请稍后断开');
    await device('disconnect');
    showConnection(nullState);
    toast('已断开，本机记录仍保留');
  } catch (e) {
    DangoUI.error(e.message);
  }
}
const nullState = { connected: false };
const owns = (b, account) =>
  [b.owner, b.binding?.account, b.receipt?.account].every((a) => !a || a === account);
async function checkSaved(account, batches) {
  const items = batches.map((b) => ({ id: b.id, noteId: b.receipt.noteId }));
  const result = await device('status', { account, items });
  if (result.account !== account) throw Error('账号已切换');
  for (const row of result.items) {
    if (row.saved !== true || !items.some((i) => i.id === row.id && i.noteId === row.noteId))
      continue;
    await ordered(async () => {
      const key = 'batch:' + row.id;
      const b = (await local.get(key))[key];
      if (
        b?.sealed &&
        b.site === new URL(SITE).origin &&
        owns(b, account) &&
        b.receipt?.account === account &&
        b.receipt.noteId === row.noteId
      ) {
        await local.remove(key);
        toast('主站已保存，已清理对应的本机副本');
      }
    });
  }
  return result.items;
}
async function reconcile(initial = false) {
  if (checking || pairing || syncing.size) return;
  checking = true;
  try {
    const all = await ordered(() => local.get(null));
    const batches = Object.values(all).filter((b) => b?.receipt && b.site === new URL(SITE).origin);
    if (!initial && !batches.length) return;
    const s = await device('state');
    if (pairing || syncing.size) return;
    if (connected?.account !== s.account) showConnection(s);
    const mine = batches.filter(
      (b) => s.connected && b.receipt.account === s.account && owns(b, s.account),
    );
    if (mine.length) await checkSaved(s.account, mine);
  } catch {
    /* Offline: retain the full batch and retry on the next tick. */
  } finally {
    checking = false;
  }
}
async function syncBatch(id, auto = false) {
  if (syncing.has(id)) return;
  syncing.add(id);
  render();
  try {
    const key = 'batch:' + id;
    const get = async () => (await local.get(key))[key];
    let b = await ordered(get);
    if (!b && !auto)
      throw Error('这批已经不在本机，可能是网页保存后清理了。到主站「追番」里核对一下');
    if (!b?.binding || b.site !== new URL(SITE).origin) {
      if (!auto) throw Error('请重新检查待同步记录和选集');
      return;
    }
    const state = await device('state');
    showConnection(state);
    if (!state.connected && auto) return toast('请从待同步连接主站');
    const { account, name } = state.connected ? state : await connectDevice();
    if (!account || !owns(b, account)) throw Error('请断开并连接这批记录原来的账号');
    if (!b.owner && !b.receipt?.account && !b.binding.account) {
      if (auto) return toast('请从待同步确认这批记录的账号');
      if (!confirm('这批本机记录尚未绑定账号。确认同步到 ' + name + ' 吗？')) return;
    }
    b = await ordered(async () => {
      const current = await get();
      if (!current || current.site !== b.site || !owns(current, account) || DangoUI.editing(id))
        throw Error('请检查本机记录并保存名场面描述后再同步');
      if (!current.receipt) {
        current.owner = account;
        current.sealed = true;
        await local.set({ [key]: current });
        if (activeBatch?.id === id) activeBatch = null;
      }
      return current;
    });
    let receipt = b.receipt;
    if (!receipt) {
      if (
        b.rows.some(
          (row) => !Number.isInteger(row.seconds) || row.seconds < 0 || row.seconds > 359999,
        )
      )
        throw Error('请先在「待同步」里修正时间，再重试同步。');
      toast('正在上传，仍可继续截图');
      const { subjectId, episodeId } = b.binding;
      const r = await device('upload', {
        account,
        batch: { id, rows: b.rows, subjectId, episodeId },
      });
      if (
        r.account !== account ||
        !/^note_[a-f0-9-]+$/.test(r.noteId) ||
        !/^subject_[a-f0-9-]+$/.test(r.subjectId)
      )
        throw Error('主站回执无效');
      receipt = { account, noteId: r.noteId, subjectId: r.subjectId };
      await ordered(async () => {
        const current = await get();
        if (!current?.sealed || current.owner !== account) throw Error('本机批次有变化');
        await local.set({ [key]: { ...current, receipt } });
      });
      b.receipt = receipt;
    } else {
      const [r] = await checkSaved(account, [b]);
      if (!r || r.missing) throw Error('未找到对应手记，本机记录已保留，请检查账号或回收站');
      receipt = r;
      if (r.saved) return;
    }
    await openSite('subject/' + receipt.subjectId + '?note=' + receipt.noteId);
    toast('草稿已上传，请在浏览器里保存手记');
  } catch (e) {
    DangoUI.error(e.message);
  } finally {
    syncing.delete(id);
    render();
  }
}
DangoSource.finish = (id) => {
  void syncBatch(id);
};
window.addEventListener('DOMContentLoaded', () => {
  void reconcile(true);
  setInterval(() => void reconcile(), 15000);
});
