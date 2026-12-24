// 浏览器预览用的模拟宿主：代替 App.cs 回应 WebView 消息。只在 desktop/dev/preview.mjs 生成的预览里加载。
(() => {
  const params = new URLSearchParams(location.search);
  const listeners = [];
  const state = {
    running: params.get('state') !== 'off',
    playing: !['off', 'idle'].includes(params.get('state')),
    shortcut: 'Alt+Shift+D',
    pinned: false,
    seconds: 192,
    noImage: params.get('noimage') === '1',
  };
  const name = '[Dango] Sousou no Frieren - 07 [1080p].mkv';
  const playback = 'mock-playback-07';
  const reply = (data) =>
    setTimeout(() => listeners.forEach((fn) => fn({ data: structuredClone(data) })), 30);
  const log = (...a) => console.log('[mock-host]', ...a);

  const subjects = [
    {
      id: 'subject_0a1b2c3d-0001',
      bangumi_id: 400602,
      name: '葬送のフリーレン',
      name_cn: '葬送的芙莉莲',
      air_date: '2023-09-29',
      eps: 28,
    },
    {
      id: 'subject_0a1b2c3d-0002',
      name: '葬送のフリーレン 第2期',
      name_cn: '葬送的芙莉莲 第二季',
      air_date: '2026-01-16',
      eps: 10,
    },
  ];
  function catalog(url) {
    const u = new URL(url);
    const m = u.pathname.match(/^\/api\/catalog\/(subject_[a-f0-9-]+)$/);
    if (m) {
      const s = subjects.find((x) => x.id === m[1]);
      const episodes = Array.from({ length: s?.eps || 0 }, (_, i) => ({
        id: 'bgm-episode-' + (900000 + i + 1),
        type: 0,
        sort: i + 1,
        name_cn: '',
        name: '',
        airdate: '',
        watched: s === subjects[0] && i < 6,
      }));
      return { episodes };
    }
    const q = (u.searchParams.get('q') || '').trim();
    return {
      items: subjects.filter((s) => (s.name_cn + s.name).includes(q) || q.includes('Frieren')),
    };
  }
  function frame(sec) {
    if (state.noImage) return '';
    const c = document.createElement('canvas');
    c.width = 320;
    c.height = 180;
    const g = c.getContext('2d');
    const hue = (sec * 7) % 360;
    const grad = g.createLinearGradient(0, 0, 320, 180);
    grad.addColorStop(0, `hsl(${hue} 70% 70%)`);
    grad.addColorStop(1, `hsl(${(hue + 60) % 360} 55% 40%)`);
    g.fillStyle = grad;
    g.fillRect(0, 0, 320, 180);
    g.fillStyle = '#fffbea';
    g.beginPath();
    g.arc(250, 50, 22, 0, 7);
    g.fill();
    return c.toDataURL('image/jpeg', 0.7);
  }
  function player() {
    reply({
      type: 'player',
      running: state.running,
      name: state.playing ? name : null,
      playback: state.playing ? playback : null,
      shortcut: state.shortcut,
    });
  }
  const host = {
    postMessage(m) {
      switch (m.type) {
        case 'open':
          reply({ type: 'opened', id: m.id });
          break;
        case 'device': {
          const account = 'local';
          const result =
            m.action === 'upload'
              ? { account, noteId: 'note_abc', subjectId: JSON.parse(m.body).batch.subjectId }
              : m.action === 'status'
                ? {
                    account,
                    items: JSON.parse(m.body).items.map((item) => ({ ...item, saved: false })),
                  }
                : { connected: true, name: '预览', account };
          reply({ type: 'deviceReply', id: m.id, status: 200, body: JSON.stringify(result) });
          break;
        }
        case 'ready':
          reply({ type: 'bound', mods: m.mods, code: m.code, shortcut: state.shortcut });
          player();
          if (params.get('err'))
            reply({
              type: 'error',
              error: '快捷键被占用，请换一组',
              kind: params.get('err') === 'hotkey' ? undefined : params.get('err'),
            });
          break;
        case 'capture':
          state.seconds += 137;
          reply({
            type: 'capture',
            playback,
            name,
            seconds: state.seconds,
            image: frame(state.seconds),
          });
          break;
        case 'catalog':
          reply({ type: 'catalog', id: m.id, status: 200, body: JSON.stringify(catalog(m.url)) });
          break;
        case 'pin':
          state.pinned = 'value' in m ? m.value : !state.pinned;
          reply({ type: 'pin', value: state.pinned });
          break;
        case 'bind':
          if (m.code === 81) reply({ type: 'error', error: '快捷键被占用，请换一组' });
          else {
            state.shortcut =
              ['Alt', 'Ctrl', 'Shift'].filter((_, i) => m.mods & (1 << i)).join('+') +
              '+' +
              String.fromCharCode(m.code);
            reply({ type: 'bound', mods: m.mods, code: m.code, shortcut: state.shortcut });
          }
          break;
        case 'mode': {
          const root = document.documentElement.style;
          if (m.mode === 'mini')
            Object.assign(root, { width: m.width + 'px', height: m.height + 'px' });
          else Object.assign(root, { width: '', height: '' });
          log('mode', m.mode, m.width, m.height);
          break;
        }
        default:
          log(m.type, m.url || '');
      }
    },
    addEventListener(type, fn) {
      if (type === 'message') listeners.push(fn);
    },
  };
  window.chrome = { webview: host };
  window.mockHost = {
    hotkey: () => host.postMessage({ type: 'capture' }),
    stop() {
      state.playing = false;
      player();
    },
    play() {
      state.running = state.playing = true;
      player();
    },
    ended() {
      reply({ type: 'ended', previous: playback });
      state.playing = false;
      player();
    },
  };
})();
