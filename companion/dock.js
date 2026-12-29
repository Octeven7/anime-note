/*
 * 团子陪看 · 播放页浮窗宿主（content script，和 capture.js 一起注入）。
 *
 * - 浮窗本体是扩展页面 panel.html（iframe），和弹窗共用 popup.js。键盘事件留在 iframe 里，
 *   不会冒泡或被捕获到播放页，播放器快捷键不会误触。
 * - 默认停靠在播放器右侧（B 站即右侧推荐栏上方）。放不下时回退到视口右下角的悬浮卡片。
 *   全屏容器内贴在右上角；原生 <video> 全屏无法叠加元素，暂时隐藏，退出后恢复。
 * - 网页拆掉全屏元素里的内容时浮窗会一起销毁。浮窗地址带一个本页随机的实例标识，重建后
 *   popup.js 凭它取回没保存的字。标识只在这个内容脚本里生成，换页即换。
 * - 顶栏可拖动，拖过之后记住位置（本页 localStorage），点「停靠」回到默认位置。
 * - 与 panel.html 的通信：宿主 → 浮窗用 iframe 的 hash（#record=<batch>:<row>）；
 *   浮窗 → 宿主用 postMessage（channel: 'dango-panel'），只接受来自这个 iframe 的消息。
 */
(() => {
  if (globalThis.dangoDock) return;
  const base = globalThis.chrome?.runtime?.getURL
    ? chrome.runtime.getURL('panel.html')
    : globalThis.DANGO_PANEL_URL || 'panel.html';
  // http 页面没有 randomUUID，这里只能用 getRandomValues。
  const page =
    base +
    '?i=' +
    Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
      n.toString(16).padStart(2, '0'),
    ).join('');
  const WIDTH = 360,
    GAP = 12,
    EDGE = 12,
    HEAD = 38,
    STORE = 'dango-companion:dock';
  let host, shell, frame, head, dockBtn;
  let open = false,
    collapsed = false,
    height = 460,
    pos = readPos(),
    recordFor = null,
    frameTick = 0,
    resting = '',
    remounts = 0,
    onRecordClose = null;
  // 网页清空全屏元素而不退出全屏时没有任何事件，只能看它的直接子节点。
  const watcher = new MutationObserver(() => {
    // 网页若反复移除外来节点，放弃追着挂回去，下次截图或进出全屏再来。
    if (host.isConnected || ++remounts > 3) return;
    mount();
    schedule();
  });

  function readPos() {
    try {
      const v = JSON.parse(localStorage.getItem(STORE) || 'null');
      return v && Number.isFinite(v.x) && Number.isFinite(v.y) ? v : null;
    } catch {
      return null;
    }
  }
  function savePos(v) {
    try {
      if (v) localStorage.setItem(STORE, JSON.stringify(v));
      else localStorage.removeItem(STORE);
    } catch {}
  }

  const CSS = `
:host{all:initial;position:fixed;z-index:2147483646;top:0;left:0;display:block}
:host([hidden]){display:none}
.shell{--ink:#1f2340;--canvas:#f2f6ff;--surface:#fff;--yellow:#ffd34d;--dango-outline:#a9506a;
  display:flex;flex-direction:column;width:var(--w,360px);overflow:hidden;
  border:2.5px solid var(--ink);border-radius:18px;background:var(--canvas);
  box-shadow:4px 4px 0 var(--ink),0 18px 40px rgba(20,24,60,.28);
  font:13px/1.4 'Noto Sans SC','Microsoft YaHei UI','PingFang SC',system-ui,sans-serif;color:var(--ink);
  transition:box-shadow .2s}
.shell.is-dragging{box-shadow:7px 7px 0 var(--ink),0 24px 48px rgba(20,24,60,.34)}
@media (prefers-color-scheme:dark){.shell{--ink:#e9e6ff;--canvas:#1b1e36;--surface:#262a4a;--dango-outline:#f6c7d2;
  box-shadow:4px 4px 0 #0d0f20,0 18px 40px rgba(0,0,0,.5)}}
.head{display:flex;align-items:center;gap:6px;height:${HEAD}px;padding:0 6px 0 10px;flex:none;
  background:var(--yellow);color:#1f2340;border-bottom:2.5px solid var(--ink);cursor:grab;user-select:none;touch-action:none}
.shell.is-collapsed .head{border-bottom:0}
.shell.is-dragging .head{cursor:grabbing}
.head strong{font-size:14px;font-weight:900;letter-spacing:.02em}
.grip{flex:1;align-self:stretch;margin:0 4px;background:radial-gradient(#1f2340 1.2px,transparent 1.4px) center/7px 7px;opacity:.35;
  -webkit-mask:linear-gradient(#000,#000) center/100% 14px no-repeat;mask:linear-gradient(#000,#000) center/100% 14px no-repeat}
.head button{display:grid;place-items:center;min-width:26px;height:26px;padding:0 6px;border:2px solid #1f2340;border-radius:8px;
  background:#fff;color:#1f2340;font:900 12px/1 inherit;cursor:pointer;transition:transform .3s cubic-bezier(.3,1.6,.5,1)}
.head button:hover{transform:rotate(-8deg) scale(1.06)}
.head button:active{transform:scale(.94)}
.head button:focus-visible{outline:3px solid #3a5bd9;outline-offset:2px}
.head button[hidden]{display:none}
iframe{display:block;width:100%;border:0;background:var(--canvas);color-scheme:normal}
.shell.is-collapsed iframe{display:none}
.shell.is-dragging iframe{pointer-events:none}
@media (prefers-reduced-motion:reduce){.shell{transition:none}.head button:hover{transform:none}}
`;
  const DANGO =
    '<svg width="22" height="22" viewBox="0 0 48 48" aria-hidden="true"><path d="M11.3 37C6.4 37 4 33.7 4 28.7C4 18 13.3 11 24 11C34.7 11 44 18 44 28.7C44 33.7 41.6 37 36.7 37Z" fill="#E89AA8" stroke="#A9506A" stroke-width="2.6" stroke-linejoin="round"/><path d="M13.7 19.6L14.3 27.1M18.7 19.6L19.3 27.1" stroke="#3A2A2E" stroke-width="2.4" stroke-linecap="round"/></svg>';

  const SLIDERS =
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 8h16M4 16h16"/><circle cx="9" cy="8" r="2.6" fill="#ffd34d"/><circle cx="15" cy="16" r="2.6" fill="#ff9ec2"/></svg>';

  function build(initialHash = '') {
    host = document.createElement('div');
    host.hidden = true;
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `<style>${CSS}</style><section class="shell" role="dialog" aria-label="团子陪看">
<header class="head" title="拖动可移动浮窗">${DANGO}<strong>团子陪看</strong><span class="grip" aria-hidden="true"></span>
<button type="button" data-act="dock" title="回到播放器旁">停靠</button>
<button type="button" data-act="settings" aria-label="设置" title="设置">${SLIDERS}</button>
<button type="button" data-act="collapse" aria-label="收起浮窗" title="收起">–</button>
<button type="button" data-act="close" aria-label="关闭浮窗" title="关闭">✕</button></header>
<iframe title="团子陪看浮窗" allow=""></iframe></section>`;
    shell = root.querySelector('.shell');
    head = root.querySelector('.head');
    frame = root.querySelector('iframe');
    dockBtn = root.querySelector('[data-act=dock]');
    frame.src = page + initialHash;
    root.addEventListener('click', (e) => {
      const act = e.target.closest?.('button')?.dataset.act;
      if (act === 'close') api.close();
      if (act === 'collapse') setCollapsed(!collapsed);
      if (act === 'settings') {
        if (collapsed) setCollapsed(false);
        navigate('view=settings');
      }
      if (act === 'dock') {
        pos = null;
        savePos(null);
        place();
      }
    });
    // 宿主上的键盘事件同样不交给播放页（顶栏按钮获得焦点时）。
    for (const type of ['keydown', 'keyup', 'keypress'])
      root.addEventListener(type, (e) => {
        e.stopPropagation();
        if (type === 'keydown' && e.key === 'Escape') api.close();
      });
    drag();
    window.addEventListener('message', received);
    window.addEventListener('resize', schedule, { passive: true });
    window.addEventListener('scroll', schedule, { passive: true, capture: true });
    document.addEventListener('fullscreenchange', () => {
      remounts = 0;
      mount();
      schedule();
    });
    mount();
  }

  // 全屏时挂进全屏元素，否则挂在 <html> 下，避免被页面 body 的样式影响。
  // iframe 用 append 搬动会重新加载，没保存的字就没了，只能用 moveBefore。旧浏览器没有它时
  // 不搬，和原生 <video> 全屏一样先隐藏，退出后原样恢复。
  function mount() {
    const fs = document.fullscreenElement;
    const nativeVideo = fs instanceof HTMLVideoElement;
    const parent = fs && !nativeVideo ? fs : document.documentElement;
    if (!host.isConnected) parent.append(host);
    else if (host.parentNode !== parent && parent.moveBefore) parent.moveBefore(host, null);
    host.hidden = !open;
    watcher.disconnect();
    if (host.parentNode !== document.documentElement)
      watcher.observe(host.parentNode, { childList: true });
    // 全屏盖住浮窗时只藏起来，不用 display: none，否则焦点和光标会丢。
    host.style.visibility = fs && !fs.contains(host) ? 'hidden' : '';
  }

  function playerRect() {
    const known = document.querySelector(
      '#bilibili-player, .bpx-player-container, #playerWrap, .player-wrap, [data-dango-player]',
    );
    let el = known;
    if (!el) {
      const v = [...document.querySelectorAll('video')]
        .filter((x) => x.getBoundingClientRect().width > 200)
        .sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
      el = v?.parentElement;
    }
    const r = el?.getBoundingClientRect();
    return r && r.width > 200 && r.height > 120 ? r : null;
  }

  let raf = 0;
  function schedule() {
    if (!open || raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      place();
    });
  }

  function place() {
    if (!host || !open) return;
    const vw = document.documentElement.clientWidth || innerWidth,
      vh = innerHeight;
    const w = Math.min(WIDTH, vw - EDGE * 2);
    const maxBody = Math.max(160, vh - EDGE * 2 - HEAD - 6);
    const body = Math.min(height, maxBody);
    const total = collapsed ? HEAD + 5 : HEAD + body + 5;
    let x, y, mode;
    const fs = document.fullscreenElement;
    if (pos && !fs) {
      x = pos.x;
      y = pos.y;
      mode = 'free';
    } else {
      const r = fs ? null : playerRect();
      if (r && r.right + GAP + w <= vw - EDGE) {
        x = r.right + GAP;
        y = r.top;
        mode = 'side';
      } else {
        x = vw - w - EDGE - (fs ? 8 : 4);
        y = fs ? EDGE + 8 : vh - total - EDGE - 4;
        mode = 'float';
      }
    }
    x = Math.round(Math.min(Math.max(EDGE, x), vw - w - EDGE));
    y = Math.round(Math.min(Math.max(EDGE, y), vh - total - EDGE));
    shell.style.setProperty('--w', w + 'px');
    // 回退悬浮时少占画面：最多半屏高，内容在浮窗里滚动。
    // Keep the floating editor anchored while the preview and text load.
    // Resizing from the bottom moves the timestamp out from under the pointer.
    const shown =
      mode === 'float' && !fs
        ? Math.min(recordFor ? Math.min(460, maxBody) : body, Math.max(220, vh * 0.55))
        : body;
    frame.style.height = shown + 'px';
    if (mode === 'float' && !fs && !pos) y = Math.max(EDGE, vh - (HEAD + shown + 5) - EDGE - 4);
    host.style.transform = `translate(${x}px, ${y}px)`;
    host.dataset.mode = mode;
    dockBtn.hidden = !pos;
  }

  function drag() {
    let start = null;
    head.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('button')) return;
      const m = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(host.style.transform);
      start = { px: e.clientX, py: e.clientY, x: Number(m?.[1] || 0), y: Number(m?.[2] || 0) };
      head.setPointerCapture(e.pointerId);
      shell.classList.add('is-dragging');
      e.preventDefault();
    });
    head.addEventListener('pointermove', (e) => {
      if (!start) return;
      pos = { x: start.x + e.clientX - start.px, y: start.y + e.clientY - start.py };
      place();
    });
    const end = () => {
      if (!start) return;
      start = null;
      shell.classList.remove('is-dragging');
      if (pos) savePos(pos);
    };
    head.addEventListener('pointerup', end);
    head.addEventListener('pointercancel', end);
    head.addEventListener('dblclick', (e) => {
      if (e.target.closest('button')) return;
      pos = null;
      savePos(null);
      place();
    });
  }

  function setCollapsed(v) {
    collapsed = v;
    shell.classList.toggle('is-collapsed', v);
    const btn = shell.querySelector('[data-act=collapse]');
    btn.textContent = v ? '+' : '–';
    btn.setAttribute('aria-label', v ? '展开浮窗' : '收起浮窗');
    place();
  }

  function received(e) {
    if (
      !frame ||
      e.source !== frame.contentWindow ||
      e.origin !== new URL(base, location.href).origin
    )
      return;
    const m = e.data;
    if (m?.channel !== 'dango-panel') return;
    if (m.type === 'size' && Number.isFinite(m.height)) {
      height = Math.max(120, Math.min(2000, Math.ceil(m.height)));
      place();
    }
    // A new capture may have opened while an older frame's reply was in transit.
    if (m.tick !== frameTick) return;
    if (m.type === 'close') api.close();
    if (m.type === 'stay') navigate(resting);
    if (m.type === 'record-done') {
      if (m.close) hide();
      finishRecord();
    }
  }

  /** 关闭和设置会换掉浮窗地址。用户取消时要回到之前的地址，等着写的新截图记在里面。 */
  function remember(hash) {
    if (hash.startsWith('view=')) return;
    const params = new URLSearchParams(hash);
    params.delete('limit');
    resting = params.toString();
  }
  function navigate(hash) {
    remember(hash);
    // 只改 hash，不会重新加载浮窗；加计数让同一条记录也能再次触发。
    frame.src = page + (hash ? '#' + hash + '&t=' + ++frameTick : '#t=' + ++frameTick);
  }
  function finishRecord() {
    const id = recordFor;
    recordFor = null;
    place();
    if (id) onRecordClose?.(id);
  }
  function hide() {
    open = false;
    host.hidden = true;
  }

  const api = {
    open() {
      if (!host) build();
      open = true;
      if (collapsed) setCollapsed(false);
      mount();
      place();
    },
    close() {
      if (!open) return;
      if (!recordFor) return hide();
      // Keep the editor visible and playback-end sync deferred until the panel
      // acknowledges a successful save. Failure leaves the draft available.
      if (collapsed) setCollapsed(false);
      navigate('view=close');
    },
    /** 非专注模式记下一条后调用：打开浮窗并显示这条记录，可改时间、写随想。 */
    record(batchId, rowId, limit) {
      const hash =
        'record=' +
        encodeURIComponent(batchId) +
        ':' +
        encodeURIComponent(rowId) +
        (limit ? '&limit=' + limit : '');
      recordFor = batchId;
      if (!host) {
        remember(hash);
        build('#' + hash);
      } else navigate(hash);
      api.open();
    },
    limit(mode) {
      if (!host) build('#limit=' + mode);
      else {
        const current = new URLSearchParams(new URL(frame.src).hash.slice(1));
        current.set('limit', mode);
        current.delete('t');
        navigate(current.toString());
      }
      api.open();
    },
    /** 批次已封存（同步了）时收起对应的记录窗。 */
    sealed(batchId) {
      if (recordFor === batchId) {
        recordFor = null;
        if (open) navigate('');
      }
    },
    isRecording(batchId) {
      return open && recordFor === batchId;
    },
    set onRecordClose(fn) {
      onRecordClose = fn;
    },
  };
  globalThis.dangoDock = api;

  if (globalThis.chrome?.runtime?.onMessage)
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg?.type === 'dock') api.open();
    });
})();
