import { useEffect, useRef, useState } from 'react';
import './companion.css';
import companionManifest from '../companion/manifest.json';
import { Button } from './components/ui/button';
import { api, ApiError, useRemote } from './lib/api';
import { useAccount, usePersonalScope } from './components/Account';
import { DangoLogo } from './components/Brand';
import type { Note, Page, Subject } from './types';

export const companionDownload = `${import.meta.env.BASE_URL}dango-companion-${companionManifest.version}.zip`;

type Batch = {
  id: string;
  binding?: Binding & { account: string };
  meta: { raw: string; title: string; season: string; episode: string; key: string };
  rows: { seconds: number; text: string; image: string; id: string }[];
};
type Binding = { subjectId: string; episodeId: string };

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
        title="在播放页用团子陪看边看边记这一集"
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
      if (m.type === 'ack' && synced && m.ok) {
        const target = '#/subject/' + synced.subjectId + '?note=' + synced.id;
        if (synced.subjectId === subjectId) history.replaceState(null, '', target);
        else location.replace(target);
        return;
      }
      if (m.type !== 'read' || writing) return;
      const batch = m.batch as Batch | undefined;
      if (!batch?.binding || batch.binding.subjectId !== subjectId) {
        setMessage(m.error || '无法读取对应单集，请从团子陪看重新打开。');
        return;
      }
      if (batch.binding.account && batch.binding.account !== (account.accountId || 'local')) {
        setMessage('请切回选定本集时使用的账号。');
        return;
      }
      writing = true;
      void api<Note>('/api/me/companion', {
        method: 'POST',
        accountId: account.accountId,
        signal: controller.signal,
        body: { id, rows: batch.rows, subjectId, episodeId: batch.binding.episodeId },
      })
        .then((note) => {
          if (controller.signal.aborted) return;
          synced = note;
          setMessage('');
          window.postMessage(
            {
              channel: 'dango-request',
              type: 'ack',
              id,
              noteId: note.id,
              subjectId: note.subjectId,
              account: account.accountId || 'local',
            },
            location.origin,
          );
          edit.current(note);
        })
        .catch((e) => {
          if (!controller.signal.aborted) setMessage(e.message);
        });
    }
    setMessage('正在同步团子陪看草稿…');
    window.addEventListener('message', receive);
    window.postMessage({ channel: 'dango-request', type: 'read', id }, location.origin);
    return () => {
      controller.abort();
      window.removeEventListener('message', receive);
    };
  }, [id, subjectId, account.canPersonal, account.accountId, retry]);
  if (account.status === 'checking') return null;
  if (!account.canPersonal)
    return (
      <p>
        请在新标签页
        <a href="#/login" target="_blank" rel="noreferrer">
          登录团子手记
        </a>
        ，然后回到此页完成同步。
      </p>
    );
  return message ? (
    <p role="status">
      {message}{' '}
      <button type="button" onClick={() => setRetry((n) => n + 1)}>
        重试
      </button>
    </p>
  ) : null;
}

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
    if (state.data && (!subjectId || state.data.subjectId === subjectId)) onEdit(state.data);
  }, [state.data, subjectId]);
  if (subjectId) {
    if (account.status === 'ready' && !account.canPersonal)
      return (
        <p>
          请在新标签页
          <a href="#/login" target="_blank" rel="noreferrer">
            登录原账号
          </a>
          后回到此页。
        </p>
      );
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

export function useCompanionImages(id?: string) {
  const scope = usePersonalScope();
  return useRemote<{ time: string; image: string; sceneId?: string }[]>(
    id || '',
    (signal, ctx) =>
      api('/api/me/companion/' + id + '/images', { signal, accountId: ctx.accountId }),
    { ...scope, enabled: !!id && scope.enabled },
  );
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
    if (!id) return;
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
        setBatch(m.batch);
        setQuery(m.batch.meta.title);
        setError('');
      } else setError(m.error || '读取记录失败，请从插件重新打开');
    }
    window.addEventListener('message', receive);
    window.postMessage({ channel: 'dango-request', id, type: 'read' }, location.origin);
    return () => window.removeEventListener('message', receive);
  }, [id]);
  const accountKey = account.accountId || 'local';
  const bindingKey = batch?.meta.key ? 'dango-companion:' + accountKey + ':' + batch.meta.key : '';
  async function sync(binding: Binding) {
    if (!batch || running.current || !account.canPersonal) return;
    running.current = true;
    setBusy(true);
    setError('');
    try {
      const note = await api<Note>('/api/me/companion', {
        method: 'POST',
        accountId: account.accountId,
        body: { id, rows: batch.rows, ...binding },
      });
      if (!mounted.current) return;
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
  return (
    <section className="page-shell companion-page">
      <h1>团子陪看</h1>
      {!id ? (
        <>
          <p>在播放页按快捷键留下时间点和画面，看完回到本集手记。</p>
          {['Chrome', 'Edge'].map((name) => (
            <details key={name}>
              <summary>{name} 内测版安装</summary>
              <p>
                <a href={companionDownload} download>
                  下载团子陪看 ZIP
                </a>
                ，解压后在 {name === 'Chrome' ? 'chrome://extensions' : 'edge://extensions'}{' '}
                打开开发者模式，选择「加载已解压的扩展程序」并选中含 manifest.json 的目录。
              </p>
            </details>
          ))}
          <p>
            在播放页点击扩展图标授权本站。默认快捷键 Alt + Shift +
            D，可在浏览器扩展快捷键设置中修改。使用本地版时先在插件内选择对应的同步地址。
          </p>
        </>
      ) : saved ? (
        <>
          <p>本集草稿已同步</p>
          <button onClick={() => onEdit(saved)}>打开本集手记</button>
        </>
      ) : (
        <>
          <h2>整理本集记录</h2>
          {batch ? (
            <>
              <p>
                {batch.meta.raw} · {batch.rows.length} 个时间点 ·{' '}
                {batch.rows.filter((r) => r.image).length} 张私密截图
              </p>
              {account.canPersonal ? (
                <>
                  <p>保存到 {account.user?.displayName || '本机账号'} 的私密草稿</p>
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
                <a href="#/login" target="_blank" rel="noreferrer">
                  登录后回到此页同步
                </a>
              )}
            </>
          ) : (
            <p>正在等待插件里的记录。请从扩展面板打开待同步批次。</p>
          )}
          {(error || catalog.error || detail.error) && (
            <p role="alert">{error || catalog.error || detail.error}</p>
          )}
        </>
      )}
    </section>
  );
}
