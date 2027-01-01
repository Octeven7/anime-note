import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ChevronLeft,
  EyeOff,
  FolderPlus,
  LibraryBig,
  LockKeyhole,
  Pencil,
  Pin,
  Plus,
  RotateCcw,
  Shuffle,
  SlidersHorizontal,
} from 'lucide-react';
import { Button } from '../components/ui/button';
import { Dropdown } from '../components/Dropdown';
import {
  Empty,
  ErrorNotice,
  Poster,
  PosterGridSkeleton,
  StandInPoster,
} from '../components/common';
import { upcomingDefaultPosters } from '../lib/defaultPosters';
import { useAccount } from '../components/Account';
import { isNoiseTag } from '../components/tags';
import type { Lists, Query, Results, Tile, Watchlist } from '../lib/watchlistsApi';
import { undoOf, useList, useView, useWatchlists, type Picked } from './context';
import { useHold } from './useHold';
import { BulkBar, BulkToggle, LibraryTabs, MascotArt, Pager, PickCell, SearchBox } from './parts';
import {
  EPISODES,
  MASCOTS,
  SORTS,
  STATUSES,
  explain,
  filterSummary,
  isFiltered,
  listUrl,
  mascotOf,
  noFilters,
  pickQuery,
  samePlace,
  statusLabel,
  titleOf,
  type Failure,
  type Filters,
} from './model';

const PAGE = 24;
type Sort = NonNullable<Query['sort']>;
const LIST_SORTS: [Sort, string][] = [
  ['updated', '最近更新'],
  ['size', '收录最多'],
  ['name', '片单名称'],
];

function Private() {
  return (
    <span className="wl-sub">
      <LockKeyhole size={14} aria-hidden="true" /> 仅自己可见
    </span>
  );
}
function ReadOnly() {
  const { phase } = useWatchlists();
  if (phase !== 'readOnly') return null;
  return <p className="inline-notice">片单暂时只能查看，不能修改。追番、笔记和评分不受影响。</p>;
}

function Deck({ list }: { list: Watchlist }) {
  const { phase, client, write, say, open, locked } = useWatchlists();
  const editable = phase === 'enabled';
  return (
    <article
      className="wl-deck"
      style={{ '--tint': mascotOf(list.mascot).tint } as React.CSSProperties}
    >
      <a className="wl-deck-link" href={listUrl(list.id)}>
        <span className="wl-collage" aria-hidden="true">
          {list.covers.length ? (
            <span className="wl-fan">
              {list.covers.map((c) => (
                <Poster
                  key={c.id}
                  url={c.image_url}
                  bangumiId={c.bangumi_id}
                  subjectId={c.id}
                  title={titleOf(c)}
                />
              ))}
            </span>
          ) : (
            <FolderPlus size={52} />
          )}
          <span className="wl-buddy">
            <MascotArt id={list.mascot} size={72} />
          </span>
        </span>
        <span className="wl-deck-copy">
          <strong className="wl-deck-name">{list.name}</strong>
          <span className="wl-deck-text">{list.description || '还没有写简介'}</span>
          <span className="wl-deck-counts">
            <span>{list.total} 部</span>
            <span>想看 {list.wish}</span>
            <span>看完 {list.done}</span>
          </span>
        </span>
      </a>
      {editable && (
        <>
          <button
            type="button"
            className={`wl-round wl-pin${list.pinned ? ' is-on' : ''}`}
            aria-pressed={list.pinned}
            aria-label={`置顶「${list.name}」`}
            disabled={locked}
            onClick={() =>
              client &&
              void write(
                () =>
                  client.edit(list.id, {
                    expectedVersion: list.version,
                    patch: { pinned: !list.pinned },
                  }),
                {
                  saved: () => say(list.pinned ? '已取消置顶' : '已置顶'),
                  refused: (e) => say(explain(e), { failed: true }),
                },
              )
            }
          >
            <Pin size={16} fill={list.pinned ? 'currentColor' : 'none'} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="wl-round wl-edit"
            aria-label={`编辑「${list.name}」`}
            onClick={() => open({ kind: 'edit', list })}
          >
            <Pencil size={16} aria-hidden="true" />
          </button>
        </>
      )}
    </article>
  );
}

/** 第一帧就摆好片单的位置，海报位先放团子海报。 */
function DeckSkeleton() {
  const [scenes] = useState(() => upcomingDefaultPosters(9));
  return (
    <div className="wl-decks" role="status" aria-label="正在加载" aria-busy="true">
      {[0, 1, 2].map((n) => (
        <div
          className="wl-deck"
          key={n}
          aria-hidden="true"
          style={{ '--tint': MASCOTS[n].tint } as React.CSSProperties}
        >
          <div className="wl-deck-link">
            <span className="wl-collage">
              <span className="wl-fan">
                {scenes.slice(n * 3, n * 3 + 3).map((scene, i) => (
                  <StandInPoster scene={scene} key={i} />
                ))}
              </span>
            </span>
            <span className="wl-deck-copy">
              <span className="skeleton-line short" />
              <span className="skeleton-line" />
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}

function Home() {
  const { phase, open } = useWatchlists();
  const [view, setView] = useView('home', { q: '', sort: 'updated' as Sort, page: 1 });
  const { data, error, loading, reload } = useList<Lists>(
    'home',
    JSON.stringify(view),
    (c, signal) =>
      c.query(
        {
          ...(view.q.trim() ? { q: view.q.trim() } : {}),
          sort: view.sort,
          page: view.page,
          limit: PAGE,
        },
        signal,
      ),
  );
  // 搜索时顶部仍显示全部张数，和「没有匹配」区分开。
  const [count, setCount] = useView('home-count', { total: -1 });
  useEffect(() => {
    if (data && !loading && !view.q.trim()) setCount({ total: data.total });
  }, [data, loading, view.q]);
  useClamp(data, loading, view.page, PAGE, (page) => setView({ page }));
  const create = phase === 'enabled' && (
    <Button onClick={() => open({ kind: 'edit' })}>
      <Plus size={18} aria-hidden="true" />
      新建片单
    </Button>
  );
  const total = count.total >= 0 ? count.total : data?.total;
  // 一张都没有时只留空状态里的那个按钮，不同时出现两个「新建片单」。
  const none = total === 0 && !view.q;
  return (
    <>
      <div className="library-head pass">
        <h1 className="page-title">我的追番</h1>
        <LibraryTabs mode="watchlists" />
      </div>
      <div className="library-body wl-home enter">
        <ReadOnly />
        {!none && (
          <div className="wl-bar">
            <span className="wl-counter">
              <LibraryBig size={20} aria-hidden="true" />
              {total === undefined ? '片单' : `${total} 张片单`}
              <Private />
            </span>
            <span className="wl-bar-tools">
              <SearchBox
                label="搜索片单"
                value={view.q}
                onSearch={(q) => setView({ q, page: 1 })}
              />
              <Dropdown
                label="片单排序"
                align="right"
                value={view.sort}
                options={LIST_SORTS.map(([value, label]) => ({ value, label }))}
                onChange={(sort) => setView({ sort, page: 1 })}
              />
              {create}
            </span>
          </div>
        )}
        {error && <ErrorNotice message={explain(error)} retry={reload} />}
        {data?.items.length ? (
          <div className="wl-decks" aria-busy={loading}>
            {data.items.map((list) => (
              <Deck key={list.id} list={list} />
            ))}
          </div>
        ) : loading ? (
          <DeckSkeleton />
        ) : (
          data &&
          (view.q ? (
            <Empty title="没有匹配的片单">
              <Button variant="outline" onClick={() => setView({ q: '', page: 1 })}>
                清空搜索
              </Button>
            </Empty>
          ) : (
            <Empty title="还没有片单">{create}</Empty>
          ))
        )}
        {data && (
          <Pager
            page={view.page}
            size={PAGE}
            total={data.total}
            unit="张"
            onPage={(page) => setView({ page })}
          />
        )}
      </div>
    </>
  );
}

/** 移出或删除后，当前页可能已经没有内容，退回最后一页。 */
function useClamp(
  data: { total: number; items: unknown[] } | undefined,
  loading: boolean,
  page: number,
  size: number,
  go: (page: number) => void,
) {
  const last = data ? Math.max(1, Math.ceil(data.total / size)) : page;
  useEffect(() => {
    if (!loading && data && page > last) go(last);
  }, [loading, page, last]);
}

function FilterPanel({
  filters,
  facets,
  change,
  reset,
  clear,
}: {
  reset: number;
  clear: () => void;
  filters: Filters;
  facets: Results['facets'];
  change: (patch: Partial<Filters>) => void;
}) {
  const [more, setMore] = useState(false);
  // 已选的条件即使当前没有对应作品也保留，不会悄悄消失。
  const known = facets.tags.map((t) => t.tag).filter((t) => !isNoiseTag(t));
  const tags = [...new Set([...known.slice(0, more ? 100 : 7), ...filters.tags])];
  const withCurrent = (list: string[], current: string) =>
    current && !list.includes(current) ? [current, ...list] : list;
  const categories = withCurrent(facets.categories, filters.category),
    years = withCurrent(facets.years.map(String), filters.year)
      .slice()
      .sort((a, b) => Number(b) - Number(a));
  return (
    <div className="wl-filter card">
      <div className="wl-filter-row">
        <SearchBox
          key={reset}
          label="搜索番名、别名或标签"
          value={filters.q}
          onSearch={(q) => change({ q })}
        />
        <Dropdown
          label="类型"
          value={filters.category}
          options={[
            { value: '', label: '全部类型' },
            ...categories.map((value) => ({ value, label: value })),
          ]}
          onChange={(category) => change({ category })}
        />
        <Dropdown
          label="集数"
          value={filters.episodes}
          options={EPISODES.map(([value, label]) => ({ value, label }))}
          onChange={(episodes) => change({ episodes })}
        />
        <Dropdown
          label="年份"
          value={filters.year}
          options={[
            { value: '', label: '全部年份' },
            ...years.map((value) => ({ value, label: value })),
          ]}
          onChange={(year) => change({ year })}
        />
        <Dropdown
          label="排序"
          align="right"
          value={filters.sort}
          options={SORTS.map(([value, label]) => ({ value, label }))}
          onChange={(sort) => change({ sort })}
        />
        <button
          type="button"
          className="link-button"
          onClick={clear}
        >
          <RotateCcw size={14} aria-hidden="true" /> 清空筛选
        </button>
      </div>
      {tags.length > 0 && (
        <div className="wl-chips" role="group" aria-label="题材，可多选">
          <strong>题材</strong>
          {tags.map((tag) => {
            const on = filters.tags.includes(tag);
            return (
              <button
                type="button"
                className="wl-chip"
                key={tag}
                aria-pressed={on}
                disabled={!on && filters.tags.length >= 10}
                onClick={() =>
                  change({
                    tags: on ? filters.tags.filter((t) => t !== tag) : [...filters.tags, tag],
                  })
                }
              >
                #{tag}
              </button>
            );
          })}
          {known.length > 7 && (
            <button
              type="button"
              className="link-button"
              aria-expanded={more}
              onClick={() => setMore(!more)}
            >
              {more ? '收起' : '更多标签'}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function TileCard({ tile, status }: { tile: Tile; status: boolean }) {
  if (tile.restricted)
    return (
      <div className="catalog-card wl-hidden-card">
        <div className="catalog-poster">
          <div className="poster">
            <EyeOff size={30} aria-hidden="true" />
          </div>
        </div>
        <div className="catalog-card-body">
          <h2>暂不可见的作品</h2>
          <p className="catalog-card-meta">可以移出片单</p>
        </div>
      </div>
    );
  const episodes =
    tile.totalEpisodes && tile.platform !== '剧场版' ? `${tile.totalEpisodes} 集` : '';
  return (
    <a className="catalog-card" href={`#/subject/${tile.id}`}>
      <div className="catalog-poster">
        <Poster
          url={tile.image_url}
          bangumiId={tile.bangumi_id}
          subjectId={tile.id}
          title={titleOf(tile)}
        />
        {status && tile.status !== 'unmarked' && (
          <span className={`status-sticker status-${tile.status}`}>{statusLabel(tile.status)}</span>
        )}
      </div>
      <div className="catalog-card-body">
        <h2 className="line-clamp-2">{titleOf(tile)}</h2>
        <p className="catalog-card-meta">
          <span>
            {[tile.air_date?.slice(0, 4) || '年份待定', tile.platform, episodes]
              .filter(Boolean)
              .join(' · ')}
          </span>
          <span>{tile.score ? <strong>{tile.score.toFixed(1)}</strong> : '暂无评分'}</span>
        </p>
      </div>
    </a>
  );
}

function Single({ id }: { id: string }) {
  const { phase, client, bulk, panel, open, write, say, settleBulk, locked } = useWatchlists();
  const [view, setView] = useView('list:' + id, {
    filters: noFilters,
    page: 1,
    size: PAGE,
    open: false,
  });
  const { filters } = view;
  const scope = 'list:' + id,
    picking = bulk?.scope === scope,
    size = picking ? (client?.capabilities.maxSubjects ?? 100) : PAGE;
  // 进出批量整理时每页数量会变，让原来看到的那部番仍在当前页。
  const at = samePlace(view.page, view.size, size);
  const turn = (page: number) => setView({ page, size });
  const { data, error, loading, reload } = useList<Results>(
    scope,
    JSON.stringify([filters, at, size]),
    (c, signal) =>
      c.items(id, { ...pickQuery(filters), sort: filters.sort, page: at, limit: size }, signal),
  );
  useClamp(data, loading, at, size, turn);
  useHold(data?.items, picking);
  const change = (patch: Partial<Filters>) =>
    setView({ filters: { ...filters, ...patch }, page: 1, size });
  // 首次输入还在等待查询时，filters.q 仍为空。显式重置搜索框，同时取消计时。
  const [reset, setReset] = useState(0);
  const clear = (keepStatus = true) => {
    setReset((n) => n + 1);
    change(keepStatus ? { ...noFilters, status: filters.status } : noFilters);
  };
  const [drawing, setDrawing] = useState(false);
  const list = data?.list;
  // 随机结果只在发起时的页面和条件下有效。离开、换条件、开弹窗或开始选番后，
  // 迟到的结果和错误都丢弃，不再跳页。
  const turnId = useRef(0);
  const conditions = JSON.stringify(pickQuery(filters)),
    interrupted = !!panel || picking;
  useEffect(
    () => () => {
      turnId.current++;
      setDrawing(false);
    },
    [conditions, interrupted],
  );
  async function draw() {
    if (!client || drawing) return;
    const mine = ++turnId.current;
    const stale = () => mine !== turnId.current || location.hash !== listUrl(id);
    setDrawing(true);
    try {
      const { item } = await client.pick(id, pickQuery(filters));
      if (stale()) return;
      if (item) location.hash = `#/subject/${item.id}`;
      else say('当前条件下没有可以挑的番剧，放宽条件再试试。');
    } catch (e) {
      if (!stale() && (e as Error).name !== 'AbortError')
        say(explain(e as Failure), { failed: true });
    } finally {
      if (mine === turnId.current) setDrawing(false);
    }
  }
  if (error?.code === 'NOT_FOUND')
    return (
      <Frame>
        <Empty title="这张片单不存在或已删除">
          <a className="button button-outline" href={listUrl()}>
            回到全部片单
          </a>
        </Empty>
      </Frame>
    );
  if (!data || !list)
    return (
      <Frame>
        {error ? <ErrorNotice message={explain(error)} retry={reload} /> : <PosterGridSkeleton />}
      </Frame>
    );
  const brief = { id: list.id, name: list.name, version: list.version };
  const editable = phase === 'enabled';
  const summary = filterSummary(filters);
  const items: Picked[] = data.items.map((t) =>
    t.restricted
      ? { id: t.id, title: '暂不可见的作品', hidden: true }
      : { id: t.id, title: titleOf(t) },
  );
  function remove(ids: string[]) {
    if (!client) return;
    void write(
      () => client.changes([{ listId: id, expectedVersion: list!.version, remove: ids }]),
      {
        saved: (r) => {
          settleBulk(ids);
          say(`已移出 ${r.affected[0].removed} 部番剧`, { undo: undoOf(r) });
        },
        refused: (e) => {
          say(explain(e), { failed: true });
          reload();
        },
      },
    );
  }
  const add = editable && (
    <Button disabled={locked} onClick={() => open({ kind: 'add', list: brief })}>
      <Plus size={18} aria-hidden="true" />
      添加番剧
    </Button>
  );
  return (
    <>
      <div className="wl-head">
        <a className="link-button" href={listUrl()}>
          <ChevronLeft size={16} aria-hidden="true" /> 全部片单
        </a>
        <div className="wl-head-row">
          <MascotArt id={list.mascot} size={56} />
          <h1 className="page-title">{list.name}</h1>
          {editable && (
            <button
              type="button"
              className="wl-round"
              aria-label="编辑片单"
              onClick={() => open({ kind: 'edit', list })}
            >
              <Pencil size={16} aria-hidden="true" />
            </button>
          )}
          {list.total > 0 && add}
        </div>
        <p className="wl-head-note">
          {list.description && <span>{list.description}</span>}
          <Private />
        </p>
      </div>
      <div className="library-body wl-list">
        <ReadOnly />
        {error && <ErrorNotice message={explain(error)} retry={reload} />}
        {list.total === 0 ? (
          <Empty title="片单里还没有番剧">{add}</Empty>
        ) : (
          <>
            <div className="wl-status">
              <div className="choice-row status-row" role="group" aria-label="按状态筛选">
                {([['', '全部'], ...STATUSES] as [Filters['status'], string][]).map(
                  ([value, label]) => (
                    <button
                      type="button"
                      key={label}
                      aria-pressed={filters.status === value}
                      onClick={() => change({ status: value })}
                    >
                      {label}
                      <span className="count-badge">
                        {value ? data.statusCounts[value] : list.total}
                      </span>
                    </button>
                  ),
                )}
              </div>
              <div className="wl-status-tools">
                <Button
                  variant="outline"
                  className="wl-filter-toggle"
                  aria-expanded={view.open}
                  onClick={() => setView({ open: !view.open })}
                >
                  <SlidersHorizontal size={17} aria-hidden="true" />
                  {view.open ? '收起筛选' : '筛选与搜索'}
                </Button>
                <BulkToggle scope={scope} disabled={!data.items.length} />
              </div>
            </div>
            {!view.open && summary.length > 0 && (
              <p className="wl-summary">
                <strong>{summary.join(' · ')}</strong>
                <button
                  type="button"
                  className="link-button"
                  onClick={() => clear()}
                >
                  清除条件
                </button>
              </p>
            )}
            <div className={`wl-filter-slot${view.open ? ' is-open' : ''}`}>
              <FilterPanel
                filters={filters}
                facets={data.facets}
                change={change}
                reset={reset}
                clear={() => clear()}
              />
            </div>
            <div className="wl-bar">
              <strong aria-live="polite">
                显示 {data.total} / {list.total} 部
              </strong>
              {!picking && data.total > 0 && (
                <button
                  type="button"
                  className="link-button"
                  disabled={drawing}
                  onClick={() => void draw()}
                >
                  <Shuffle size={16} aria-hidden="true" /> 帮我挑一部
                </button>
              )}
            </div>
            {data.items.length ? (
              <div className="catalog-grid" aria-busy={loading}>
                {data.items.map((tile, i) => (
                  <PickCell key={tile.id} scope={scope} item={items[i]} quick={!tile.restricted}>
                    <TileCard tile={tile} status={!filters.status} />
                  </PickCell>
                ))}
              </div>
            ) : loading ? (
              <PosterGridSkeleton />
            ) : (
              <Empty title="没有符合条件的番剧">
                {isFiltered(filters) && (
                  <Button variant="outline" onClick={() => clear(false)}>
                    清空筛选
                  </Button>
                )}
              </Empty>
            )}
            <Pager page={at} size={size} total={data.total} onPage={turn} />
          </>
        )}
      </div>
      <BulkBar scope={scope} items={items} onRemove={remove} />
    </>
  );
}

function Frame({ children }: { children: ReactNode }) {
  return (
    <>
      <div className="library-head pass">
        <h1 className="page-title">我的追番</h1>
        <LibraryTabs mode="watchlists" />
      </div>
      <div className="library-body">{children}</div>
    </>
  );
}

/** 旧站、已关闭或未登录时回到原来的追番页，由 fallback 显示。 */
export default function WatchlistsPage({ id, fallback }: { id: string; fallback: ReactNode }) {
  const { phase, error, refresh } = useWatchlists();
  const account = useAccount();
  const gone = phase === 'absent' || phase === 'off';
  useEffect(() => {
    if (gone) location.replace('#/library');
  }, [gone]);
  if (gone || (account.status === 'ready' && !account.canPersonal)) return fallback;
  return (
    <section className="library-page wl-page">
      {phase === 'error' ? (
        <Frame>
          <ErrorNotice message={error} retry={refresh} />
        </Frame>
      ) : phase === 'enabled' || phase === 'readOnly' ? (
        id ? (
          <Single key={id} id={id} />
        ) : (
          <Home />
        )
      ) : (
        <Frame>{id ? <PosterGridSkeleton /> : <DeckSkeleton />}</Frame>
      )}
    </section>
  );
}
