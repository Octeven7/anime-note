(() => {
  if (globalThis.dangoRecorder) return;
  globalThis.dangoRecorder = true;
  let batch, identity, editor, player, deferredEdit, finishedBatch;
  const pendingEditors = [];
  const endedInline = new Set();
  const videos = () =>
    [...document.querySelectorAll('video')]
      .filter((v) => v.videoWidth && v.getBoundingClientRect().width > 0)
      .sort(
        (a, b) =>
          Number(a.paused) - Number(b.paused) ||
          b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight,
      );
  const ready = () => {
    void chrome.runtime.sendMessage({ type: 'playing' }).catch(() => {});
  };
  document.addEventListener(
    'playing',
    (e) => {
      if (e.target instanceof HTMLVideoElement) ready();
    },
    true,
  );
  document.addEventListener(
    'loadeddata',
    (e) => {
      if (e.target instanceof HTMLVideoElement) ready();
    },
    true,
  );
  if (videos().length) ready();
  function info() {
    const bilibili =
      location.hostname === 'www.bilibili.com' && /^\/bangumi\/play\/ep\d+/.test(location.pathname);
    const biliVideo =
      location.hostname === 'www.bilibili.com' &&
      /^\/(?:[\w-]+\/)?video\/BV[\w]+/i.test(location.pathname);
    const item = biliVideo ? document.querySelector('.video-pod__item.active') : null;
    const selected =
      item?.querySelector('.title')?.textContent?.trim() ||
      document
        .querySelector(
          '[aria-current="episode"],[aria-current="true"][data-episode], [data-episode][aria-selected="true"], [data-episode-list] [aria-selected="true"], [data-episode-list] [aria-current="true"]',
        )
        ?.textContent?.trim();
    const heading = document.querySelector('h1')?.textContent?.trim() || document.title;
    const episodes = [];
    for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        if (script.textContent.length > 200000) continue;
        const json = JSON.parse(script.textContent);
        for (const item of [].concat(json?.['@graph'] || json)) {
          if (item?.['@type'] === 'TVEpisode') episodes.push(item);
        }
      } catch {}
    }
    const structured =
      episodes.find((item) => item.url === location.href) ||
      (episodes.length === 1 ? episodes[0] : null);
    const raw = [heading, selected].filter(Boolean).join(' ');
    const parsed = parseTitle(heading);
    if (selected) {
      const active = parsePlaylistEntry(selected);
      if (active.episode) parsed.episode = active.episode;
      if (active.season) parsed.season = active.season;
      if (
        item &&
        active.episode &&
        active.title &&
        !/^\d+(?:\.\d+)?$/.test(active.title) &&
        !/^(?:第)?[一二三四五六七八九十\d]+季\s*\d+$/u.test(selected.normalize('NFKC')) &&
        parseTitle(heading).episode
      )
        parsed.title = active.title;
    } else if (biliVideo && new URLSearchParams(location.search).has('p') && parsed.total) {
      parsed.episode = '';
    }
    parsed.raw = raw.slice(0, 300);
    if (typeof structured?.partOfSeries?.name === 'string')
      parsed.title = structured.partOfSeries.name.slice(0, 100);
    if (!parsed.episode && structured?.episodeNumber != null)
      parsed.episode = String(structured.episodeNumber);
    if (!parsed.season && structured?.partOfSeason?.seasonNumber != null)
      parsed.season = String(structured.partOfSeason.seasonNumber);
    const part = biliVideo
      ? item?.dataset.key || new URLSearchParams(location.search).get('p') || '1'
      : '';
    const key =
      bilibili || biliVideo ? location.origin + location.pathname + (part ? '#' + part : '') : '';
    return { ...parsed, key, selected: part ? part + ':' + (selected || '') : selected };
  }
  function jpeg(v, quality) {
    try {
      if (v.mediaKeys || !v.videoWidth || !v.videoHeight) return '';
      const hd = quality === 1080;
      const landscape = v.videoWidth >= v.videoHeight;
      const long = hd ? 1920 : 1280;
      const short = hd ? 1080 : 720;
      const scale = Math.min(
        1,
        (landscape ? long : short) / v.videoWidth,
        (landscape ? short : long) / v.videoHeight,
      );
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(v.videoWidth * scale));
      c.height = Math.max(1, Math.round(v.videoHeight * scale));
      const ctx = c.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(v, 0, 0, c.width, c.height);
      // Re-encode the same frame for busy scenes without seeking or changing dimensions.
      for (const q of [hd ? 0.92 : 0.88, 0.82, 0.68, 0.5, 0.3, 0.15]) {
        const data = c.toDataURL('image/jpeg', q);
        if (data.startsWith('data:image/jpeg;base64,') && data.length <= 512000) return data;
      }
      return '';
    } catch {
      return '';
    }
  }
  const nativeFullscreen = () => document.fullscreenElement instanceof HTMLVideoElement;
  document.addEventListener('fullscreenchange', () => {
    if (nativeFullscreen() || !deferredEdit) return;
    const { row, id, limit } = deferredEdit;
    deferredEdit = undefined;
    edit(row, id, limit);
  });
  function notice(text) {
    if (nativeFullscreen()) return;
    const el = document.createElement('div');
    el.setAttribute('role', 'status');
    el.textContent = text;
    el.style.cssText =
      'position:fixed;bottom:24px;right:24px;background:#302925;color:white;padding:12px;z-index:2147483647';
    (document.fullscreenElement || document.body).append(el);
    setTimeout(() => el.remove(), 2500);
  }
  // 非专注模式的记录窗统一用播放页浮窗（dock.js + panel.html），旧的内联记录窗只在浮窗缺失时兜底。
  if (globalThis.dangoDock)
    globalThis.dangoDock.onRecordClose = (id) => {
      if (finishedBatch === id) {
        finishedBatch = undefined;
        void chrome.runtime.sendMessage({ type: 'finish', id }).catch(() => {});
      }
    };
  function edit(row, id, limit) {
    if (nativeFullscreen()) {
      deferredEdit = { row, id, limit };
      return;
    }
    if (globalThis.dangoDock) {
      globalThis.dangoDock.record(id, row.id, limit);
      return;
    }
    // The new frame is already in local storage. Don't discard the previous
    // editor if its write fails, or let playback end seal the next frame.
    if (editor?.host.isConnected) {
      pendingEditors.push({ row, id, limit });
      void editor.save();
      return;
    }
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;bottom:24px;right:24px;z-index:2147483647';
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML =
      '<style>form{display:grid;gap:8px;background:#fff8ee;color:#33251f;padding:16px;border-radius:12px;width:240px;font:14px system-ui}input,textarea,button{font:inherit}textarea{height:65px}</style><form><strong>团子陪看 · 已记录</strong><label>播放秒数 <input type="number" min="0" max="359999" required></label><textarea maxlength="1000" placeholder="记下此刻的想法"></textarea><button>保存修改</button><button type="button">关闭</button></form>';
    (document.fullscreenElement || document.body).append(host);
    const input = root.querySelector('input'),
      note = root.querySelector('textarea');
    const error = document.createElement('span');
    error.setAttribute('role', 'alert');
    error.hidden = true;
    root.querySelector('form').append(error);
    if (!row.image) root.querySelector('strong').textContent = '已记下时间点 · 此画面无法截图';
    else {
      const preview = document.createElement('img');
      preview.src = row.image;
      preview.alt = '刚记录的画面';
      preview.style.cssText = 'width:100%;max-height:120px;object-fit:contain';
      root.querySelector('strong').after(preview);
    }
    for (const type of ['keydown', 'keypress', 'keyup'])
      root.addEventListener(type, (e) => {
        e.stopPropagation();
        if (type === 'keydown' && e.key === 'Escape' && !e.isComposing && e.keyCode !== 229) {
          e.preventDefault();
          void save();
        }
      });
    input.value = row.seconds;
    note.value = row.text || '';
    editor = { id, host, save };
    note.focus();
    let writing = false;
    async function save() {
      if (writing || editor?.host !== host) return;
      writing = true;
      error.hidden = true;
      try {
        while (editor?.host === host) {
          if (!input.reportValidity()) return;
          const seconds = input.valueAsNumber;
          const text = note.value;
          if (seconds !== row.seconds || text !== row.text) {
            const reply = await chrome.runtime.sendMessage({
              type: 'edit',
              id,
              mark: row.id,
              seconds,
              text,
            });
            if (!reply?.ok) throw Error(reply?.error || '无法写入本机');
            if (editor?.host !== host) return;
            Object.assign(row, { seconds, text });
            if (seconds !== input.valueAsNumber || text !== note.value) continue;
          }
          advanceEditor();
          if (
            !pendingEditors.some((item) => item.id === id) &&
            editor?.id !== id &&
            deferredEdit?.id !== id &&
            endedInline.delete(id)
          )
            void chrome.runtime.sendMessage({ type: 'finish', id }).catch(() => {});
          return;
        }
      } catch (e) {
        error.textContent = (e.message || '保存失败') + '，请重试保存';
        error.hidden = false;
      } finally {
        writing = false;
      }
    }
    root.querySelector('[type=button]').onclick = save;
    root.querySelector('form').onsubmit = (e) => {
      e.preventDefault();
      void save();
    };
  }
  function advanceEditor() {
    editor.host.remove();
    editor = undefined;
    const next = pendingEditors.shift();
    if (next) edit(next.row, next.id, next.limit);
  }
  async function videoFingerprint(video, meta) {
    const identity = JSON.stringify([video.currentSrc, meta.selected, meta.raw]);
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity));
    return Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join('');
  }
  async function mark(quality) {
    const v = videos()[0];
    if (!v || !Number.isFinite(v.currentTime)) throw Error('当前页未找到可读取的视频');
    const meta = info(),
      key = JSON.stringify([location.href, v.currentSrc, meta.selected, meta.raw]);
    if (!batch || player !== v || identity !== key) {
      batch = crypto.randomUUID();
      identity = key;
      player = v;
    }
    const id = batch,
      row = {
        id: crypto.randomUUID(),
        seconds: Math.floor(v.currentTime),
        text: '',
        image: jpeg(v, quality),
      };
    const playback = await videoFingerprint(v, meta);
    const result = await chrome.runtime.sendMessage({ type: 'add', id, meta, row, playback });
    if (result?.limit === 'blocked') {
      globalThis.dangoDock?.limit('blocked');
      return;
    }
    if (result?.sealed) {
      batch = undefined;
      return mark(quality);
    }
    if (!result?.ok) throw Error(result?.error || '保存失败');
    if (result.imageDropped) {
      row.image = '';
      notice('扩展存储空间不足，已保留时间点，可继续记随想');
    }
    if (!result.focus) edit(row, id, result.limit);
    else {
      const stamp = Math.floor(row.seconds / 60) + ':' + String(row.seconds % 60).padStart(2, '0');
      notice('已记 ' + stamp + (row.image ? '' : ' · 仅时间点'));
      if (result.limit) globalThis.dangoDock?.limit(result.limit);
    }
  }
  chrome.runtime.onMessage.addListener((msg, _s, respond) => {
    if (['sealed', 'deleted'].includes(msg.type)) {
      if (msg.id === batch) batch = undefined;
      endedInline.delete(msg.id);
      for (let i = pendingEditors.length - 1; i >= 0; i--)
        if (pendingEditors[i].id === msg.id) pendingEditors.splice(i, 1);
      if (editor?.id === msg.id) advanceEditor();
      globalThis.dangoDock?.sealed(msg.id);
      if (deferredEdit?.id === msg.id) deferredEdit = undefined;
    }
    if (msg.type === 'inspect') {
      const video = videos()[0];
      if (!video) {
        respond({ detected: false, parsed: null });
        return;
      }
      const parsed = info();
      // 播完，或暂停在离片尾 90 秒内：弹窗据此把主按钮换成「同步到手记」。
      const left = video.duration - video.currentTime;
      const ended = video.ended || (video.paused && Number.isFinite(left) && left < 90);
      void videoFingerprint(video, parsed).then(
        (playback) => respond({ detected: true, parsed, playback, ended }),
        () => respond({ detected: true, parsed, ended }),
      );
      return true;
    }
    if (msg.type === 'mark') {
      mark(msg.quality).then(
        () => respond({ ok: true }),
        (e) => {
          notice(e.message);
          respond({ error: e.message });
        },
      );
      return true;
    }
  });
  document.addEventListener(
    'ended',
    (e) => {
      if (batch && e.target === player) {
        const id = batch;
        batch = undefined;
        if (
          editor?.id === id ||
          pendingEditors.some((item) => item.id === id) ||
          (deferredEdit?.id === id && !globalThis.dangoDock)
        )
          endedInline.add(id);
        else if (deferredEdit?.id === id || globalThis.dangoDock?.isRecording(id))
          finishedBatch = id;
        else void chrome.runtime.sendMessage({ type: 'finish', id }).catch(() => {});
      }
    },
    true,
  );
})();
