import { useState } from 'react';
import { PenLine, Search } from 'lucide-react';
import { api, useRemote, formatDate } from './lib/api';
import { Button } from './components/ui/button';
import { Empty, ErrorNotice, Skeleton, Poster } from './components/common';
import { NoteCard } from './components/NoteCard';
import type { Page, Subject, Note } from './types';
import { noteTitle } from './lib/noteTitle';
import { useAccount, usePersonalScope } from './components/Account';
import { QuickRecordDialog } from './components/QuickRecord';
import { Onboarding } from './components/Onboarding';

function NoteIndexRow({
  note,
  revision,
  onChanged,
  onEdit,
  onDeleted,
}: {
  note: Note;
  revision: number;
  onChanged: () => void;
  onEdit: (note: Note) => void;
  onDeleted?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const full = useRemote<Note | null>(
    `${note.id}:${open}:${revision}`,
    (signal, ctx) =>
      open
        ? api(`/api/me/notes/${note.id}`, { signal, accountId: ctx.accountId })
        : Promise.resolve(null),
    usePersonalScope(),
  );
  return (
    <details className="note-index-row" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <span className="note-episode-label">
          {note.scope === 'overall' ? '总评' : `第 ${note.episode?.sort ?? '?'} 话`}
        </span>
        <span>{noteTitle(note)}</span>
      </summary>
      {open &&
        (full.loading ? (
          <Skeleton />
        ) : full.error ? (
          <ErrorNotice message={full.error} retry={full.reload} />
        ) : (
          full.data && (
            <NoteCard
              hideTitle
              note={full.data}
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
}) {
  const [q, setQ] = useState(''),
    [active, setActive] = useState(''),
    [page, setPage] = useState(1);
  const params = new URLSearchParams({ page: String(page), limit: '20' });
  if (subjectId) params.set('subjectId', subjectId);
  if (episodeId) params.set('episodeId', episodeId);
  if (scope) params.set('scope', scope);
  if (active) params.set('q', active);
  if (meaningfulOnly) params.set('meaningful', 'true');
  if (compact) params.set('view', 'index');
  const result = useRemote<Page<Note>>(
    `${params}:${revision}`,
    (signal, ctx) => api(`/api/me/notes?${params}`, { signal, accountId: ctx.accountId }),
    usePersonalScope(),
  );
  return (
    <>
      {searchable && (
        <form
          className="note-search"
          onSubmit={(e) => {
            e.preventDefault();
            setActive(q);
            setPage(1);
          }}
        >
          <label className="search-box">
            <Search size={17} />
            <input
              aria-label="搜索笔记正文"
              placeholder="搜索标题、正文与名场面……"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </label>
          <Button variant="outline" type="submit">
            检索
          </Button>
        </form>
      )}
      {result.error ? (
        <ErrorNotice message={result.error} retry={result.reload} />
      ) : result.loading ? (
        <Skeleton />
      ) : result.data?.items.length ? (
        result.data.items.map((n) =>
          compact ? (
            <NoteIndexRow
              key={n.id}
              note={n}
              revision={revision}
              onEdit={onEdit}
              onDeleted={() => onDeleted?.(n.id)}
              onChanged={() => {
                result.reload();
                onChanged();
              }}
            />
          ) : (
            <NoteCard
              key={n.id}
              note={n}
              onDeleted={() => onDeleted?.(n.id)}
              onEdit={onEdit}
              onChanged={() => {
                result.reload();
                onChanged();
              }}
            />
          ),
        )
      ) : compact ? (
        <p className="empty-index">
          {active
            ? '没有找到匹配的记录。'
            : scope === 'overall'
              ? '还没有文字记录。评分无需写总评，想写时再留下感想。'
              : '还没有单集笔记，想记录时再留下感想。'}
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
  if (selected)
    return (
      <>
        <Button variant="outline" className="small" onClick={() => setSelected(null)}>
          ← 返回番剧{contentName}
        </Button>
        <h2 className="section-heading notes-subject-title">{selected.name_cn || selected.name}</h2>
        <NoteList
          key={selected.id}
          subjectId={selected.id}
          scope={scope}
          compact
          revision={revision}
          onChanged={onChanged}
          onEdit={onEdit}
        />
      </>
    );
  return (
    <>
      <form
        className="note-search"
        onSubmit={(event) => {
          event.preventDefault();
          setActive(q.trim());
          setPage(1);
        }}
      >
        <label className="search-box">
          <Search size={17} />
          <input
            aria-label="搜索笔记正文"
            placeholder="搜索标题、正文与名场面……"
            value={q}
            onChange={(event) => setQ(event.target.value)}
          />
        </label>
        <Button variant="outline" type="submit">
          检索
        </Button>
      </form>
      {result.error ? (
        <ErrorNotice message={result.error} retry={result.reload} />
      ) : result.loading ? (
        <Skeleton />
      ) : result.data?.items.length ? (
        <div className="note-subject-grid">
          {result.data.items.map((subject) => (
            <button
              className="note-subject-card"
              key={subject.id}
              onClick={() => setSelected(subject)}
              aria-label={`${subject.name_cn || subject.name}，${isReview ? '总评' : `${subject.noteCount} 条笔记`}，查看详情`}
            >
              <Poster
                url={subject.image_url}
                bangumiId={subject.bangumi_id}
                title={subject.name_cn || subject.name}
              />
              <span className="note-subject-info">
                <strong>{subject.name_cn || subject.name}</strong>
                {!isReview && <span>记录了 {subject.noteCount} 条笔记</span>}
                <small>最近记录 {formatDate(subject.latestNoteAt)}</small>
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
const STATUSES: [string, string][] = [
  ['', '全部'],
  ['doing', '在看'],
  ['wish', '想看'],
  ['done', '看完'],
  ['hold', '搁置'],
  ['dropped', '弃番'],
];
const STATUS_LABEL = Object.fromEntries(STATUSES.slice(1)) as Record<string, string>;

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
function ShelfGrid({ items, onQuick }: { items: Shelf['items']; onQuick: (s: ShelfItem) => void }) {
  return (
    <div className="catalog-grid shelf-grid">
      {items.map((s, index) => {
        const progress = shelfProgress(s.watched, s.totalEpisodes);
        return (
          <div className="shelf-item" key={s.id}>
            <a className="catalog-card shelf-card" href={`#/subject/${s.id}`}>
              <div className="catalog-poster">
                <Poster
                  url={s.image_url}
                  bangumiId={s.bangumi_id}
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
                <h2 className="line-clamp-2" title={s.name_cn || s.name}>
                  {s.name_cn || s.name}
                </h2>
                {(s.status === 'doing' || s.status === 'hold') && (
                  <>
                    <span
                      className={`shelf-progress${progress.percent === null ? ' is-unknown' : ''}`}
                      aria-hidden="true"
                    >
                      {progress.percent !== null && (
                        <span style={{ width: `${progress.percent}%` }} />
                      )}
                    </span>
                    <span className="catalog-card-meta">
                      <span>{progress.label}</span>
                      {s.nextEpisode && (
                        <span className="shelf-next">下一话 {s.nextEpisode.sort}</span>
                      )}
                    </span>
                  </>
                )}
                {s.myScore !== null && s.myScore !== undefined && (
                  <span className="catalog-card-mine">我的评分 {s.myScore}</span>
                )}
              </div>
            </a>
            {s.status === 'doing' && s.nextEpisode && (
              <button
                type="button"
                className="quick-record-button shelf-quick"
                onClick={() => onQuick(s)}
                aria-label={`记 ${s.name_cn || s.name} 第 ${s.nextEpisode.sort} 话`}
              >
                <PenLine size={14} aria-hidden="true" />
                记第 {s.nextEpisode.sort} 话
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

export default function NotesPage({
  mode,
  revision,
  onChanged,
  onEdit,
}: {
  mode: 'library' | 'notes' | 'reviews';
  revision: number;
  onChanged: () => void;
  onEdit: (n: Note) => void;
}) {
  const account = useAccount();
  const [status, setStatus] = useState(''),
    [page, setPage] = useState(1),
    // 对话框放在书架列表外面：保存后书架重新加载，对话框不随列表卸载，用户能看到结果。
    [quick, setQuick] = useState<ShelfItem | null>(null);
  const result = useRemote<Shelf>(
    `${mode}:${status}:${page}:${revision}`,
    (signal, ctx) =>
      mode === 'library'
        ? api(`/api/me/collections?status=${status}&page=${page}&limit=24`, {
            signal,
            accountId: ctx.accountId,
          })
        : Promise.resolve({ items: [], total: 0, page: 1, limit: 24 }),
    usePersonalScope(),
  );
  const counts = result.data?.counts;
  const all = counts ? Object.values(counts).reduce((a, b) => a + b, 0) : null;
  return (
    <section className="library-page">
      <div className="library-head pass">
        <div>
          <h1 className="page-title">我的追番</h1>
          <p className="page-lead">想看的、正在看的、看完仍难忘的，还有一路写下的笔记和总评。</p>
        </div>
        <nav className="segmented" aria-label="我的追番内容">
          {[
            ['library', '番剧'],
            ['notes', '笔记'],
            ['reviews', '总评'],
          ].map(([value, label]) => (
            <a
              key={value}
              href={value === 'library' ? '#/library' : `#/library/${value}`}
              aria-current={mode === value ? 'page' : undefined}
            >
              {label}
            </a>
          ))}
        </nav>
      </div>
      {!account.canPersonal ? (
        <Empty title="登录后查看自己的追番" description="番剧、笔记和总评都跟随账号保存。" />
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
          <div className="choice-row status-row" role="group" aria-label="按状态筛选">
            {STATUSES.map(([value, label]) => (
              <button
                type="button"
                aria-pressed={status === value}
                key={value}
                onClick={() => {
                  setStatus(value);
                  setPage(1);
                }}
              >
                {label}
                {(value ? counts?.[value] : all) != null && (
                  <span className="count-badge">{value ? counts?.[value] : all}</span>
                )}
              </button>
            ))}
          </div>
          {result.error ? (
            <ErrorNotice message={result.error} retry={result.reload} />
          ) : result.loading ? (
            <Skeleton />
          ) : result.data?.items.length ? (
            <ShelfGrid items={result.data.items} onQuick={setQuick} />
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
          {(result.data?.total || 0) > 24 && (
            <div className="pagination">
              <Button variant="outline" disabled={page <= 1} onClick={() => setPage((n) => n - 1)}>
                上一页
              </Button>
              <span>共 {result.data?.total || 0} 部</span>
              <Button
                variant="outline"
                disabled={page * 24 >= (result.data?.total || 0)}
                onClick={() => setPage((n) => n + 1)}
              >
                下一页
              </Button>
            </div>
          )}
        </div>
      )}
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
