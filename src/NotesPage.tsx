import { useEffect, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import { api, useRemote, formatDate } from './lib/api';
import { Button } from './components/ui/button';
import {
  Empty,
  ErrorNotice,
  Feel,
  Skeleton,
  Poster,
  PosterGridSkeleton,
} from './components/common';
import { NoteCard } from './components/NoteCard';
import type { Page, Subject, Note } from './types';
import { noteTitle } from './lib/noteTitle';
import { useAccount, usePersonalScope } from './components/Account';
import { QuickRecordDialog } from './components/QuickRecord';
import { Onboarding } from './components/Onboarding';
import { usePlaceholder, useReflow } from './motion/hooks';
import { useWatchlists } from './watchlists/context';
import { BulkBar, BulkToggle, LibraryTabs, PickCell } from './watchlists/parts';
import { samePlace, titleOf } from './watchlists/model';
import { useHold } from './watchlists/useHold';
import { useSeen } from './lib/seenLists';

function NoteSearch({
  value,
  active,
  onChange,
  onSearch,
}: {
  value: string;
  /** 正在生效的搜索词，有它才显示清除按钮 */
  active: string;
  onChange: (value: string) => void;
  onSearch: (value: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <form
      className="note-search"
      onSubmit={(event) => {
        event.preventDefault();
        onSearch(value.trim());
      }}
    >
      <div className="search-box">
        <label>
          <Search size={17} />
          <input
            ref={input}
            aria-label="搜索笔记正文"
            placeholder="搜索标题、正文与名场面……"
            value={value}
            onChange={(event) => onChange(event.target.value)}
          />
        </label>
        {active && (
          <button
            type="button"
            className="search-clear"
            aria-label="清除搜索"
            onClick={() => {
              onChange('');
              onSearch('');
              input.current?.focus();
            }}
          >
            <X size={17} />
          </button>
        )}
      </div>
      <Button variant="outline" type="submit">
        检索
      </Button>
    </form>
  );
}

/** 给请求的发出和到达排先后，只比大小 */
let clock = 0;
/** 目录里的话数和番名。更正它们不会改笔记版本 */
const listing = (note: Note) => `${note.episode?.sort} ${note.subjectTitle}`;

/**
 * 同一条笔记会从列表和详情两处读到，到达先后不定。留下最新的一份，收起后也用它。
 * - 版本不同：版本高的一定读得更晚，目录信息也不会更旧。
 * - 版本相同：笔记内容一样，只有目录信息可能不同。某个话数或番名在请求发出之后才被换下，
 *   这个请求又把它带回来，那就是旧的。
 */
function useNewest() {
  const newest = useRef<Note | null>(null);
  /** 被换下的目录信息，和换下的时间 */
  const replaced = useRef(new Map<string, number>());
  const keep = (next: Note, asked: number) => {
    const now = newest.current;
    if (now && next.version < now.version) return;
    if (now?.version === next.version && (replaced.current.get(listing(next)) ?? 0) > asked) return;
    if (now && listing(now) !== listing(next)) replaced.current.set(listing(now), ++clock);
    newest.current = next;
  };
  return [newest, keep] as const;
}

function NoteIndexRow({
  note,
  asked,
  revision,
  onChanged,
  onEdit,
  onDeleted,
}: {
  note: Note;
  /** 这份列表的请求是什么时候发出的 */
  asked: number;
  revision: number;
  onChanged: () => void;
  onEdit: (note: Note) => void;
  onDeleted?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [newest, keep] = useNewest();
  keep(note, asked);
  const full = useRemote<Note | null>(
    `${note.id}:${open}:${revision}`,
    async (signal, ctx) => {
      if (!open) return null;
      const read = async () => {
        const asked = ++clock;
        const got = await api<Note>(`/api/me/notes/${note.id}`, {
          signal,
          accountId: ctx.accountId,
        });
        keep(got, asked);
        return got;
      };
      const got = await read();
      // 等待期间列表已带来更新的版本，手上这份过期了，再读一次
      return got.version < newest.current!.version ? read() : got;
    },
    usePersonalScope(),
  );
  // 展开着的时候列表带来更新的版本，正文也要跟上
  useEffect(() => {
    if (full.data && !full.loading && full.data.version < note.version) full.reload();
  }, [note.version]);
  // 话数、观感和标题取自同一份记录，也不会比已经显示的正文更新
  const reading = open && !full.loading ? full.data : null;
  const latest = newest.current!;
  const shown = reading && reading.version < latest.version ? reading : latest;
  // 卡片用完整的详情，只有番名和章节跟着行上走，导出才和看到的一致。
  // 不能直接给 shown：它可能来自列表，没有正文和名场面
  const card =
    reading && reading.version === shown.version
      ? { ...reading, subjectTitle: shown.subjectTitle, episode: shown.episode }
      : reading;
  return (
    <details className="note-index-row" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <span className="note-episode-label">
          {shown.scope === 'overall' ? '总评' : `第 ${shown.episode?.sort ?? '?'} 话`}
        </span>
        <Feel value={shown.draft.feeling} />
        <span className="note-index-title">{noteTitle(shown)}</span>
      </summary>
      {open &&
        (full.loading ? (
          <Skeleton />
        ) : full.error ? (
          <ErrorNotice message={full.error} retry={full.reload} />
        ) : (
          card && (
            <NoteCard
              hideTitle
              sceneImages
              note={card}
              onEdit={onEdit}
              onChanged={onChanged}
              onDeleted={onDeleted}
            />
          )
        ))}
    </details>
  );
}
export function NoteList({
  subjectId,
  episodeId,
  scope,
  revision,
  onChanged,
  onEdit,
  onDeleted,
  meaningfulOnly = true,
  compact = false,
  searchable = true,
  initialQuery = '',
}: {
  subjectId?: string;
  episodeId?: string;
  scope?: string;
  revision: number;
  onChanged: () => void;
  onEdit: (n: Note) => void;
  onDeleted?: (id: string) => void;
  meaningfulOnly?: boolean;
  compact?: boolean;
  searchable?: boolean;
  /** 从番剧列表搜进来时，沿用那边的搜索词 */
  initialQuery?: string;
}) {
  const [q, setQ] = useState(initialQuery),
    [active, setActive] = useState(initialQuery),
    [page, setPage] = useState(1);
  const params = new URLSearchParams({ page: String(page), limit: '20' });
  if (subjectId) params.set('subjectId', subjectId);
  if (episodeId) params.set('episodeId', episodeId);
  if (scope) params.set('scope', scope);
  if (active) params.set('q', active);
  if (meaningfulOnly) params.set('meaningful', 'true');
  if (compact) params.set('view', 'index');
  const result = useRemote<Page<Note> & { asked: number }>(
    `${params}:${revision}`,
    async (signal, ctx) => {
      const asked = ++clock;
      const page = await api<Page<Note>>(`/api/me/notes?${params}`, {
        signal,
        accountId: ctx.accountId,
      });
      return { ...page, asked };
    },
    usePersonalScope(),
  );
  const waiting = usePlaceholder(String(params), result);
  // 删掉的那条马上从列表里拿走，后面的补上来；重新读到的列表里本来就没有它。
  const [removed, setRemoved] = useState<string[]>([]);
  const items = result.data?.items.filter((n) => !removed.includes(n.id)) ?? [];
  const list = useRef<HTMLDivElement>(null);
  useReflow(
    list,
    items.map((n) => n.id),
    !waiting,
  );
  const deleted = (id: string) => {
    setRemoved((ids) => [...ids, id]);
    onDeleted?.(id);
  };
  return (
    <>
      {searchable && (
        <NoteSearch
          value={q}
          active={active}
          onChange={setQ}
          onSearch={(value) => {
            setActive(value);
            setPage(1);
          }}
        />
      )}
      {result.error ? (
        <ErrorNotice message={result.error} retry={result.reload} />
      ) : waiting ? (
        <Skeleton />
      ) : items.length ? (
        <div className="note-list" ref={list}>
          {items.map((n) =>
            compact ? (
              <NoteIndexRow
                key={n.id}
                note={n}
                asked={result.data?.asked ?? 0}
                revision={revision}
                onEdit={onEdit}
                onDeleted={() => deleted(n.id)}
                onChanged={() => {
                  result.reload();
                  onChanged();
                }}
              />
            ) : (
              <NoteCard
                key={n.id}
                note={n}
                onDeleted={() => deleted(n.id)}
                onEdit={onEdit}
                onChanged={() => {
                  result.reload();
                  onChanged();
                }}
              />
            ),
          )}
        </div>
      ) : compact ? (
        <p className="empty-index">
          {active
            ? '没有找到匹配的记录。'
            : scope === 'overall'
              ? '还没有总评。'
              : '还没有单集笔记。'}
        </p>
      ) : (
        <Empty
          title={active ? '没有找到匹配的笔记' : '这里还没有记录'}
          description={active ? '试试其他关键词。' : '选一部番剧，留下第一句感想。'}
        />
      )}
      {(!compact || (result.data?.total || 0) > 20) && (
        <div className="pagination">
          <Button variant="ghost" disabled={page <= 1} onClick={() => setPage((n) => n - 1)}>
            上一页
          </Button>
          <span>
            {result.data?.total || 0} 则 · 第 {page} 页
          </span>
          <Button
            variant="ghost"
            disabled={page * 20 >= (result.data?.total || 0)}
            onClick={() => setPage((n) => n + 1)}
          >
            下一页
          </Button>
        </div>
      )}
    </>
  );
}
type NoteSubject = Pick<Subject, 'id' | 'bangumi_id' | 'name' | 'name_cn' | 'image_url'> & {
  noteCount: number;
  latestNoteAt: string;
};

function SubjectNotes({
  revision,
  onChanged,
  onEdit,
  scope = 'episode',
}: {
  revision: number;
  onChanged: () => void;
  onEdit: (note: Note) => void;
  scope?: 'episode' | 'overall';
}) {
  const isReview = scope === 'overall';
  const contentName = isReview ? '总评' : '笔记';
  const [selected, setSelected] = useState<NoteSubject | null>(null);
  const [q, setQ] = useState('');
  const [active, setActive] = useState('');
  const [page, setPage] = useState(1);
  const params = new URLSearchParams({
    view: 'subjects',
    scope,
    page: String(page),
    limit: '24',
  });
  if (active) params.set('q', active);
  const result = useRemote<Page<NoteSubject>>(
    `${params}:${revision}`,
    (signal, ctx) => api(`/api/me/notes?${params}`, { signal, accountId: ctx.accountId }),
    usePersonalScope(),
  );
  const seen = useSeen(`notes:${params}`, result.data);
  const waiting = usePlaceholder(String(params), result);
  const shown = waiting ? seen : result.data;
  if (selected)
    return (
      <div className="notes-reader">
        <Button variant="outline" className="small" onClick={() => setSelected(null)}>
          ← 返回番剧{contentName}
        </Button>
        <h2 className="section-heading notes-subject-title">{selected.name_cn || selected.name}</h2>
        <NoteList
          key={selected.id}
          subjectId={selected.id}
          scope={scope}
          initialQuery={active}
          compact
          revision={revision}
          onChanged={onChanged}
          onEdit={onEdit}
        />
      </div>
    );
  return (
    <>
      <NoteSearch
        value={q}
        active={active}
        onChange={setQ}
        onSearch={(value) => {
          setActive(value);
          setPage(1);
        }}
      />
      {result.error ? (
        <ErrorNotice message={result.error} retry={result.reload} />
      ) : waiting && !seen?.items.length ? (
        <Skeleton />
      ) : shown?.items.length ? (
        <div
          className={`note-subject-grid${waiting ? ' is-held' : ''}`}
          aria-busy={waiting || undefined}
        >
          {shown.items.map((subject) => (
            <button
              className="note-subject-card"
              key={subject.id}
              onClick={() => setSelected(subject)}
              aria-label={`${subject.name_cn || subject.name}，${isReview ? '总评' : waiting ? '笔记' : `${subject.noteCount} 条笔记`}，查看详情`}
            >
              <Poster
                url={subject.image_url}
                bangumiId={subject.bangumi_id}
                title={subject.name_cn || subject.name}
              />
              <span className="note-subject-info">
                <strong>{subject.name_cn || subject.name}</strong>
                {!isReview && (
                  <span className="note-subject-stat">记录了 {subject.noteCount} 条笔记</span>
                )}
                <small className="note-subject-stat">
                  最近记录 {formatDate(subject.latestNoteAt)}
                </small>
                <span className="note-subject-link">查看详情</span>
              </span>
            </button>
          ))}
        </div>
      ) : (
        <Empty
          title={active ? `没有找到匹配的${contentName}` : `还没有番剧${contentName}`}
          description={active ? '试试其他关键词。' : '选一部番剧，留下第一句感想。'}
        />
      )}
      {(result.data?.total || 0) > 24 && (
        <div className="pagination">
          <Button
            variant="ghost"
            disabled={page <= 1}
            onClick={() => setPage((value) => value - 1)}
          >
            上一页
          </Button>
          <span>
            {result.data?.total} 部 · 第 {page} 页
          </span>
          <Button
            variant="ghost"
            disabled={page * 24 >= (result.data?.total || 0)}
            onClick={() => setPage((value) => value + 1)}
          >
            下一页
          </Button>
        </div>
      )}
    </>
  );
}

type Shelf = Page<
  Subject & {
    totalEpisodes?: number | null;
    nextEpisode?: { id: string; sort: number; name: string; name_cn: string } | null;
  }
> & { counts?: Record<string, number> };
// 「在看」是默认标签，「全部」放在最后。
const STATUSES: [string, string][] = [
  ['doing', '在看'],
  ['wish', '想看'],
  ['done', '看完'],
  ['hold', '搁置'],
  ['dropped', '弃番'],
  ['', '全部'],
];
const STATUS_LABEL = Object.fromEntries(STATUSES.filter(([v]) => v)) as Record<string, string>;

/**
 * 书架筛选写在地址里（#/library?status=done&page=2），从作品页返回或刷新时回到原来的标签。
 * 没有 status 时默认「在看」；在看为空而书架有其他作品时显示全部。
 */
export function readShelfQuery(query: string) {
  const params = new URLSearchParams(query);
  const raw = params.get('status');
  const status = raw === 'all' ? '' : raw && STATUSES.some(([v]) => v && v === raw) ? raw : null;
  const page = Math.max(1, parseInt(params.get('page') || '', 10) || 1);
  return { status, page };
}
export function shelfUrl(status: string, page: number) {
  const params = new URLSearchParams({ status: status || 'all' });
  if (page > 1) params.set('page', String(page));
  return `#/library?${params}`;
}

/**
 * 书架进度。总集数未知时返回 percent: null，界面显示“总集数未知”，
 * 不把未知画成 0% 的空进度条。
 */
export function shelfProgress(
  watched: number | null | undefined,
  total: number | null | undefined,
) {
  const seen = Math.max(0, watched || 0);
  if (!total || total <= 0)
    return { watched: seen, total: null, percent: null, label: `已看 ${seen} 集 · 总集数未知` };
  return {
    watched: seen,
    total,
    percent: Math.min(100, (seen / total) * 100),
    label: `已看 ${seen} / ${total} 集`,
  };
}

type ShelfItem = Shelf['items'][number];
function ShelfGrid({
  items,
  held,
  picking,
  onQuick,
}: {
  items: Shelf['items'];
  /** 上次读到的内容，最新的还在路上。 */
  held: boolean;
  picking: boolean;
  onQuick: (s: ShelfItem) => void;
}) {
  return (
    <div
      className={`catalog-grid shelf-grid${held ? ' is-held' : ''}`}
      aria-busy={held || undefined}
      // 批量整理要按最新内容选，等待时先不能点
      inert={held && picking}
    >
      {items.map((s, index) => {
        const progress = shelfProgress(s.watched, s.totalEpisodes);
        const title = s.name_cn || s.name;
        const hasScore = s.myScore !== null && s.myScore !== undefined;
        const showNext = (s.status === 'doing' || s.status === 'hold') && !!s.nextEpisode;
        // 进度只用进度条表示，评分和「下一话」并在最后一行，在看与看完的卡片高度基本一致。
        // 整张卡片由标题链接撑满可点击区域；「下一话」是卡片里唯一的独立按钮，用来快速记这一话。
        return (
          <PickCell key={s.id} scope="library" item={{ id: s.id, title }}>
            <div className="catalog-card shelf-card">
              <div className="catalog-poster">
                <Poster
                  url={s.image_url}
                  bangumiId={s.bangumi_id}
                  subjectId={s.id}
                  title={title}
                  priority={index < 5}
                />
                {s.status && (
                  <span className={`status-sticker status-${s.status}`}>
                    {STATUS_LABEL[s.status]}
                  </span>
                )}
              </div>
              <div className="catalog-card-body">
                <h2 className="line-clamp-2">
                  <a className="shelf-card-link" href={`#/subject/${s.id}`}>
                    {title}
                  </a>
                </h2>
                {(s.status === 'doing' || s.status === 'hold') && (
                  <span
                    className={`shelf-progress${progress.percent === null ? ' is-unknown' : ''}`}
                    role="img"
                    aria-label={progress.label}
                  >
                    {progress.percent !== null && (
                      <span style={{ width: `${progress.percent}%` }} />
                    )}
                  </span>
                )}
                {(hasScore || showNext) && (
                  <div className="shelf-foot" inert={held}>
                    {hasScore && <span className="catalog-card-mine">我的评分 {s.myScore}</span>}
                    {showNext && (
                      <button
                        type="button"
                        className="shelf-next"
                        onClick={() => onQuick(s)}
                        aria-label={`快速记下一话：${title} 第 ${s.nextEpisode!.sort} 话`}
                      >
                        下一话
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          </PickCell>
        );
      })}
    </div>
  );
}

export default function NotesPage({
  mode,
  query = '',
  revision,
  onChanged,
  onEdit,
}: {
  mode: 'library' | 'notes' | 'reviews';
  query?: string;
  revision: number;
  onChanged: () => void;
  onEdit: (n: Note) => void;
}) {
  const account = useAccount();
  const lastDoing = useSeen<Shelf>('library:doing:1:24', null);
  const [filter, setFilter] = useState(() => readShelfQuery(query)),
    // 上次看时「在看」是空的，直接从「全部」开始，不先空一下再换。
    [doingEmpty, setDoingEmpty] = useState(lastDoing?.counts?.doing === 0),
    // 对话框放在书架列表外面：保存后书架重新加载，对话框不随列表卸载，用户能看到结果。
    [quick, setQuick] = useState<ShelfItem | null>(null);
  const status = filter.status ?? (doingEmpty ? '' : 'doing');
  // 批量整理时每页多放一些，并从原来看到的位置接着翻。退出后回到地址里的页码。
  const { bulk, client } = useWatchlists();
  const picking = mode === 'library' && bulk?.scope === 'library',
    size = picking ? (client?.capabilities.maxSubjects ?? 100) : 24;
  const [bulkPage, setBulkPage] = useState<number | null>(null);
  useEffect(() => {
    if (!picking) setBulkPage(null);
  }, [picking]);
  const page = picking ? (bulkPage ?? samePlace(filter.page, 24, size)) : filter.page;
  // 点顶部导航「追番」等地址变化时重新读取筛选；标签切换用 replaceState，不触发这里。
  useEffect(() => {
    if (mode !== 'library') return;
    const changed = () => {
      const [path, q = ''] = location.hash.slice(1).split('?');
      if (path === '/library') setFilter(readShelfQuery(q));
    };
    window.addEventListener('hashchange', changed);
    return () => window.removeEventListener('hashchange', changed);
  }, [mode]);
  // 进出批量整理只是每页数量不同，仍算同一处，海报留在原位等新的一页，不换成占位。
  const [turns, setTurns] = useState(0);
  function choose(nextStatus: string, nextPage: number) {
    setTurns((n) => n + 1);
    if (picking) {
      setBulkPage(nextPage);
      nextPage = samePlace(nextPage, size, 24);
    }
    setFilter({ status: nextStatus, page: nextPage });
    history.replaceState(history.state, '', shelfUrl(nextStatus, nextPage));
  }
  const result = useRemote<Shelf>(
    `${mode}:${status}:${page}:${size}:${revision}`,
    (signal, ctx) =>
      mode === 'library'
        ? api(`/api/me/collections?status=${status}&page=${page}&limit=${size}`, {
            signal,
            accountId: ctx.accountId,
          })
        : Promise.resolve({ items: [], total: 0, page: 1, limit: 24 }),
    usePersonalScope(),
  );
  const waiting = usePlaceholder(`${mode}:${status}:${filter.page}:${turns}`, result);
  const seen = useSeen(
    `${mode}:${status}:${page}:${size}`,
    mode === 'library' ? result.data : null,
    status,
  );
  const shelf = waiting ? seen : result.data;
  useHold(result.data?.items, picking);
  const counts = result.data?.counts;
  const counted = useRef(false);
  useEffect(() => {
    if (filter.status !== null || !counts) return;
    if (counts.doing === 0) setDoingEmpty(true);
    // 沿用上次的结果打开，读到最新的发现不空了，回到「在看」。之后不再自动换。
    else if (!counted.current) setDoingEmpty(false);
    counted.current = true;
  }, [filter.status, counts]);
  const all = counts ? Object.values(counts).reduce((a, b) => a + b, 0) : null;
  return (
    <section className="library-page">
      <div className="library-head pass">
        <div>
          <h1 className="page-title">我的追番</h1>
        </div>
        <LibraryTabs mode={mode} />
      </div>
      {!account.canPersonal ? (
        <Empty title="登录后查看自己的追番" />
      ) : mode !== 'library' ? (
        <div className="enter" key={mode}>
          <SubjectNotes
            scope={mode === 'reviews' ? 'overall' : 'episode'}
            revision={revision}
            onChanged={onChanged}
            onEdit={onEdit}
          />
        </div>
      ) : (
        <div className="enter library-body" key="library">
          <div className="shelf-tools">
            <div className="choice-row status-row" role="group" aria-label="按状态筛选">
              {STATUSES.map(([value, label]) => (
                <button
                  type="button"
                  aria-pressed={status === value}
                  key={value}
                  onClick={() => choose(value, 1)}
                >
                  {label}
                  {(value ? counts?.[value] : all) != null && (
                    <span className="count-badge">{value ? counts?.[value] : all}</span>
                  )}
                </button>
              ))}
            </div>
            <BulkToggle scope="library" disabled={!result.data?.items.length} />
          </div>
          {result.error ? (
            <ErrorNotice message={result.error} retry={result.reload} />
          ) : waiting && !seen?.items.length ? (
            <PosterGridSkeleton className="shelf-grid" />
          ) : shelf?.items.length ? (
            <ShelfGrid items={shelf.items} held={waiting} picking={picking} onQuick={setQuick} />
          ) : !status && result.data?.total === 0 ? (
            <Onboarding onChanged={onChanged} />
          ) : (
            <Empty
              title={status ? `还没有「${STATUS_LABEL[status]}」的番剧` : '清单里还没有番剧'}
              description="从资料库找到一部作品，在详情页加入追番。"
            >
              <a className="button button-outline" href="#/catalog">
                去找番
              </a>
            </Empty>
          )}
          {(result.data?.total || 0) > size && (
            <div className="pagination">
              <Button
                variant="outline"
                disabled={page <= 1}
                onClick={() => choose(status, page - 1)}
              >
                上一页
              </Button>
              <span>共 {result.data?.total || 0} 部</span>
              <Button
                variant="outline"
                disabled={page * size >= (result.data?.total || 0)}
                onClick={() => choose(status, page + 1)}
              >
                下一页
              </Button>
            </div>
          )}
        </div>
      )}
      <BulkBar
        scope="library"
        items={(result.data?.items ?? []).map((s) => ({ id: s.id, title: titleOf(s) }))}
      />
      {quick?.nextEpisode && (
        <QuickRecordDialog
          subjectId={quick.id}
          subjectTitle={quick.name_cn || quick.name}
          episode={quick.nextEpisode}
          onSaved={onChanged}
          onClose={() => setQuick(null)}
        />
      )}
    </section>
  );
}
