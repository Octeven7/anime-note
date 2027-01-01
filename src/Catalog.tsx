import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Search, ChevronDown, X, Plus, Minus, Tag, SlidersHorizontal } from 'lucide-react';
import { api, useRemote } from './lib/api';
import type { Page, Subject } from './types';
import { Button } from './components/ui/button';
import { Poster, Empty, ErrorNotice, PosterGridSkeleton } from './components/common';
import { stepYear, scoreRangeError } from './lib/catalogFilters';
import { isNoiseTag } from './components/tags';
import { slideFrom, still } from './motion/core';
import { readCatalogPreview, saveCatalogPreview } from './lib/catalogPreview';
import { useWatchlists } from './watchlists/context';
import { BulkBar, BulkToggle, PickCell } from './watchlists/parts';
import { samePlace, titleOf } from './watchlists/model';
import { useHold } from './watchlists/useHold';
import { useSeen } from './lib/seenLists';

const STATUS_LABEL: Record<string, string> = {
  wish: '想看',
  doing: '在看',
  done: '看完',
  hold: '搁置',
  dropped: '弃番',
};
const QUARTERS = ['冬', '春', '夏', '秋'];
const CATEGORIES = ['TV', 'OVA', '剧场版', '短片', 'WEB', '动态漫画'];
const SORTS: [string, string][] = [
  ['score', '评分'],
  ['votes', '评分人数'],
  ['date', '首播日期'],
  ['name', '名称'],
];
// 空字符串表示自动排序：请求省略 sort，有关键词时后端按相关性，无关键词时按评分。
const RELEVANCE: [string, string] = ['', '相关性'];
function sortLabel(sort: string, hasKeyword: boolean) {
  if (!sort) return hasKeyword ? RELEVANCE[1] : '评分';
  return SORTS.find(([v]) => v === sort)?.[1] || '评分';
}
const RECENT_KEY = 'paper-screen:recent-searches';
const MAX_TAGS = 10;
/** 点标签后整页按新条件重新挂载，点之前的位置记在外面，新页面从这里接着跳。 */
let tagSpots: { at: number; hop: string; spots: Map<string, DOMRect> } | null = null;

type GridSubject = Pick<
  Subject,
  | 'id'
  | 'bangumi_id'
  | 'name'
  | 'name_cn'
  | 'air_date'
  | 'image_url'
  | 'score'
  | 'rating_count'
  | 'status'
  | 'watched'
  | 'myScore'
>;
export function SubjectGrid({ items, held = false }: { items: GridSubject[]; held?: boolean }) {
  return (
    <div className={`catalog-grid${held ? ' is-held' : ''}`} aria-busy={held || undefined}>
      {items.map((s, index) => (
        <PickCell key={s.id} scope="catalog" item={{ id: s.id, title: titleOf(s) }} quick>
          <a className="catalog-card" href={`#/subject/${s.id}`}>
            <div className="catalog-poster">
              <Poster
                url={s.image_url}
                bangumiId={s.bangumi_id}
                subjectId={s.id}
                title={s.name_cn || s.name}
                priority={index < 5}
              />
              {s.status && (
                <span className={`status-sticker status-${s.status}`}>
                  {STATUS_LABEL[s.status]}
                </span>
              )}
            </div>
            <div className="catalog-card-body">
              <h2 className="line-clamp-2">{s.name_cn || s.name}</h2>
              <p className="catalog-card-meta">
                <span>{s.air_date?.slice(0, 4) || '年份待定'}</span>
                <span>
                  {s.score === null || s.score === 0 ? (
                    '暂无评分'
                  ) : (
                    <>
                      <strong>{s.score.toFixed(1)}</strong>
                      {s.rating_count !== null && (
                        <span className="catalog-card-votes">
                          {` · ${s.rating_count.toLocaleString()} 人`}
                        </span>
                      )}
                    </>
                  )}
                </span>
              </p>
              {s.status && (
                <p className="catalog-card-mine">
                  {STATUS_LABEL[s.status]}
                  {(s.status === 'doing' || s.status === 'hold') && ` · 已看 ${s.watched || 0} 集`}
                  {s.myScore !== null && s.myScore !== undefined ? ` · 我的评分 ${s.myScore}` : ''}
                </p>
              )}
            </div>
          </a>
        </PickCell>
      ))}
    </div>
  );
}

function readRecent(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    return Array.isArray(list) ? list.filter((x) => typeof x === 'string').slice(0, 6) : [];
  } catch {
    return [];
  }
}
function rememberSearch(text: string) {
  try {
    const next = [text, ...readRecent().filter((x) => x !== text)].slice(0, 6);
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {}
}

type Panel = 'year' | 'quarter' | 'category' | 'score' | 'votes' | 'sort' | null;
const DEFAULT_MIN_VOTES = 100;
const PAGE = 25;

export default function Catalog({
  query,
  navigate,
}: {
  query: string;
  navigate: (url: string) => void;
}) {
  const p = new URLSearchParams(query);
  const [q, setQ] = useState(p.get('q') || ''),
    [year, setYear] = useState(p.get('year') || ''),
    [quarters, setQuarters] = useState<number[]>([
      ...new Set(
        p
          .getAll('quarter')
          .map(Number)
          .filter((n) => [1, 2, 3, 4].includes(n)),
      ),
    ]),
    [category, setCategory] = useState(p.get('category') || ''),
    [score, setScore] = useState(p.get('minScore') || ''),
    [maxScore, setMaxScore] = useState(p.get('maxScore') || ''),
    [votes, setVotes] = useState(p.get('minVotes') ?? ''),
    [tags, setTags] = useState<string[]>(p.getAll('tag')),
    [tagDraft, setTagDraft] = useState(''),
    [sort, setSort] = useState(p.get('sort') || ''),
    [panel, setPanel] = useState<Panel>(null),
    [sheetOpen, setSheetOpen] = useState(false),
    [filterError, setFilterError] = useState(''),
    [suggestOpen, setSuggestOpen] = useState(false),
    [recent, setRecent] = useState(readRecent);
  const searchRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!suggestOpen) return;
    const close = (e: MouseEvent) => {
      if (!searchRef.current?.contains(e.target as Node)) setSuggestOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [suggestOpen]);

  const effective = new URLSearchParams(query);
  // 批量整理时每页 100 部。地址里的页码仍按每页 25 部，退出后回到同一位置。
  const { bulk, client } = useWatchlists();
  const size = bulk?.scope === 'catalog' ? (client?.capabilities.maxSubjects ?? 100) : PAGE;
  effective.set('limit', String(size));
  if (size !== PAGE)
    effective.set('page', String(samePlace(Number(p.get('page')) || 1, PAGE, size)));
  const isHome = effective.toString() === 'limit=25';
  const [preview] = useState(() => (isHome ? readCatalogPreview() : null));
  const result = useRemote<Page<Subject>>(effective.toString(), async (signal) => {
    // StrictMode discards its first mount before this microtask runs.
    await Promise.resolve();
    signal.throwIfAborted();
    const data = await api<Page<Subject>>(`/api/catalog?${effective}`, { signal });
    if (isHome && !signal.aborted) saveCatalogPreview(data);
    return data;
  });
  const seen = useSeen(`catalog:${effective}`, result.data);
  const visiblePage = result.data ?? (result.loading ? (seen ?? preview) : null);
  useHold(visiblePage?.items, size !== PAGE);
  const page = result.data?.page || Number(p.get('page') || 1);

  const selectedQuarters = year && quarters.length < 4 ? quarters : [];

  function apply(next: { tags?: string[]; q?: string } = {}) {
    const error = scoreRangeError(score, maxScore);
    setFilterError(error);
    if (error) return false;
    const text = (next.q ?? q).trim();
    const params = new URLSearchParams();
    if (text) params.set('q', text);
    if (year) params.set('year', year);
    for (const quarter of selectedQuarters) params.append('quarter', String(quarter));
    if (category) params.set('category', category);
    if (score) params.set('minScore', score);
    if (maxScore) params.set('maxScore', maxScore);
    if (votes !== '') params.set('minVotes', votes);
    for (const t of next.tags ?? tags) params.append('tag', t);
    if (sort) params.set('sort', sort);
    if (text) {
      rememberSearch(text);
      setRecent(readRecent());
    }
    navigate(`/catalog?${params}`);
    return true;
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    setSuggestOpen(false);
    apply();
  }
  const tagRow = useRef<HTMLDivElement>(null);
  const rememberTags = (hop: string) => {
    const spots = new Map<string, DOMRect>();
    tagRow.current
      ?.querySelectorAll<HTMLElement>('[data-tag]')
      .forEach((el) => spots.set(el.dataset.tag!, el.getBoundingClientRect()));
    tagSpots = { at: performance.now(), hop, spots };
  };
  function addTag(raw: string) {
    const t = raw.replace(/^#/, '').trim();
    if (!t || t.length > 50 || tags.includes(t) || tags.length >= MAX_TAGS) return;
    rememberTags(t);
    const next = [...tags, t];
    setTags(next);
    setTagDraft('');
    apply({ tags: next });
  }
  function removeTag(t: string) {
    rememberTags(t);
    const next = tags.filter((x) => x !== t);
    setTags(next);
    apply({ tags: next });
  }
  function closePanel() {
    if (apply()) setPanel(null);
  }
  const toggle = (name: Exclude<Panel, null>) => {
    if (name === 'quarter' && !year) {
      setPanel('year');
      return;
    }
    setPanel((cur) => (cur === name ? null : name));
  };
  const quarterLabel = !year
    ? '先选年份'
    : quarters.length === 0 || quarters.length === 4
      ? '全年'
      : quarters
          .slice()
          .sort()
          .map((n) => QUARTERS[n - 1])
          .join('·');
  const hasKeyword = !!q.trim();
  const scoreLabel = score || maxScore ? `${score || 0} – ${maxScore || 10}` : '不限';
  // 站内找番默认至少 100 人评分，显式传入的值优先。
  const appliedVotes = p.get('minVotes');
  const effectiveVotes = appliedVotes !== null ? Number(appliedVotes) : DEFAULT_MIN_VOTES;
  const votesLabel = votes === '0' ? '不限' : `≥ ${votes || DEFAULT_MIN_VOTES}`;
  const chips: [Exclude<Panel, null | 'sort'>, string, string, boolean][] = [
    ['year', '年份', year || '不限', !!year],
    ['quarter', '季度', quarterLabel, selectedQuarters.length > 0],
    ['category', '类型', category || '全部', !!category],
    ['score', '评分', scoreLabel, !!(score || maxScore)],
    ['votes', '评分人数', votesLabel, votes !== ''],
  ];
  const tagQuery = tagDraft.trim().replace(/^#/, '').slice(0, 50);
  const [matchedTags, setMatchedTags] = useState<{ query: string; tags: string[] } | null>(null);
  const canLookupTags = !!result.data && tags.length < MAX_TAGS;
  useEffect(() => {
    if (!canLookupTags) return;
    const controller = new AbortController();
    // Show the catalog first and avoid a request for each keystroke.
    const timer = setTimeout(() => {
      void api<{ items: { tag: string }[] }>(
        `/api/catalog/tags?${new URLSearchParams({ q: tagQuery })}`,
        { signal: controller.signal },
      )
        .then(({ items }) => {
          if (!controller.signal.aborted)
            setMatchedTags({ query: tagQuery, tags: items.map(({ tag }) => tag) });
        })
        .catch(() => {
          // Keep the current-page suggestions available if the lookup fails.
        });
    }, 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [canLookupTags, tagQuery]);
  const suggestions =
    canLookupTags && matchedTags?.query === tagQuery
      ? matchedTags.tags.filter((tag) => !tags.includes(tag) && !isNoiseTag(tag)).slice(0, 6)
      : undefined;
  const suggestedTags =
    suggestions ??
    (() => {
      const counts = new Map<string, number>();
      for (const s of result.data?.items || [])
        for (const t of s.tags || [])
          if (!tags.includes(t) && !isNoiseTag(t) && t.length <= 8)
            counts.set(t, (counts.get(t) || 0) + 1);
      return [...counts]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([t]) => t);
    })();
  const hopped = useRef(new Set<string>());
  useLayoutEffect(() => {
    const from = tagSpots;
    if (!from || performance.now() - from.at > 700 || still()) return;
    tagRow.current?.querySelectorAll<HTMLElement>('[data-tag]').forEach((el) => {
      const tag = el.dataset.tag!,
        a = from.spots.get(tag);
      if (!a || hopped.current.has(tag)) return;
      hopped.current.add(tag);
      const b = el.getBoundingClientRect();
      slideFrom(el, a.left - b.left, a.top - b.top, tag === from.hop, 220);
    });
  }, [tags.join('\n'), suggestedTags.join('\n')]);
  const typed = q.trim().replace(/^#/, '');
  function renderPanel(name: Exclude<Panel, null>) {
    switch (name) {
      case 'year':
        return (
          <>
            <span className="filter-panel-label">首播年份</span>
            <span className="stepper">
              <button
                type="button"
                aria-label="减少首播年份"
                onClick={() => setYear(stepYear(year, -1))}
              >
                <Minus size={16} />
              </button>
              <input
                aria-label="首播年份"
                inputMode="numeric"
                placeholder="不限"
                value={year}
                onChange={(e) => setYear(e.target.value.replace(/\D/g, '').slice(0, 4))}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                    event.preventDefault();
                    setYear(stepYear(year, event.key === 'ArrowUp' ? 1 : -1));
                  }
                }}
              />
              <button
                type="button"
                aria-label="增加首播年份"
                onClick={() => setYear(stepYear(year, 1))}
              >
                <Plus size={16} />
              </button>
            </span>
            <button
              type="button"
              className="link-button"
              onClick={() => {
                setYear('');
                setQuarters([]);
              }}
            >
              不限年份
            </button>
          </>
        );
      case 'quarter':
        return (
          <>
            <span className="filter-panel-label">季度</span>
            <span className="choice-row">
              {QUARTERS.map((label, i) => (
                <button
                  type="button"
                  key={label}
                  aria-pressed={quarters.includes(i + 1)}
                  onClick={() =>
                    setQuarters((list) =>
                      list.includes(i + 1) ? list.filter((n) => n !== i + 1) : [...list, i + 1],
                    )
                  }
                >
                  {label}
                </button>
              ))}
            </span>
          </>
        );
      case 'category':
        return (
          <>
            <span className="filter-panel-label">类型</span>
            <span className="choice-row">
              {['', ...CATEGORIES].map((c) => (
                <button
                  type="button"
                  key={c || 'all'}
                  aria-pressed={category === c}
                  onClick={() => setCategory(c)}
                >
                  {c || '全部'}
                </button>
              ))}
            </span>
          </>
        );
      case 'score':
        return (
          <>
            <span className="filter-panel-label">Bangumi 评分</span>
            <span className="range-inputs">
              <input
                aria-label="最低评分"
                inputMode="decimal"
                placeholder="0"
                value={score}
                onChange={(e) => {
                  setScore(e.target.value);
                  setFilterError('');
                }}
              />
              <span aria-hidden="true">–</span>
              <input
                aria-label="最高评分"
                inputMode="decimal"
                placeholder="10"
                value={maxScore}
                onChange={(e) => {
                  setMaxScore(e.target.value);
                  setFilterError('');
                }}
              />
            </span>
          </>
        );
      case 'votes':
        return (
          <>
            <span className="filter-panel-label">评分人数门槛</span>
            <label className="votes-field">
              至少
              <input
                aria-label="至少评分人数"
                inputMode="numeric"
                placeholder={String(DEFAULT_MIN_VOTES)}
                value={votes}
                onChange={(e) => setVotes(e.target.value.replace(/\D/g, '').slice(0, 9))}
              />
              人
            </label>
            <span className="choice-row">
              {[0, 100, 500, 1000, 5000].map((n) => (
                <button
                  type="button"
                  key={n}
                  aria-pressed={votes === String(n)}
                  onClick={() => setVotes(String(n))}
                >
                  {n === 0 ? '不限' : n.toLocaleString()}
                </button>
              ))}
            </span>
            {votes !== '' && (
              <button type="button" className="link-button" onClick={() => setVotes('')}>
                恢复默认
              </button>
            )}
          </>
        );
      case 'sort':
        return (
          <>
            <span className="filter-panel-label">排序</span>
            <span className="choice-row">
              {(hasKeyword ? [RELEVANCE, ...SORTS] : SORTS).map(([value, label]) => (
                <button
                  type="button"
                  key={value || 'relevance'}
                  aria-pressed={sort === value || (!sort && !hasKeyword && value === 'score')}
                  onClick={() => setSort(value)}
                >
                  {label}
                </button>
              ))}
            </span>
          </>
        );
    }
  }

  return (
    <section className="catalog-page pass">
      <div className="catalog-hero pass">
        <h1 className="page-title">今天想看点什么？</h1>
        <div className="catalog-search-wrap" ref={searchRef}>
          <form className="catalog-search" onSubmit={submit} role="search">
            <Search size={22} aria-hidden="true" />
            <input
              aria-label="搜索番剧"
              placeholder="番名、别名或标签文字…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onFocus={() => setSuggestOpen(true)}
              onKeyDown={(e) => e.key === 'Escape' && setSuggestOpen(false)}
            />
            <Button type="submit" className="button-blue">
              搜索
            </Button>
          </form>
          {suggestOpen && (recent.length > 0 || typed) && (
            <div className="search-suggest drop-in">
              {typed && (
                <div className="suggest-group">
                  <button type="button" className="suggest-row" onClick={() => apply()}>
                    <Search size={16} aria-hidden="true" />
                    搜索包含「{typed}」的番名、别名或标签
                  </button>
                  <button
                    type="button"
                    className="suggest-row suggest-tag"
                    disabled={tags.includes(typed) || tags.length >= MAX_TAGS}
                    onClick={() => {
                      setQ('');
                      setSuggestOpen(false);
                      addTag(typed);
                    }}
                  >
                    <Tag size={16} aria-hidden="true" />
                    按标签 #{typed} 精确筛选
                  </button>
                </div>
              )}
              {recent.length > 0 && (
                <div className="suggest-group">
                  <span className="suggest-label">最近搜索</span>
                  <div className="suggest-chips">
                    {recent.map((r) => (
                      <button
                        type="button"
                        key={r}
                        onClick={() => {
                          setQ(r);
                          setSuggestOpen(false);
                          apply({ q: r });
                        }}
                      >
                        {r}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="filter-card card">
        <button
          type="button"
          className="filter-summary"
          aria-expanded={sheetOpen}
          onClick={() => setSheetOpen(true)}
        >
          <SlidersHorizontal size={20} aria-hidden="true" />
          <span className="filter-summary-text">
            <strong>筛选与排序</strong>
            <span>
              {chips
                .filter(([, , , on]) => on)
                .map(([, label, value]) => `${label} ${value}`)
                .concat(`按${sortLabel(sort, hasKeyword)}`)
                .join(' · ')}
            </span>
          </span>
          {chips.some(([, , , on]) => on) && (
            <span className="filter-count">{chips.filter(([, , , on]) => on).length}</span>
          )}
        </button>
        <div className="filter-row filter-chips-row">
          <span className="filter-title">筛选</span>
          {chips.map(([name, label, value, on]) => (
            <button
              type="button"
              key={name}
              className={`filter-chip${on ? ' is-set' : ''}${panel === name ? ' is-open' : ''}`}
              aria-expanded={panel === name}
              onClick={() => toggle(name)}
            >
              <span className="filter-chip-key">{label}</span>
              {value}
              <ChevronDown size={14} aria-hidden="true" />
            </button>
          ))}
          <span className="filter-spacer" />
          <button
            type="button"
            className={`filter-chip${panel === 'sort' ? ' is-open' : ''}`}
            aria-expanded={panel === 'sort'}
            onClick={() => toggle('sort')}
          >
            <span className="filter-chip-key">排序</span>
            {sortLabel(sort, hasKeyword)}
            <ChevronDown size={14} aria-hidden="true" />
          </button>
        </div>

        {panel && (
          <div className="filter-panel filter-popover drop-in" key={panel}>
            {renderPanel(panel)}
            <span className="filter-spacer" />
            <Button type="button" className="button-blue" onClick={closePanel}>
              完成
            </Button>
          </div>
        )}
        {sheetOpen && (
          <div className="sheet-backdrop" onClick={() => setSheetOpen(false)}>
            <div
              className="filter-sheet"
              role="dialog"
              aria-modal="true"
              aria-label="筛选与排序"
              onClick={(e) => e.stopPropagation()}
            >
              <span className="sheet-handle" aria-hidden="true" />
              <div className="sheet-head">
                <h2 className="font-display">筛选与排序</h2>
                <button type="button" className="link-button" onClick={() => navigate('/catalog')}>
                  全部重置
                </button>
              </div>
              {(['year', 'quarter', 'category', 'score', 'votes', 'sort'] as const).map((name) => (
                <div className="sheet-section" key={name}>
                  {renderPanel(name)}
                </div>
              ))}
              {filterError && (
                <p role="alert" className="filter-error">
                  {filterError}
                </p>
              )}
              <Button
                type="button"
                className="button-blue"
                onClick={() => {
                  if (apply()) setSheetOpen(false);
                }}
              >
                查看结果
              </Button>
            </div>
          </div>
        )}
        {filterError && !sheetOpen && (
          <p role="alert" className="filter-error">
            {filterError}
          </p>
        )}

        <div ref={tagRow} className={`filter-row tag-row${tags.length ? ' has-tags' : ''}`}>
          <span className="filter-title">标签</span>
          {tags.map((t) => (
            <button
              type="button"
              key={t}
              className="sticker tag-chip"
              data-tag={t}
              aria-label={`移除标签 ${t}`}
              onClick={() => removeTag(t)}
            >
              #{t}
              <X size={14} aria-hidden="true" />
            </button>
          ))}
          {tags.length < MAX_TAGS && (
            <form
              className="tag-add"
              onSubmit={(e) => {
                e.preventDefault();
                addTag(tagDraft);
              }}
            >
              <input
                aria-label="添加标签"
                placeholder="+ 添加标签"
                value={tagDraft}
                onChange={(e) => setTagDraft(e.target.value)}
              />
            </form>
          )}
          {suggestedTags.length > 0 && (
            <span className="filter-hint">
              {suggestions ? (tagQuery ? '相关标签：' : '热门标签：') : '当前结果里常见：'}
            </span>
          )}
          {suggestedTags.map((t) => (
            <button
              type="button"
              key={t}
              data-tag={t}
              className="tag-suggest"
              onClick={() => addTag(t)}
            >
              + {t}
            </button>
          ))}
          {(tags.length > 0 || query) && (
            <button type="button" className="link-button" onClick={() => navigate('/catalog')}>
              清除全部条件
            </button>
          )}
        </div>
      </div>

      <div className="results-heading">
        <h2 className="font-display">
          {visiblePage ? `找到 ${visiblePage.total.toLocaleString()} 部动画` : '正在检索资料库……'}
        </h2>
        <BulkToggle scope="catalog" disabled={!result.data?.items.length} />
        {effectiveVotes > 0 && (
          <span>
            {appliedVotes === null
              ? `默认只显示评分人数 ≥ ${DEFAULT_MIN_VOTES} 的作品`
              : `只显示评分人数 ≥ ${effectiveVotes.toLocaleString()} 的作品`}
          </span>
        )}
      </div>
      {result.error ? (
        <ErrorNotice message={result.error} retry={result.reload} />
      ) : result.loading && !visiblePage ? (
        <PosterGridSkeleton />
      ) : visiblePage?.items.length ? (
        <>
          <SubjectGrid items={visiblePage.items} held={!result.data} />
          <div className="pagination">
            <Button
              variant="outline"
              disabled={page <= 1}
              onClick={() => {
                const next = new URLSearchParams(query);
                next.set('page', String(samePlace(page - 1, size, PAGE)));
                navigate(`/catalog?${next}`);
              }}
            >
              上一页
            </Button>
            <span>
              第 {page} / {Math.max(1, Math.ceil(visiblePage.total / size))} 页
            </span>
            <Button
              variant="outline"
              disabled={page * size >= visiblePage.total}
              onClick={() => {
                const next = new URLSearchParams(query);
                next.set('page', String(samePlace(page + 1, size, PAGE)));
                navigate(`/catalog?${next}`);
              }}
            >
              下一页
            </Button>
          </div>
        </>
      ) : (
        <Empty
          title="没有找到匹配的番剧"
          description="试试其他名称，或放宽年份、标签和评分限制。"
        />
      )}
      <BulkBar
        scope="catalog"
        items={(result.data?.items ?? []).map((s) => ({ id: s.id, title: titleOf(s) }))}
      />
    </section>
  );
}
