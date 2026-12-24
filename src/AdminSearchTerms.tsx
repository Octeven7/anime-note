import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ExternalLink,
  GripVertical,
  Plus,
  Search,
  X,
} from 'lucide-react';
import { useAccount, usePersonalScope } from './components/Account';
import { ErrorNotice, Poster } from './components/common';
import { Button } from './components/ui/button';
import { api, formatDate, useRemote } from './lib/api';
import {
  SITE_PAGE,
  clash,
  draftQuery,
  isBroken,
  matchesFilter,
  matchesText,
  placeAt,
  sitePage,
  type LinkedWork,
  type SearchTerm,
  type TermFilter,
} from './lib/searchTerms';
import './search-terms.css';

const base = '/api/me/admin/search-terms';
const PREVIEW_STEP = 100;
type Work = { id: string; bgm: number; title: string; airDate: string | null };
type Listing = { items: SearchTerm[]; maxWorks: number; maxPosition: number };
type Preview = {
  total: number;
  items: (Work & { votes: number | null })[];
  natural: number[];
  existing: { id: number; term: string } | null;
};
const year = (date: string | null | undefined) => date?.slice(0, 4) || '年份不明';
const siteLink = (term: string) => '#/catalog?q=' + encodeURIComponent(term);

function useSettled<T>(value: T, delay: number) {
  const [settled, settle] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => settle(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return settled;
}

/** 管理后台 · 关联搜索词。 */
export function AdminSearchTerms() {
  const account = useAccount();
  if (account.mode !== 'local' && account.user?.role !== 'admin') return <p>仅管理员可访问</p>;
  return <Workspace />;
}

function Workspace() {
  const scope = usePersonalScope();
  const list = useRemote<Listing>(
    'search-terms',
    (signal, ctx) => api(base, { signal, accountId: ctx.accountId }),
    scope,
  );
  const [editing, edit] = useState<SearchTerm | 'new' | null>(null),
    [filter, setFilter] = useState<TermFilter>('all'),
    [text, setText] = useState(''),
    [saved, setSaved] = useState<{ term: string; verb: string } | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(0);
  const items = list.data?.items ?? [];
  const open = (term: SearchTerm | 'new') => {
    setSaved(null);
    setError('');
    edit(term);
    window.scrollTo({ top: 0 });
  };
  async function change(term: SearchTerm, work: () => Promise<unknown>, verb: string) {
    setBusy(term.id);
    setError('');
    setSaved(null);
    try {
      await work();
      setSaved({ term: term.term, verb });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(0);
      list.reload();
    }
  }
  const toggle = (term: SearchTerm) =>
    change(
      term,
      () =>
        api(base, {
          method: 'PUT',
          accountId: scope.accountId,
          body: {
            id: term.id,
            revision: term.revision,
            term: term.term,
            note: term.note,
            enabled: !term.enabled,
            works: term.works.map(({ bgm, position }) => ({ bgm, position })),
          },
        }),
      term.enabled ? '已停用' : '已启用',
    );
  const remove = (term: SearchTerm) => {
    if (!window.confirm(`删除「${term.term}」？关联和位置都会清除，无法恢复。`)) return;
    void change(
      term,
      () =>
        api(`${base}/${term.id}`, {
          method: 'DELETE',
          accountId: scope.accountId,
          body: { revision: term.revision },
        }),
      '已删除',
    );
  };

  if (editing)
    return (
      <Editor
        key={editing === 'new' ? 'new' : editing.id}
        value={editing === 'new' ? null : editing}
        limits={list.data}
        onSwitch={(id) => {
          const other = items.find((t) => t.id === id);
          if (other) open(other);
        }}
        onClose={() => edit(null)}
        onSaved={(term) => {
          edit(null);
          setFilter('all');
          setText('');
          setSaved({ term, verb: '已保存，现在就能搜到' });
          list.reload();
          window.scrollTo({ top: 0 });
        }}
      />
    );

  const count = (f: TermFilter) => items.filter((t) => matchesFilter(t, f)).length;
  const broken = count('broken');
  const shown = items
    .filter((t) => matchesFilter(t, filter) && matchesText(t, text))
    .sort((a, b) => Number(isBroken(b)) - Number(isBroken(a)));
  const tiles: [TermFilter, string, string][] = [
    ['all', '全部', '已添加的词'],
    ['broken', '搜不到', '需要修复'],
    ['placed', '固定位置', '手动排过名次'],
    ['redundant', '可精简', '不加也能搜到'],
    ['off', '已停用', '暂不生效'],
  ];
  return (
    <section className="st">
      <header className="st-head">
        <div>
          <a className="st-back" href={scope.accountId ? '#/admin' : '#/catalog'}>
            ← 返回{scope.accountId ? '管理后台' : '找番'}
          </a>
          <h1 className="page-title">搜索词</h1>
          <p>让一个外号、梗或简称，直接搜到对应的番剧。</p>
        </div>
        <Button onClick={() => open('new')}>
          <Plus size={18} aria-hidden="true" />
          添加搜索词
        </Button>
      </header>

      {list.error ? (
        <ErrorNotice message={list.error} retry={list.reload} />
      ) : !list.data ? (
        <p role="status">正在读取…</p>
      ) : (
        <>
          <div className="st-tiles" role="group" aria-label="按状态筛选">
            {tiles.map(([value, label, hint]) => {
              const n = count(value);
              return (
                <button
                  type="button"
                  key={value}
                  className={value === 'broken' && n ? 'is-alert' : ''}
                  aria-pressed={filter === value}
                  onClick={() => setFilter(value)}
                >
                  <strong>{n}</strong>
                  <span>{label}</span>
                  <small>{value === 'broken' && !n ? '一切正常' : hint}</small>
                </button>
              );
            })}
          </div>
          {broken > 0 && filter !== 'broken' && (
            <div className="st-alert" role="alert">
              <AlertTriangle size={20} aria-hidden="true" />
              <span>
                <b>{broken} 个词有番剧搜不到</b>
                已排在最前面，编辑后换一部番或移除即可。
              </span>
            </div>
          )}
          {error && <ErrorNotice message={error} />}
          {saved && (
            <p className="st-saved" role="status">
              「{saved.term}」{saved.verb}。
              {saved.verb !== '已删除' && saved.verb !== '已停用' && (
                <a href={siteLink(saved.term)} target="_blank" rel="noreferrer">
                  看看实际结果 <ExternalLink size={14} aria-hidden="true" />
                </a>
              )}
            </p>
          )}
          {items.length > 0 && (
            <label className="st-find">
              <Search size={18} aria-hidden="true" />
              <input
                type="search"
                aria-label="查找搜索词"
                placeholder="按词、番名、备注或 Bangumi 编号查找"
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            </label>
          )}
          {shown.length ? (
            <ul className="st-list">
              {shown.map((t) => (
                <TermRow
                  key={t.id}
                  term={t}
                  busy={busy === t.id}
                  onEdit={() => open(t)}
                  onToggle={() => void toggle(t)}
                  onRemove={() => remove(t)}
                />
              ))}
            </ul>
          ) : (
            <p className="st-empty">
              {!items.length
                ? '还没有搜索词。点「添加搜索词」开始。'
                : filter === 'broken' && !text
                  ? '没有需要修复的词。'
                  : '没有符合条件的词。'}
            </p>
          )}
        </>
      )}
    </section>
  );
}

const issueText = {
  missing: '目录里找不到，访客搜不到',
  hidden: '作品不公开，访客搜不到',
  redundant: '不加也能搜到',
};
function Place({ position }: { position: number | null }) {
  return position ? (
    <span className="st-place is-set">
      第 {position} 位<small>第 {sitePage(position)} 页</small>
    </span>
  ) : (
    <span className="st-place">自动排序</span>
  );
}
function TermRow({
  term,
  busy,
  onEdit,
  onToggle,
  onRemove,
}: {
  term: SearchTerm;
  busy: boolean;
  onEdit: () => void;
  onToggle: () => void;
  onRemove: () => void;
}) {
  const broken = isBroken(term);
  return (
    <li className={`st-row${broken ? ' is-broken' : ''}${term.enabled ? '' : ' is-off'}`}>
      <div className="st-word">
        <h2>{term.term}</h2>
        {!term.enabled && <span className="st-tag">已停用</span>}
        {broken && (
          <span className="st-tag is-danger">
            <AlertTriangle size={14} aria-hidden="true" />
            需要修复
          </span>
        )}
        {term.note && <p>{term.note}</p>}
        <time dateTime={term.updatedAt}>{formatDate(term.updatedAt)} 更新</time>
      </div>
      <ul className="st-works">
        {term.works.map((w) => (
          <li key={w.bgm} className={w.issue && w.issue !== 'redundant' ? 'is-lost' : ''}>
            {w.id ? (
              <Poster bangumiId={w.bgm} title={w.title ?? ''} />
            ) : (
              <span className="st-gap" />
            )}
            <span className="st-title">
              {w.id ? (
                <a href={'#/subject/' + w.id} target="_blank" rel="noreferrer">
                  {w.title}
                </a>
              ) : (
                <b>Bangumi #{w.bgm}</b>
              )}
              {w.issue ? (
                <small className={`is-${w.issue}`}>{issueText[w.issue]}</small>
              ) : (
                <small>
                  {year(w.airDate)} · {w.votes ?? 0} 人评分
                </small>
              )}
            </span>
            <Place position={w.position} />
          </li>
        ))}
      </ul>
      <div className="st-actions">
        <Button variant="outline" disabled={busy} onClick={onEdit}>
          编辑
        </Button>
        <a className="link-button" href={siteLink(term.term)} target="_blank" rel="noreferrer">
          实际结果 ↗
        </a>
        <button type="button" className="link-button" disabled={busy} onClick={onToggle}>
          {term.enabled ? '停用' : '启用'}
        </button>
        <button
          type="button"
          className="link-button st-danger"
          disabled={busy}
          aria-label={`删除「${term.term}」`}
          onClick={onRemove}
        >
          删除
        </button>
      </div>
    </li>
  );
}

function Editor({
  value,
  limits,
  onSwitch,
  onClose,
  onSaved,
}: {
  value: SearchTerm | null;
  limits: Listing | null;
  onSwitch: (id: number) => void;
  onClose: () => void;
  onSaved: (term: string) => void;
}) {
  const scope = usePersonalScope();
  const maxWorks = limits?.maxWorks ?? 20,
    maxPosition = limits?.maxPosition ?? 500;
  const [term, setTerm] = useState(value?.term ?? ''),
    [note, setNote] = useState(value?.note ?? ''),
    [enabled, setEnabled] = useState(value?.enabled ?? true),
    [works, setWorks] = useState<LinkedWork[]>(value?.works ?? []),
    [size, setSize] = useState(PREVIEW_STEP),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const snapshot = JSON.stringify([term.trim(), note.trim(), enabled, draftQuery(works)]);
  const [initial] = useState(snapshot);
  const dirty = snapshot !== initial;
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const query = useSettled(term.trim(), 350),
    links = useSettled(draftQuery(works), 120);
  const double = clash(works);
  const usable = /[\p{L}\p{N}]/u.test(query);
  const preview = useRemote<Preview>(
    `${query}|${links}|${size}`,
    (signal, ctx) =>
      api(
        `${base}/preview?${new URLSearchParams({ q: query, works: links, limit: String(size) })}`,
        {
          signal,
          accountId: ctx.accountId,
        },
      ),
    { ...scope, enabled: scope.enabled !== false && usable && double === null },
  );
  const existing =
    preview.data?.existing && preview.data.existing.id !== value?.id ? preview.data.existing : null;
  const leave = (then: () => void) => {
    if (!dirty || window.confirm('放弃未保存的修改？')) then();
  };
  const add = (work: Work & { votes?: number | null }, position: number | null = null) =>
    setWorks((all) =>
      all.some((w) => w.bgm === work.bgm) || all.length >= maxWorks
        ? all
        : [...all, { ...work, votes: work.votes ?? null, position }],
    );
  const place = (bgm: number, position: number | null) =>
    setWorks((all) => placeAt(all, bgm, position && Math.min(maxPosition, Math.max(1, position))));

  const problem = !term.trim()
    ? '先填搜索词'
    : !works.length
      ? '再选至少一部番剧'
      : double !== null
        ? `有两部番剧都放在第 ${double} 位`
        : existing
          ? `已有搜索词「${existing.term}」`
          : '';
  async function save(e: FormEvent) {
    e.preventDefault();
    if (problem || busy) return;
    setBusy(true);
    setError('');
    try {
      await api(base, {
        method: 'PUT',
        accountId: scope.accountId,
        body: {
          id: value?.id ?? null,
          revision: value?.revision ?? null,
          term: term.trim(),
          note: note.trim(),
          enabled,
          works: works.map(({ bgm, position }) => ({ bgm, position })),
        },
      });
      onSaved(term.trim());
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }
  const rank = new Map(preview.data?.items.map((item, i) => [item.bgm, i + 1]));
  return (
    <section className="st">
      <header className="st-head">
        <div>
          <button type="button" className="st-back link-button" onClick={() => leave(onClose)}>
            ← 返回搜索词列表
          </button>
          <h1 className="page-title">{value ? '编辑搜索词' : '添加搜索词'}</h1>
        </div>
      </header>
      <div className="st-editor">
        <form className="card st-form" onSubmit={save}>
          <label className="st-field">
            <b>访客搜什么</b>
            <input
              autoFocus={!value}
              className="st-term"
              value={term}
              maxLength={50}
              placeholder="例如：火力少年王"
              onChange={(e) => {
                setTerm(e.target.value);
                setSize(PREVIEW_STEP);
              }}
            />
            <small>大小写、繁简体和标点不同，算同一个词。</small>
          </label>
          {existing && (
            <div className="st-alert" role="alert">
              <AlertTriangle size={20} aria-hidden="true" />
              <span>
                <b>已经有「{existing.term}」了</b>
                <button
                  type="button"
                  className="link-button"
                  onClick={() => leave(() => onSwitch(existing.id))}
                >
                  去编辑它
                </button>
              </span>
            </div>
          )}

          <div className="st-field">
            <b>应该搜到哪部番</b>
            {works.map((w) => (
              <LinkedCard
                key={w.bgm}
                work={w}
                rank={preview.loading ? undefined : (rank.get(w.bgm) ?? 0)}
                total={preview.data?.total}
                natural={!!preview.data?.natural.includes(w.bgm)}
                max={maxPosition}
                onPlace={(p) =>
                  setWorks((all) => all.map((x) => (x.bgm === w.bgm ? { ...x, position: p } : x)))
                }
                onRemove={() => setWorks((all) => all.filter((x) => x.bgm !== w.bgm))}
              />
            ))}
            {works.length < maxWorks ? (
              <Picker linked={works} onPick={add} />
            ) : (
              <small>一个词最多关联 {maxWorks} 部。</small>
            )}
          </div>

          <label className="st-field">
            <b>备注</b>
            <input
              value={note}
              maxLength={300}
              placeholder="选填，记下这个叫法的由来，只有管理员看得到"
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          <label className="st-check">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
            />
            保存后立即生效
          </label>
          {error && <ErrorNotice message={error} />}
          <div className="st-submit">
            <Button type="submit" disabled={!!problem || busy}>
              {busy ? '保存中…' : '保存'}
            </Button>
            <Button type="button" variant="ghost" onClick={() => leave(onClose)}>
              取消
            </Button>
            {problem && <small>{problem}</small>}
          </div>
        </form>
        <PreviewPanel
          query={usable ? query : ''}
          data={usable ? preview.data : null}
          loading={preview.loading || query !== term.trim()}
          error={preview.error}
          retry={preview.reload}
          works={works}
          full={works.length >= maxWorks}
          enabled={enabled}
          onPlace={place}
          onAdd={add}
          onMore={
            size < maxPosition ? () => setSize(Math.min(maxPosition, size + PREVIEW_STEP)) : null
          }
        />
      </div>
    </section>
  );
}

function LinkedCard({
  work,
  rank,
  total,
  natural,
  max,
  onPlace,
  onRemove,
}: {
  work: LinkedWork;
  /** 0 表示不在已读取的预览里 */
  rank?: number;
  total?: number;
  natural: boolean;
  max: number;
  onPlace: (position: number | null) => void;
  onRemove: () => void;
}) {
  const lost = work.issue === 'missing' || work.issue === 'hidden';
  const name = work.title ?? 'Bangumi #' + work.bgm;
  const at = work.position ?? rank;
  const status = lost
    ? issueText[work.issue as 'missing']
    : total === undefined
      ? ''
      : work.position && work.position > total
        ? `结果一共 ${total} 部，会排在最后`
        : at
          ? `现在排第 ${at} 位，在第 ${sitePage(at)} 页`
          : rank === undefined
            ? ''
            : '排在预览范围之后';
  return (
    <div className={`st-linked${lost ? ' is-lost' : ''}`}>
      {work.id ? <Poster bangumiId={work.bgm} title={name} /> : <span className="st-gap" />}
      <div className="st-title">
        <b>{name}</b>
        {work.id && (
          <small>
            {year(work.airDate)} · #{work.bgm}
          </small>
        )}
        {status && <small className={lost ? 'is-missing' : 'st-rank'}>{status}</small>}
        {natural && !lost && (
          <small className="is-redundant">
            不加也能搜到{work.position ? '' : '，想调位置才需要保留'}
          </small>
        )}
      </div>
      <label className="st-position">
        <span>名次</span>
        <input
          type="number"
          inputMode="numeric"
          min={1}
          max={max}
          placeholder="自动"
          aria-label={`《${name}》的名次，留空为自动`}
          value={work.position ?? ''}
          onChange={(e) => {
            const n = Math.trunc(Number(e.target.value));
            onPlace(e.target.value && n >= 1 ? Math.min(max, n) : null);
          }}
        />
      </label>
      <button type="button" className="st-icon" aria-label={`移除《${name}》`} onClick={onRemove}>
        <X size={18} aria-hidden="true" />
      </button>
    </div>
  );
}

function Picker({ linked, onPick }: { linked: LinkedWork[]; onPick: (work: Work) => void }) {
  const scope = usePersonalScope();
  const [text, setText] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const q = useSettled(text.trim(), 300);
  const found = useRemote<{ items: Work[] }>(
    'pick:' + q,
    (signal, ctx) =>
      api('/api/me/admin/series/search?q=' + encodeURIComponent(q), {
        signal,
        accountId: ctx.accountId,
      }),
    { ...scope, enabled: scope.enabled !== false && !!q },
  );
  const waiting = found.loading || q !== text.trim();
  return (
    <div className="st-picker">
      <label className="st-find">
        <Search size={18} aria-hidden="true" />
        <input
          ref={input}
          type="search"
          aria-label="查找番剧"
          placeholder={linked.length ? '再加一部：输入番名' : '输入番名、别名或 Bangumi 编号'}
          value={text}
          maxLength={100}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.preventDefault();
          }}
        />
      </label>
      {text.trim() && (
        <ul className="st-found" aria-busy={waiting}>
          {found.error ? (
            <li className="st-none">{found.error}</li>
          ) : waiting && !found.data ? (
            <li className="st-none">查找中…</li>
          ) : !found.data?.items.length ? (
            <li className="st-none">没找到，换个番名试试</li>
          ) : (
            found.data.items.map((work) => {
              const has = linked.some((w) => w.bgm === work.bgm);
              return (
                <li key={work.bgm}>
                  <Poster bangumiId={work.bgm} title={work.title} />
                  <span className="st-title">
                    <b>{work.title}</b>
                    <small>
                      {year(work.airDate)} · #{work.bgm}
                    </small>
                  </span>
                  <button
                    type="button"
                    className="st-pick"
                    disabled={has}
                    aria-label={`选择《${work.title}》`}
                    onClick={() => {
                      onPick(work);
                      setText('');
                      input.current?.focus();
                    }}
                  >
                    {has ? '已选' : '选择'}
                  </button>
                </li>
              );
            })
          )}
        </ul>
      )}
    </div>
  );
}

/** 按住番剧拖到新名次。鼠标可拖整行，触屏只拖把手，不影响滚动。 */
function useRowDrag(
  list: RefObject<HTMLOListElement | null>,
  onPlace: (bgm: number, position: number) => void,
) {
  const [drag, setDrag] = useState<number | null>(null),
    [over, setOver] = useState<number | null>(null);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  function start(e: ReactPointerEvent<HTMLLIElement>, bgm: number, from: number) {
    const target = e.target as Element;
    if (e.button || target.closest('button')) return;
    if (e.pointerType !== 'mouse' && !target.closest('.st-grip')) return;
    e.preventDefault();
    stop.current?.();
    let x = e.clientX,
      y = e.clientY,
      place = from,
      frame = 0;
    const locate = () => {
      const row = document.elementFromPoint(x, y)?.closest('li');
      if (row && row.parentElement === list.current) {
        place = [...row.parentElement!.children].indexOf(row) + 1;
        setOver(place);
      }
    };
    // 拖到边缘时自动滚动，跨页也能一次放好。
    const roll = () => {
      const box = list.current?.getBoundingClientRect();
      const step = !box
        ? 0
        : y < box.top + 40
          ? -12
          : y > Math.min(box.bottom, window.innerHeight) - 40
            ? 12
            : 0;
      if (step) {
        list.current!.scrollTop += step;
        locate();
      }
      frame = requestAnimationFrame(roll);
    };
    const move = (event: PointerEvent) => {
      x = event.clientX;
      y = event.clientY;
      locate();
    };
    const finish = () => {
      stop.current?.();
      if (place !== from) onPlace(bgm, place);
    };
    const cancel = () => stop.current?.();
    const key = (event: KeyboardEvent) => event.key === 'Escape' && cancel();
    stop.current = () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', key);
      stop.current = null;
      setDrag(null);
      setOver(null);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', key);
    setDrag(bgm);
    frame = requestAnimationFrame(roll);
  }
  return { drag, over, start };
}

function PreviewPanel({
  query,
  data,
  loading,
  error,
  retry,
  works,
  full,
  enabled,
  onPlace,
  onAdd,
  onMore,
}: {
  query: string;
  data: Preview | null;
  loading: boolean;
  error: string;
  retry: () => void;
  works: LinkedWork[];
  full: boolean;
  enabled: boolean;
  onPlace: (bgm: number, position: number) => void;
  onAdd: (work: Preview['items'][number], position: number) => void;
  onMore: (() => void) | null;
}) {
  const linked = new Set(works.map((w) => w.bgm));
  const list = useRef<HTMLOListElement>(null);
  const { drag, over, start } = useRowDrag(list, onPlace);
  return (
    <section className="card st-preview" aria-label="搜索结果预览" aria-busy={loading && !!query}>
      <header>
        <h2>{query ? `搜「${query}」会看到` : '搜索结果预览'}</h2>
        {data && (
          <span>
            共 {data.total} 部{data.total > SITE_PAGE && ` · ${sitePage(data.total)} 页`}
          </span>
        )}
      </header>
      {!enabled && <p className="st-hint">这个词处于停用状态，下面是启用后的效果。</p>}
      {error ? (
        <ErrorNotice message={error} retry={retry} />
      ) : !query ? (
        <p className="st-empty">填好搜索词，这里会显示正式站的结果和顺序。</p>
      ) : !data ? (
        <p className="st-empty" role="status">
          正在搜索…
        </p>
      ) : !data.items.length ? (
        <p className="st-empty">现在搜不到任何番剧。在左边选一部，它就会出现在这里。</p>
      ) : (
        <>
          <p className="st-hint">
            {linked.size
              ? '拖动黄色的番剧，或点箭头调整名次。保存前不影响正式站。'
              : '在左边选番剧，或直接点结果里的「调整」。'}
          </p>
          <ol className="st-results" ref={list}>
            {data.items.map((item, i) => {
              const mine = linked.has(item.bgm),
                place = i + 1;
              return (
                <li
                  key={item.bgm}
                  className={`${mine ? 'is-mine' : ''}${drag === item.bgm ? ' is-dragged' : ''}${over === place && drag !== item.bgm ? ' is-over' : ''}`}
                  data-page={i % SITE_PAGE === 0 ? `第 ${sitePage(place)} 页` : undefined}
                  onPointerDown={mine ? (e) => start(e, item.bgm, place) : undefined}
                >
                  <span className="st-no">{place}</span>
                  {mine && (
                    <span className="st-grip">
                      <GripVertical size={18} aria-hidden="true" />
                    </span>
                  )}
                  <span className="st-title">
                    <b>{item.title}</b>
                    <small>
                      {year(item.airDate)} · {item.votes ?? 0} 人评分
                    </small>
                  </span>
                  {mine ? (
                    <span className="st-moves">
                      <button
                        type="button"
                        className="st-icon"
                        disabled={place === 1}
                        aria-label={`《${item.title}》上移一位`}
                        onClick={() => onPlace(item.bgm, place - 1)}
                      >
                        <ArrowUp size={16} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="st-icon"
                        disabled={place === data.total}
                        aria-label={`《${item.title}》下移一位`}
                        onClick={() => onPlace(item.bgm, place + 1)}
                      >
                        <ArrowDown size={16} aria-hidden="true" />
                      </button>
                    </span>
                  ) : (
                    !full && (
                      <button
                        type="button"
                        className="link-button st-adjust"
                        aria-label={`调整《${item.title}》的位置`}
                        onClick={() => onAdd(item, place)}
                      >
                        调整
                      </button>
                    )
                  )}
                </li>
              );
            })}
          </ol>
          {data.total > data.items.length &&
            (onMore ? (
              <Button variant="outline" disabled={loading} onClick={onMore}>
                再看 {PREVIEW_STEP} 部
              </Button>
            ) : (
              <p className="st-hint">后面的结果不再显示。</p>
            ))}
        </>
      )}
    </section>
  );
}
