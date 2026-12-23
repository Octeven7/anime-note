import { useEffect, useRef, useState } from 'react';
import './companion.css';
import companionManifest from '../companion/manifest.json';
import { Button } from './components/ui/button';
import { api, ApiError, UPLOAD_TIMEOUT_MS, useRemote } from './lib/api';
import { useAccount, usePersonalScope } from './components/Account';
import { DangoLogo } from './components/Brand';
import CompanionGuide from './CompanionGuide';
import type { Note, Page, Subject } from './types';

export const companionDownload = `${import.meta.env.BASE_URL}dango-companion-${companionManifest.version}.zip`;

type Batch = {
  id: string;
  binding?: Binding & { account?: string };
  owner?: string;
  receipt?: { account?: string };
  meta: { raw: string; title: string; season: string; episode: string; key: string };
  rows: { seconds: number; text: string; image: string; id: string }[];
};
type Binding = { subjectId: string; episodeId: string };

// Older extension versions can return a batch before checking the active account.
function matchesAccount(batch: Batch, account: string) {
  return [batch.owner, batch.binding?.account, batch.receipt?.account].every(
    (owner) => !owner || owner === account,
  );
}

function CompanionAccount() {
  const account = useAccount();
  if (!account.user) return null;
  return (
    <p>
      当前账号 {account.user.displayName}{' '}
      <a href="#/settings/account" target="_blank" rel="noreferrer">
        切换账号
      </a>
    </p>
  );
}

// The desktop host opens target=_blank in its only site window. Preserve the
// batch or note route through login, without permitting arbitrary redirects.
export function companionReturnPath(query: string) {
  const pair = new URLSearchParams(query).get('desktopPair');
  if (pair && /^[a-f0-9]{64}$/.test(pair)) return '/desktop?pair=' + pair;
  const route = new URLSearchParams(query).get('companionReturn') || '';
  return /^\/subject\/subject_[a-f0-9-]+\?(?:watchBatch=[a-f0-9-]{36}|note=note_[a-f0-9-]+)$/.test(
    route,
  )
    ? route
    : null;
}
function CompanionLogin() {
  const desktop = !!(window as Window & { chrome?: { webview?: unknown } }).chrome?.webview;
  if (desktop)
    return (
      <p>
        请在此窗口
        <a href={'#/login?companionReturn=' + encodeURIComponent(location.hash.slice(1))}>
          登录原账号
        </a>
        ，登录成功后将自动返回并继续处理这批记录。
      </p>
    );
  return (
    <p>
      请在新标签页
      <a href="#/login" target="_blank" rel="noreferrer">
        登录原账号
      </a>
      ，然后回到此页。
    </p>
  );
}

// Only the exact Note returned by a successful import can reuse these JPEGs.
// Reopening a note, switching accounts or a legacy ID mismatch uses the server.
type Capture = { time: string; image: string; sceneId?: string };
const imported = new WeakMap<Note, { account: string | null; images: Capture[] }>();
function retainImport(note: Note, batch: Batch, account: string | null) {
  if (!note.companion || note.published || !batch.rows.length) return;
  const scenes = note.draft.scenes;
  if (
    scenes.length !== batch.rows.length ||
    scenes.some((s, i) => s.sceneId !== 'capture-' + batch.id.toLowerCase() + '-' + i)
  )
    return;
  const images = batch.rows.flatMap(({ image }, i) =>
    image?.startsWith('data:image/jpeg;base64,')
      ? [{ image, time: scenes[i].time, sceneId: scenes[i].sceneId }]
      : [],
  );
  if (!images.length) return;
  imported.set(note, { account, images });
  rememberImages(account, note.id, images);
}

// Screenshots of a note never change after import, but each read is one large
// uncached response. Keep the last few in memory for this page only.
const recentImages = new Map<string, Capture[]>();
export function rememberImages(accountId: string | null, noteId: string, images: Capture[]) {
  const key = (accountId || 'local') + ':' + noteId;
  recentImages.delete(key);
  recentImages.set(key, images);
  if (recentImages.size > 4) recentImages.delete(recentImages.keys().next().value!);
}
export function recallImages(accountId: string | null, noteId: string) {
  return recentImages.get((accountId || 'local') + ':' + noteId);
}

export function CompanionPrepare({
  episodeId,
  subjectId,
  title,
  episodeLabel,
}: {
  episodeId: string;
  subjectId: string;
  title: string;
  episodeLabel: string;
}) {
  const account = useAccount(),
    [status, setStatus] = useState('');
  const [installed, setInstalled] = useState(
    document.documentElement.dataset.dangoCompanion === 'installed',
  );
  useEffect(() => {
    const observer = new MutationObserver(() =>
      setInstalled(document.documentElement.dataset.dangoCompanion === 'installed'),
    );
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-dango-companion'],
    });
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const received = (e: MessageEvent) => {
      if (
        e.source === window &&
        e.origin === location.origin &&
        e.data?.channel === 'dango-response' &&
        e.data.type === 'prepare'
      )
        setStatus(e.data.ok ? '已选好这一集，到播放页打开团子陪看即可' : e.data.error);
    };
    window.addEventListener('message', received);
    return () => window.removeEventListener('message', received);
  }, []);
  // 提示只在点击后短暂出现，不常驻占位。
  useEffect(() => {
    if (!status) return;
    const t = window.setTimeout(() => setStatus(''), 4000);
    return () => window.clearTimeout(t);
  }, [status]);
  if (!installed) return null;
  return (
    <div className="companion-entry">
      <Button
        variant="outline"
        className="companion-entry-button"
        type="button"
        onClick={() => {
          setStatus('正在连接团子陪看…');
          window.postMessage(
            {
              channel: 'dango-request',
              type: 'prepare',
              binding: {
                subjectId,
                episodeId,
                title,
                episodeLabel,
                label: title + ' · ' + episodeLabel,
                account: account.accountId || 'local',
              },
            },
            location.origin,
          );
        }}
      >
        <DangoLogo size={20} />
        陪看
      </Button>
      <span role="status" className={'companion-entry-tip' + (status ? ' is-shown' : '')}>
        {status}
      </span>
    </div>
  );
}

export function CompanionImport({
  id,
  subjectId,
  onEdit,
}: {
  id: string;
  subjectId: string;
  onEdit: (note: Note) => void;
}) {
  const account = useAccount();
  const [message, setMessage] = useState('');
  const [uploading, setUploading] = useState<Batch['rows']>([]);
  const [retry, setRetry] = useState(0);
  const edit = useRef(onEdit);
  edit.current = onEdit;
  useEffect(() => {
    if (!account.canPersonal) return;
    const controller = new AbortController();
    let writing = false;
    let synced: Note | undefined;
    function receive(e: MessageEvent) {
      const m = e.data;
      if (
        e.source !== window ||
        e.origin !== location.origin ||
        m?.channel !== 'dango-response' ||
        m.id !== id
      )
        return;
      if (m.type === 'ack' && synced) {
        if (!m.ok) {
          setMessage('主站已收到记录，但陪看未确认回执。请先核对手记，再从待同步重新打开。');
          return;
        }
        const target = '#/subject/' + synced.subjectId + '?note=' + synced.id;
        if (synced.subjectId === subjectId) history.replaceState(history.state, '', target);
        else location.replace(target);
        return;
      }
      if (m.type !== 'read' || writing) return;
      clearTimeout(waitingForClient);
      const batch = m.batch as Batch | undefined;
      if (!batch?.binding || batch.binding.subjectId !== subjectId) {
        setMessage(m.error || '无法读取对应单集，请从团子陪看重新打开。');
        return;
      }
      if (!matchesAccount(batch, account.accountId || 'local')) {
        setMessage('请切回选定本集时使用的账号。');
        return;
      }
      writing = true;
      const shots = batch.rows.filter((r) => r.image);
      setUploading(shots);
      if (shots.length) {
        const mb = shots.reduce((n, r) => n + r.image.length, 0) / 1048576;
        setMessage(
          `正在上传 ${shots.length} 张截图（${mb.toFixed(1)} MB），网络较慢时需要一两分钟，请不要关闭窗口…`,
        );
      }
      void api<Note>('/api/me/companion', {
        method: 'POST',
        timeoutMs: UPLOAD_TIMEOUT_MS,
        accountId: account.accountId,
        signal: controller.signal,
        body: { id, rows: batch.rows, subjectId, episodeId: batch.binding.episodeId },
      })
        .then((note) => {
          if (controller.signal.aborted) return;
          synced = note;
          retainImport(note, batch, account.accountId);
          setMessage('');
          setUploading([]);
          window.postMessage(
            {
              channel: 'dango-request',
              type: 'ack',
              id,
              noteId: note.id,
              subjectId: note.subjectId,
              account: account.accountId || 'local',
              saved: !!note.published,
            },
            location.origin,
          );
          edit.current(note);
        })
        .catch((e) => {
          if (!controller.signal.aborted) setMessage(e.message);
        });
    }
    setUploading([]);
    setMessage('正在同步团子陪看私密草稿…');
    const waitingForClient = window.setTimeout(() => {
      setMessage('未收到陪看客户端或插件的响应，请回到原来的陪看窗口，从待同步重新打开。');
    }, 16000);
    window.addEventListener('message', receive);
    window.postMessage(
      { channel: 'dango-request', type: 'read', id, account: account.accountId || 'local' },
      location.origin,
    );
    return () => {
      clearTimeout(waitingForClient);
      controller.abort();
      window.removeEventListener('message', receive);
    };
  }, [id, subjectId, account.canPersonal, account.accountId, retry]);
  if (account.status === 'checking') return null;
  if (!account.canPersonal) return <CompanionLogin />;
  return message ? (
    <div className="companion-upload">
      <CompanionAccount />
      <p role="status">
        {message}{' '}
        <button type="button" onClick={() => setRetry((n) => n + 1)}>
          重试
        </button>
      </p>
      {uploading.length > 0 && (
        <ul aria-label="正在上传的截图">
          {uploading.map((row) => (
            <li key={row.id}>
              <img src={row.image} alt={row.text || '待上传的截图'} />
            </li>
          ))}
        </ul>
      )}
    </div>
  ) : null;
}

// Fetch while the editor loads the catalog. Only the same note object and account can reuse it.
const prefetch = new WeakMap<
  Note,
  { account: string | null; request: Promise<Capture[] | null> }
>();
export function CompanionReturn({
  id,
  onEdit,
  subjectId,
}: {
  id: string;
  onEdit: (n: Note) => void;
  subjectId?: string;
}) {
  const account = useAccount();
  const scope = usePersonalScope();
  const state = useRemote<Note>(
    id,
    async (signal, ctx) => {
      try {
        return await api('/api/me/notes/' + id, { signal, accountId: ctx.accountId });
      } catch (error) {
        if (!signal.aborted && error instanceof ApiError && error.status === 404) {
          window.postMessage(
            {
              channel: 'dango-request',
              type: 'noteMissing',
              noteId: id,
              account: ctx.accountId || 'local',
            },
            location.origin,
          );
          throw new Error('这篇手记可能已删除，或属于其他账号。请从「我的笔记」重新打开。');
        }
        throw error;
      }
    },
    scope,
  );
  useEffect(() => {
    if (!state.data || (subjectId && state.data.subjectId !== subjectId)) return;
    if (state.data.companion && state.data.published)
      window.postMessage(
        {
          channel: 'dango-request',
          type: 'noteSaved',
          noteId: id,
          account: account.accountId || 'local',
        },
        location.origin,
      );
    const note = state.data;
    const accountId = account.accountId;
    if (note.companion && !recallImages(accountId, id) && !prefetch.has(note)) {
      const request = api<Capture[]>('/api/me/companion/' + id + '/images', { accountId }).catch(
        () => null,
      );
      prefetch.set(note, { account: accountId, request });
    }
    onEdit(note);
  }, [state.data, subjectId, id, account.accountId]);
  if (subjectId) {
    if (account.status === 'ready' && !account.canPersonal) return <CompanionLogin />;
    return state.error ? (
      <p role="alert">
        {state.error} <a href="#/notes">我的笔记</a>
      </p>
    ) : null;
  }
  return (
    <section className="page-shell">
      <h1>团子陪看</h1>
      {state.data ? (
        <button onClick={() => onEdit(state.data!)}>打开本集手记</button>
      ) : (
        <p>{state.error || '正在读取本集手记，请确认已登录原账号。'}</p>
      )}
    </section>
  );
}

export function useCompanionImages(note?: Note) {
  const scope = usePersonalScope();
  const id = note?.companion ? note.id : undefined;
  const local = note && imported.get(note);
  const preview =
    local && scope.enabled && local.account === scope.accountId
      ? local.images
      : id && scope.enabled
        ? recallImages(scope.accountId, id)
        : null;
  const remote = useRemote<Capture[]>(
    id || '',
    async (signal, ctx) => {
      const entry = note && prefetch.get(note);
      const initial = entry?.account === ctx.accountId ? await entry?.request : null;
      const images =
        initial ??
        (await api<Capture[]>('/api/me/companion/' + id + '/images', {
          signal,
          accountId: ctx.accountId,
        }));
      if (id) rememberImages(ctx.accountId, id, images);
      return images;
    },
    { ...scope, enabled: !!id && scope.enabled && !preview },
  );
  return preview ? { ...remote, data: preview, error: '', loading: false } : remote;
}

export default function Companion({ id, onEdit }: { id: string; onEdit: (note: Note) => void }) {
  const account = useAccount();
  const [batch, setBatch] = useState<Batch>(),
    [query, setQuery] = useState(''),
    [subject, setSubject] = useState(''),
    [episode, setEpisode] = useState('');
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [saved, setSaved] = useState<Note>();
  const running = useRef(false),
    mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const catalog = useRemote<Page<Subject>>(
    query,
    (signal) => api('/api/catalog?limit=10&q=' + encodeURIComponent(query), { signal }),
    { accountId: null, generation: 0, enabled: !!query },
  );
  const detail = useRemote<Subject>(
    subject,
    (signal) => api('/api/catalog/' + subject, { signal }),
    { accountId: null, generation: 0, enabled: !!subject },
  );
  const personal = usePersonalScope();
  const shelf = useRemote<Page<Subject>>(
    'companion-shelf',
    (signal, ctx) => api('/api/me/collections?limit=50', { signal, accountId: ctx.accountId }),
    personal,
  );
  useEffect(() => {
    if (!id || !account.canPersonal) return;
    function receive(e: MessageEvent) {
      const m = e.data;
      if (
        e.source !== window ||
        e.origin !== location.origin ||
        m?.channel !== 'dango-response' ||
        m.id !== id ||
        m.type !== 'read'
      )
        return;
      if (m.batch) {
        if (!matchesAccount(m.batch, account.accountId || 'local')) {
          setError('请切回这批记录原来的账号，刷新后重试。');
          return;
        }
        setBatch(m.batch);
        setQuery(m.batch.meta.title);
        setError('');
      } else setError(m.error || '读取记录失败，请从插件重新打开');
    }
    window.addEventListener('message', receive);
    window.postMessage(
      {
        channel: 'dango-request',
        id,
        type: 'read',
        account: account.accountId || 'local',
      },
      location.origin,
    );
    return () => window.removeEventListener('message', receive);
  }, [id, account.canPersonal, account.accountId]);
  const accountKey = account.accountId || 'local';
  const bindingKey = batch?.meta.key ? 'dango-companion:' + accountKey + ':' + batch.meta.key : '';
  async function sync(binding: Binding) {
    if (!batch || running.current || !account.canPersonal) return;
    if (!matchesAccount(batch, accountKey)) {
      setError('请切回选定本集时使用的账号。');
      return;
    }
    running.current = true;
    setBusy(true);
    setError('');
    try {
      const note = await api<Note>('/api/me/companion', {
        method: 'POST',
        timeoutMs: UPLOAD_TIMEOUT_MS,
        accountId: account.accountId,
        body: { id, rows: batch.rows, ...binding },
      });
      if (!mounted.current) return;
      retainImport(note, batch, account.accountId);
      setSaved(note);
      try {
        if (bindingKey) localStorage.setItem(bindingKey, JSON.stringify(binding));
      } catch {}
      window.postMessage(
        {
          channel: 'dango-request',
          type: 'ack',
          id,
          noteId: note.id,
          subjectId: note.subjectId,
          account: account.accountId || 'local',
          saved: !!note.published,
        },
        location.origin,
      );
      onEdit(note);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  useEffect(() => {
    if (!account.canPersonal || !batch) return;
    if (batch.binding?.account === accountKey) {
      void sync({ subjectId: batch.binding.subjectId, episodeId: batch.binding.episodeId });
      return;
    }
    if (!bindingKey) return;
    try {
      const known = JSON.parse(localStorage.getItem(bindingKey) || 'null');
      if (known?.subjectId && known.episodeId) void sync(known);
    } catch {}
  }, [batch, bindingKey, account.canPersonal]);
  useEffect(() => {
    const expected = batch?.meta.episode;
    if (!expected || !/^\d+(?:\.\d+)?$/.test(expected) || detail.data?.id !== subject) return;
    const matches = detail.data?.episodes?.filter(
      (ep) => ep.type === 0 && ep.sort === Number(expected),
    );
    if (matches?.length === 1) setEpisode(matches[0].id);
  }, [detail.data, batch, subject]);
  const candidates = query ? catalog.data?.items : shelf.data?.items;
  if (!id)
    return <CompanionGuide download={companionDownload} version={companionManifest.version} />;
  return (
    <section className="page-shell companion-page">
      <h1>团子陪看</h1>
      {account.status === 'checking' ? (
        <p role="status">正在确认登录状态…</p>
      ) : !account.canPersonal ? (
        <CompanionLogin />
      ) : saved ? (
        <>
          <p>本集草稿已同步</p>
          <button onClick={() => onEdit(saved)}>打开本集手记</button>
        </>
      ) : (
        <>
          <h2>整理本集记录</h2>
          <CompanionAccount />
          {batch ? (
            <>
              <p>
                {batch.meta.raw} · {batch.rows.length} 个时间点 ·{' '}
                {batch.rows.filter((r) => r.image).length} 张私密截图
              </p>
              <p>保存到当前账号的私密草稿</p>
              <label>
                搜索番名{' '}
                <input
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setSubject('');
                    setEpisode('');
                  }}
                  placeholder="输入译名，留空看书架"
                />
              </label>
              <label>
                作品{' '}
                <select
                  value={subject}
                  onChange={(e) => {
                    setSubject(e.target.value);
                    setEpisode('');
                  }}
                >
                  <option value="">选择作品</option>
                  {candidates?.map((s) => (
                    <option value={s.id} key={s.id}>
                      {s.name_cn || s.name} {s.air_date?.slice(0, 4)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                分集{' '}
                <select value={episode} onChange={(e) => setEpisode(e.target.value)}>
                  <option value="">选择对应章节</option>
                  {detail.data?.id === subject &&
                    detail.data.episodes?.map((ep) => (
                      <option key={ep.id} value={ep.id}>
                        {ep.type === 0 ? '第' : '特别章节 '}
                        {ep.sort} {ep.name_cn || ep.name}
                      </option>
                    ))}
                </select>
              </label>
              {batch.meta.episode && (
                <p>
                  播放页标为 {batch.meta.season && '第 ' + batch.meta.season + ' 季 '}第{' '}
                  {batch.meta.episode} 话
                </p>
              )}
              <button
                disabled={!subject || !episode || busy}
                onClick={() => void sync({ subjectId: subject, episodeId: episode })}
              >
                {busy ? '正在同步…' : '确认并编辑本集手记'}
              </button>
            </>
          ) : (
            !error && <p>正在等待插件里的记录。请从扩展面板打开待同步批次。</p>
          )}
          {(error || catalog.error || detail.error) && (
            <p role="alert">{error || catalog.error || detail.error}</p>
          )}
        </>
      )}
    </section>
  );
}
