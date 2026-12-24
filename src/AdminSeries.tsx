import { useState } from 'react';
import { useAccount, usePersonalScope } from './components/Account';
import { api, useRemote } from './lib/api';
import './series-admin.css';

type Work = { id: string; title: string; bgm: number; airDate?: string };
type Step = Work & { optional: boolean };
type Guide = {
  key: string | null;
  revision: string | null;
  name: string;
  note: string;
  source: string;
  branches: { label: string; steps: Step[] }[];
};
type Link = { id: string; title: string; kind: string; position: number; source: string };
type Data = { items: Link[]; guides: Guide[] };
type Report = {
  id: number;
  name: string;
  guide: string;
  branch: string;
  version?: number;
  planId?: string;
  stepId?: string;
  subjectId: string;
  bgm: number;
  title: string;
  author: string;
  body: string;
  createdAt: string;
};
const base = '/api/me/admin/series/';
const kinds: Record<string, string> = {
  prequel: '前传',
  sequel: '续作',
  side: '番外',
  parent: '本篇',
  summary: '总集篇',
  original: '原作',
  world: '同一世界观',
  alternateWorld: '平行世界',
  alternateVersion: '其他版本',
  adaptation: '改编',
  character: '角色关联',
  collaboration: '联动',
  main: '本篇（衍生对应）',
  spinoff: '衍生',
  related: '相关',
  hidden: '隐藏关联',
  reset: '恢复目录关系',
};
function Picker({ label, onPick }: { label: string; onPick: (x: Work) => void }) {
  const [q, set] = useState(''),
    [term, search] = useState('');
  const scope = usePersonalScope();
  const { data, error, loading } = useRemote<{ items: Work[] }>(
    'works:' + term,
    (signal, ctx) =>
      api(base + 'search?q=' + encodeURIComponent(term), { signal, accountId: ctx.accountId }),
    { ...scope, enabled: !!term },
  );
  return (
    <div>
      <div className="sa-line">
        <input
          aria-label={label}
          placeholder="输入番名、别名或 Bangumi 编号"
          value={q}
          maxLength={100}
          onChange={(e) => {
            set(e.target.value);
            search('');
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) search(q.trim());
          }}
        />
        <button disabled={!q.trim()} onClick={() => search(q.trim())}>
          {label}
        </button>
      </div>
      {term && (
        <div className="sa-results">
          {loading
            ? '查找中…'
            : error ||
              (!data?.items.length
                ? '未找到作品'
                : data.items.map((x) => (
                    <button
                      key={x.id}
                      onClick={() => {
                        onPick(x);
                        search('');
                        set('');
                      }}
                    >
                      {x.title} · {x.airDate?.slice(0, 4)} #{x.bgm}
                    </button>
                  )))}
        </div>
      )}
    </div>
  );
}

export function AdminSeries() {
  const account = useAccount();
  if (account.mode !== 'local' && account.user?.role !== 'admin') return <p>仅管理员可访问</p>;
  return <Workspace />;
}
function Directory({ pick }: { pick: (w: Work, k: string) => void }) {
  const [expanded, setExpanded] = useState(false),
    [limit, more] = useState(40);
  const [query, setQuery] = useState(''),
    [filter, setFilter] = useState('');
  const scope = usePersonalScope();
  const list = useRemote<{ items: (Work & { key: string; name: string; source: string })[] }>(
    'directory',
    (signal, ctx) => api(base + 'guides', { signal, accountId: ctx.accountId }),
    { ...scope, enabled: expanded },
  );
  const rows =
    list.data?.items.filter(
      (x) =>
        (!filter ||
          (filter === 'manual' ? ['manual', 'editor'].includes(x.source) : x.source === filter)) &&
        (x.name + ' ' + x.title + ' ' + x.key).toLowerCase().includes(query.trim().toLowerCase()),
    ) ?? [];
  return (
    <details
      onToggle={(e) => {
        setExpanded(e.currentTarget.open);
        more(40);
      }}
    >
      <summary>浏览路线目录</summary>
      <div className="sa-line">
        <input
          aria-label="搜索系列名"
          placeholder="搜索系列名"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select aria-label="路线来源" value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="">全部路线</option>
          <option value="manual">人工维护</option>
          <option value="auto">自动首播</option>
          <option value="paused">暂停展示</option>
        </select>
      </div>
      {list.loading
        ? '读取中…'
        : list.error || (
            <>
              <small>共 {rows.length} 条</small>
              <div className="sa-results">
                {expanded &&
                  rows.slice(0, limit).map((x) => (
                    <button
                      key={x.key}
                      onClick={(e) => {
                        pick(x, x.key);
                        e.currentTarget.closest('details')!.open = false;
                      }}
                    >
                      {x.name} ·{' '}
                      {x.source === 'paused' ? '已暂停' : x.source === 'auto' ? '自动' : '人工'}
                    </button>
                  ))}
                {expanded && rows.length > limit && (
                  <button onClick={() => more(limit + 40)}>加载更多</button>
                )}
              </div>
            </>
          )}
    </details>
  );
}
function Workspace() {
  const scope = usePersonalScope();
  const [tab, setTab] = useState(false),
    [status, setStatus] = useState('open'),
    [page, setPage] = useState(1),
    [err, error] = useState('');
  const [work, choose] = useState<Work>(),
    [focus, target] = useState(''),
    [dirty, mark] = useState(false);
  const inbox = useRemote<{ open: number; total: number; items: Report[] }>(
    'series-feedback:' + status + page,
    (signal, ctx) =>
      api(base + 'feedback?status=' + status + '&page=' + page, {
        signal,
        accountId: ctx.accountId,
      }),
    scope,
  );
  const [epoch, reset] = useState(0);
  function open(x: Work, key = '', saved = false) {
    if (!saved && dirty && !confirm('放弃未保存的路线调整？')) return;
    reset((n) => n + 1);
    mark(false);
    choose(x);
    target(key);
    setTab(false);
  }
  return (
    <div className="sa">
      <div className="sa-line">
        <h1 className="page-title">系列维护</h1>
        <a href="#/admin/handbooks">补番指南维护 ↗</a>
        <a href={scope.accountId ? '#/admin' : '#/catalog'}>
          ← 返回{scope.accountId ? '管理后台' : '找番'}
        </a>
      </div>
      <div className="sa-line">
        <button aria-pressed={!tab} onClick={() => setTab(false)}>
          作品与路线
        </button>
        <button
          aria-pressed={tab}
          onClick={() => {
            setTab(true);
            inbox.reload();
          }}
        >
          系列反馈 · 待处理 {inbox.data?.open ?? '—'}
        </button>
      </div>
      <div hidden={tab}>
        <section>
          <Picker label="查找作品" onPick={(x) => open(x)} />
          <Directory pick={open} />
        </section>
        {work ? (
          <Maintenance
            key={epoch}
            work={work}
            focus={focus}
            mark={mark}
            open={(x, k) => open(x, k, true)}
          />
        ) : (
          <p>先查找一部作品，再维护双向关联或编辑整条补番路线。</p>
        )}
      </div>
      {tab && (
        <section>
          <div className="sa-line">
            {['open', 'done'].map((s) => (
              <button
                key={s}
                aria-pressed={status === s}
                onClick={() => {
                  setStatus(s);
                  setPage(1);
                }}
              >
                {s === 'open' ? '待处理' : '已处理'}
              </button>
            ))}
            <button onClick={inbox.reload}>刷新</button>
          </div>
          {(err || inbox.error) && <p role="alert">{err || inbox.error}</p>}
          {inbox.loading
            ? '加载中…'
            : inbox.data?.items.map((x) => (
                <article key={x.id}>
                  <h3>
                    {x.name} · {x.branch}
                    {x.version && <small> · v{x.version} · {x.planId} {x.stepId}</small>}
                  </h3>
                  <small>
                    {x.title} · {x.author} · {new Date(x.createdAt).toLocaleString()}
                  </small>
                  <p style={{ whiteSpace: 'pre-wrap' }}>{x.body}</p>
                  <div className="sa-line">
                    <button
                      onClick={() => open({ id: x.subjectId, bgm: x.bgm, title: x.title }, x.guide)}
                    >
                      维护该系列
                    </button>
                    <button
                      onClick={async () => {
                        try {
                          error('');
                          await api(base + 'feedback', {
                            method: 'PUT',
                            body: { id: x.id, status: status === 'open' ? 'done' : 'open' },
                            accountId: scope.accountId,
                          });
                          if (page > 1 && inbox.data?.items.length === 1) setPage(page - 1);
                          inbox.reload();
                        } catch (e) {
                          error((e as Error).message);
                        }
                      }}
                    >
                      {status === 'open' ? '标为已处理' : '重新打开'}
                    </button>
                  </div>
                </article>
              ))}
          {!inbox.loading && inbox.data?.total === 0 && (
            <p>暂无{status === 'open' ? '待处理' : '已处理'}的系列反馈。</p>
          )}
          {(page > 1 || (inbox.data?.total ?? 0) > 20) && (
            <div className="sa-line">
              <button disabled={page === 1} onClick={() => setPage(page - 1)}>
                上一页
              </button>
              第 {page} 页
              <button
                disabled={page * 20 >= (inbox.data?.total ?? 0)}
                onClick={() => setPage(page + 1)}
              >
                下一页
              </button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
function Maintenance({
  work,
  focus,
  mark,
  open,
}: {
  work: Work;
  focus: string;
  mark: (b: boolean) => void;
  open: (w: Work, k: string) => void;
}) {
  const scope = usePersonalScope();
  const { data, loading, error, reload } = useRemote<Data>(
    work.id,
    (signal, ctx) => api(base + work.id, { signal, accountId: ctx.accountId }),
    scope,
  );
  const [selection, setSelection] = useState(focus),
    [msg, setMsg] = useState(''),
    [link, setLink] = useState<Link>(),
    [busy, setBusy] = useState(false);
  const [draft, update] = useState<Guide>();
  const guide = data?.guides.find((x) => x.key === selection) ?? data?.guides[0];
  function edit(g: Guide | undefined) {
    update(g);
    mark(!!g);
  }
  async function save() {
    if (!draft) return;
    setBusy(true);
    setMsg('');
    try {
      const { name, note, key, revision, branches } = draft;
      const result = await api<{ key: string; id: string }>(base + 'guides', {
        method: 'PUT',
        accountId: scope.accountId,
        body: {
          key,
          revision,
          paused: draft.source === 'paused',
          name,
          note,
          branches: branches.map((b) => ({
            label: b.label,
            steps: b.steps.map(({ bgm, optional }) => ({ bgm, optional })),
          })),
        },
      });
      edit(undefined);
      setSelection(result.key);
      setMsg('路线已保存');
      reload();
      if (!branches.some((b) => b.steps.some((x) => x.id === work.id)))
        open(branches[0].steps[0], result.key);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="sa-line">
        <h2>{work.title}</h2>
        <a href={'#/subject/' + work.id} target="_blank" rel="noreferrer">
          预览作品 ↗
        </a>
      </div>
      {error && (
        <p role="alert">
          {error} <button onClick={reload}>重试</button>
        </p>
      )}
      {loading && <p>读取中…</p>}
      {data && (
        <>
          <section>
            <h2>推荐补番顺序</h2>
            {msg && <p role="status">{msg}</p>}
            {!draft ? (
              <>
                {data.guides.length > 1 && (
                  <select
                    aria-label="选择路线"
                    value={guide?.key ?? ''}
                    onChange={(e) => setSelection(e.target.value)}
                  >
                    {data.guides.map((x) => (
                      <option key={x.key} value={x.key!}>
                        {x.name}
                      </option>
                    ))}
                  </select>
                )}
                {focus && !data.guides.some((g) => g.key === focus) && (
                  <p>原反馈路线已变动，请核对当前作品。</p>
                )}
                {guide && (
                  <>
                    <h3>
                      {guide.name} ·{' '}
                      {guide.source === 'paused'
                        ? '已暂停'
                        : guide.source === 'auto'
                          ? '自动首播'
                          : '人工维护'}
                    </h3>
                    <p>{guide.note}</p>
                    {guide.branches.map((b) => (
                      <p key={b.label}>
                        <b>{b.label}　</b>
                        {b.steps.map((x) => x.title + (x.optional ? '（可选）' : '')).join(' → ')}
                      </p>
                    ))}
                  </>
                )}
                <div className="sa-line">
                  {guide && (
                    <button
                      className="sa-main"
                      disabled={loading}
                      onClick={() => {
                        setMsg('');
                        edit(structuredClone(guide));
                      }}
                    >
                      编辑路线
                    </button>
                  )}
                  <button
                    onClick={() => {
                      setMsg('');
                      edit({
                        name: work.title,
                        note: '',
                        source: 'manual',
                        revision: null,
                        key: null,
                        branches: [{ label: '初看', steps: [{ ...work, optional: false }] }],
                      });
                    }}
                  >
                    新建路线
                  </button>
                </div>
              </>
            ) : (
              <fieldset disabled={busy}>
                <label>
                  <input
                    type="checkbox"
                    checked={draft.source === 'paused'}
                    onChange={(e) =>
                      edit({ ...draft, source: e.target.checked ? 'paused' : 'manual' })
                    }
                  />{' '}
                  暂停展示这条路线
                </label>
                <label>
                  系列名称
                  <input
                    value={draft.name}
                    maxLength={90}
                    onChange={(e) => edit({ ...draft, name: e.target.value })}
                  />
                </label>
                <label>
                  无剧透观看提示
                  <textarea
                    value={draft.note}
                    maxLength={800}
                    rows={3}
                    onChange={(e) => edit({ ...draft, note: e.target.value })}
                  />
                </label>
                <p>
                  同一分支按从上到下观看。不同分支可重复使用同一部作品。保存后优先展示人工路线。
                </p>
                <Branches value={draft} change={edit} />
                <div className="sa-line">
                  <button
                    onClick={() =>
                      edit({
                        ...draft,
                        branches: [
                          ...draft.branches,
                          { label: '新分支 ' + (draft.branches.length + 1), steps: [] },
                        ],
                      })
                    }
                  >
                    添加分支
                  </button>
                  <button className="sa-main" onClick={save}>
                    保存路线
                  </button>
                  <button
                    onClick={() => {
                      edit(undefined);
                      setMsg('');
                    }}
                  >
                    取消编辑
                  </button>
                </div>
                {msg && <p role="alert">{msg}</p>}
              </fieldset>
            )}
          </section>
          <section>
            <h2>作品关联</h2>
            <p>
              设置对方相对于《{work.title}
              》的关系，反向关系同步更新。数值越小越靠前，独立于观看顺序。
            </p>
            <Picker
              label="查找关联对象"
              onPick={(x) =>
                setLink(
                  data.items.find((y) => y.id === x.id) ?? {
                    ...x,
                    source: 'new',
                    kind: 'related',
                    position: 0,
                  },
                )
              }
            />
            {link && (
              <article>
                <h3>{link.title}</h3>
                <div className="sa-line">
                  <select
                    aria-label="作品关系"
                    value={link.kind}
                    onChange={(e) => setLink({ ...link, kind: e.target.value })}
                  >
                    {Object.entries(kinds).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                  <label>
                    展示顺序
                    <input
                      type="number"
                      value={link.position}
                      onChange={(e) => setLink({ ...link, position: Number(e.target.value) })}
                    />
                  </label>
                  <button
                    disabled={busy || work.id === link.id}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        await api(base + work.id + '/' + link.id, {
                          method: 'PUT',
                          body: { kind: link.kind, position: link.position },
                          accountId: scope.accountId,
                        });
                        setLink(undefined);
                        reload();
                        setMsg('双向关联已保存');
                      } catch (e) {
                        setMsg((e as Error).message);
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    保存关联
                  </button>
                  <button onClick={() => setLink(undefined)}>取消</button>
                </div>
                {link.id === work.id && <p>不能关联自身</p>}
              </article>
            )}
            {data.items.map((x) => (
              <div className="sa-line sa-item" key={x.id}>
                <b>{kinds[x.kind]}</b>
                <span>{x.title}</span>
                <small>
                  {x.source === 'manual' ? '人工' : '目录'} · {x.position}
                </small>
                <button onClick={() => setLink(x)}>调整关系</button>
              </div>
            ))}
          </section>
        </>
      )}
    </>
  );
}

function move<T>(items: T[], i: number, j: number) {
  const copy = [...items];
  copy.splice(j, 0, ...copy.splice(i, 1));
  return copy;
}
function Branches({ value, change }: { value: Guide; change: (v: Guide) => void }) {
  const bs = value.branches;
  function set(branches: Guide['branches']) {
    change({ ...value, branches });
  }
  return (
    <>
      {bs.map((b, i) => {
        function patch(next: Partial<typeof b>) {
          set(bs.map((x, k) => (k === i ? { ...x, ...next } : x)));
        }
        return (
          <article key={i}>
            <div className="sa-line">
              <label>
                分支名称
                <input
                  value={b.label}
                  maxLength={50}
                  onChange={(e) => patch({ label: e.target.value })}
                />
              </label>
              {i > 0 && <button onClick={() => set(move(bs, i, i - 1))}>分支前移</button>}
              {bs.length > 1 && (
                <button
                  onClick={() => {
                    if (!b.steps.length || confirm('从草稿移除该分支？'))
                      set(bs.filter((_, k) => k !== i));
                  }}
                >
                  移除分支
                </button>
              )}
            </div>
            {b.steps.map((x, j) => (
              <div className="sa-line sa-item" key={x.id}>
                <span>
                  {j + 1}. {x.title} <small>#{x.bgm}</small>
                </span>
                <label>
                  <input
                    type="checkbox"
                    checked={x.optional}
                    onChange={(e) =>
                      patch({
                        steps: b.steps.map((y, k) =>
                          k === j ? { ...y, optional: e.target.checked } : y,
                        ),
                      })
                    }
                  />{' '}
                  可选
                </label>
                <button disabled={!j} onClick={() => patch({ steps: move(b.steps, j, j - 1) })}>
                  上移
                </button>
                <button
                  disabled={j === b.steps.length - 1}
                  onClick={() => patch({ steps: move(b.steps, j, j + 1) })}
                >
                  下移
                </button>
                <button onClick={() => patch({ steps: b.steps.filter((_, k) => k !== j) })}>
                  移除
                </button>
              </div>
            ))}
            <Picker
              label="查找并添加"
              onPick={(x) => {
                if (b.steps.some((y) => x.id === y.id)) {
                  alert('此分支已有这部作品');
                  return;
                }
                patch({ steps: [...b.steps, { ...x, optional: false }] });
              }}
            />
          </article>
        );
      })}
    </>
  );
}
