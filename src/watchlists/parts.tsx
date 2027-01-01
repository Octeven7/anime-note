import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { BookmarkPlus, Check, ListChecks, Search, X } from 'lucide-react';
import { Button } from '../components/ui/button';
import { useWatchlists, type Picked, type Toast } from './context';
import { mascotOf, type Subject } from './model';
import type { Mascot } from '../lib/watchlistsApi';

export function MascotArt({ id, size }: { id: Mascot; size: number }) {
  return <img className="wl-art" width={size} src={mascotOf(id).art} alt="" />;
}

/** 「番剧、笔记、总评、片单」。没有片单功能时和原来一样只有前三个。 */
export function LibraryTabs({ mode }: { mode: 'library' | 'notes' | 'reviews' | 'watchlists' }) {
  const { tab } = useWatchlists();
  const tabs = [
    ['library', '番剧'],
    ['notes', '笔记'],
    ['reviews', '总评'],
    ...(tab || mode === 'watchlists' ? [['watchlists', '片单']] : []),
  ];
  return (
    <nav className={`segmented${tabs.length > 3 ? ' has-lists' : ''}`} aria-label="我的追番内容">
      {tabs.map(([value, label]) => (
        <a
          key={value}
          href={value === 'library' ? '#/library' : `#/library/${value}`}
          aria-current={mode === value ? 'page' : undefined}
        >
          {label}
        </a>
      ))}
    </nav>
  );
}

const SEARCH_PAUSE = 150;
/** 停顿 0.15 秒后再查，按回车立即查；拼音还没上屏时不查。 */
export function SearchBox({
  label,
  value,
  onSearch,
}: {
  label: string;
  value: string;
  onSearch: (value: string) => void;
}) {
  const [text, setText] = useState(value);
  const composing = useRef(false),
    timer = useRef(0),
    search = useRef(onSearch),
    known = useRef(value);
  search.current = onSearch;
  // 自己发出的条件传回来时不动输入框，否则会盖掉这期间新打的字。只有清空筛选等外部改动才同步。
  useLayoutEffect(() => {
    if (value === known.current) return;
    known.current = value;
    window.clearTimeout(timer.current);
    setText(value);
  }, [value]);
  useLayoutEffect(() => () => window.clearTimeout(timer.current), []);
  const now = (next: string) => {
    window.clearTimeout(timer.current);
    known.current = next;
    search.current(next);
  };
  const later = (next: string) => {
    window.clearTimeout(timer.current);
    if (!composing.current) timer.current = window.setTimeout(() => now(next), SEARCH_PAUSE);
  };
  return (
    <span className="wl-find">
      <Search size={18} aria-hidden="true" />
      <input
        type="text"
        role="searchbox"
        aria-label={label}
        placeholder={label}
        maxLength={100}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          later(e.target.value);
        }}
        onCompositionStart={() => {
          composing.current = true;
          window.clearTimeout(timer.current);
        }}
        onCompositionEnd={(e) => {
          composing.current = false;
          later(e.currentTarget.value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            now(e.currentTarget.value);
          }
        }}
      />
      {text && (
        <button
          type="button"
          aria-label="清除搜索"
          onClick={() => {
            setText('');
            now('');
          }}
        >
          <X size={16} aria-hidden="true" />
        </button>
      )}
    </span>
  );
}

export function Pager({
  page,
  size,
  total,
  onPage,
  unit = '部',
}: {
  page: number;
  size: number;
  total: number;
  onPage: (page: number) => void;
  unit?: string;
}) {
  const last = Math.max(1, Math.ceil(total / size));
  if (last <= 1 && page <= 1) return null;
  return (
    <div className="pagination">
      <Button variant="outline" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        上一页
      </Button>
      <span>
        第 {page} / {last} 页 · 共 {total} {unit}
      </span>
      <Button variant="outline" disabled={page >= last} onClick={() => onPage(page + 1)}>
        下一页
      </Button>
    </div>
  );
}

/**
 * 给海报卡加上选择和「加入片单」。没有片单功能时外层不参与排版。
 * 外层始终在，片单能力晚一步确认时，已经摆好的海报不会重建、重新请求。
 * 选择时整张卡由一个按钮盖住，里面的链接和小按钮暂时不能点。
 */
export function PickCell({
  scope,
  item,
  quick = false,
  children,
}: {
  scope: string;
  item: Picked;
  quick?: boolean;
  children: ReactNode;
}) {
  const { phase, bulk, toggle, open, locked } = useWatchlists();
  const on = phase === 'enabled';
  const picking = bulk?.scope === scope;
  const picked = picking && bulk.picked.has(item.id);
  return (
    <div
      className={on ? `wl-cell${picked ? ' is-picked' : ''}` : 'wl-bare'}
      data-cell={on ? item.id : undefined}
    >
      <div className={on ? 'wl-cell-card' : 'wl-bare'} inert={picking}>
        {children}
      </div>
      {picking ? (
        <button
          type="button"
          className="wl-pick"
          aria-pressed={picked}
          aria-label={`选择 ${item.title}`}
          onClick={() => toggle(item)}
        >
          <span className="wl-tick" aria-hidden="true">
            {picked && <Check size={18} strokeWidth={3} />}
          </span>
        </button>
      ) : (
        on &&
        quick && (
          <button
            type="button"
            className="wl-quick"
            disabled={locked}
            aria-label={`把 ${item.title} 加入片单`}
            onClick={() => open({ kind: 'assign', subjects: [{ id: item.id, title: item.title }] })}
          >
            <BookmarkPlus size={18} aria-hidden="true" />
          </button>
        )
      )}
    </div>
  );
}

export function BulkToggle({ scope, disabled }: { scope: string; disabled?: boolean }) {
  const { phase, bulk, startBulk, stopBulk } = useWatchlists();
  if (phase !== 'enabled') return null;
  const on = bulk?.scope === scope;
  return (
    <Button
      type="button"
      variant="outline"
      className="wl-bulk-toggle"
      aria-pressed={on}
      disabled={disabled && !on}
      onClick={() => (on ? stopBulk() : startBulk(scope))}
    >
      <ListChecks size={18} aria-hidden="true" />
      {on ? '取消选择' : '批量整理'}
    </Button>
  );
}

/** 批量整理的操作条。items 是当前页，已选的可以来自别的页。 */
export function BulkBar({
  scope,
  items,
  onRemove,
}: {
  scope: string;
  items: Picked[];
  onRemove?: (ids: string[]) => void;
}) {
  const { bulk, locked, pickPage, stopBulk, open } = useWatchlists();
  if (bulk?.scope !== scope) return null;
  const picked = [...bulk.picked.values()];
  const all = items.length > 0 && items.every((i) => bulk.picked.has(i.id));
  const subjects: Subject[] = picked
    .filter((i) => !i.hidden)
    .map(({ id, title }) => ({ id, title }));
  return (
    <div className="wl-bulk" role="region" aria-label="批量整理">
      <button
        type="button"
        className="link-button"
        disabled={!items.length}
        onClick={() => pickPage(items)}
      >
        {all ? '取消本页' : '全选本页'}
      </button>
      <strong aria-live="polite">已选 {picked.length} 部</strong>
      {onRemove && (
        <button
          type="button"
          className="link-button wl-danger"
          disabled={!picked.length || locked}
          onClick={() => onRemove(picked.map((i) => i.id))}
        >
          移出片单
        </button>
      )}
      <Button
        disabled={!subjects.length || locked}
        onClick={() => open({ kind: 'assign', subjects })}
      >
        加入片单
      </Button>
      <button type="button" className="wl-round" aria-label="退出批量整理" onClick={stopBulk}>
        <X size={18} aria-hidden="true" />
      </button>
    </div>
  );
}

/** 保存结果没有核对清楚时的说明。弹窗里和页面底部用同一份。 */
export function Unsettled({ floating = false }: { floating?: boolean }) {
  const { unsettled, working, settle } = useWatchlists();
  if (!unsettled) return null;
  return (
    <div className={`wl-unsettled${floating ? ' is-floating' : ''}`} role="alert">
      <p>
        <strong>还没确认是否保存成功。</strong>
        {unsettled.note} 你的选择还在，请先核对，不要重新提交。
      </p>
      <div className="wl-unsettled-actions">
        <Button variant="outline" disabled={working} onClick={() => void settle('check')}>
          {working ? '正在核对…' : '再核对一次'}
        </Button>
        {unsettled.retry && (
          <Button variant="ghost" disabled={working} onClick={() => void settle('retry')}>
            按原内容重试
          </Button>
        )}
        <Button variant="ghost" disabled={working} onClick={() => void settle('reread')}>
          重新读取片单
        </Button>
      </div>
    </div>
  );
}

function UndoButton({ undo }: { undo: NonNullable<Toast['undo']> }) {
  const { undo: run, locked, hush } = useWatchlists();
  const left = () => Math.ceil((undo.until - performance.now()) / 1000);
  const [seconds, setSeconds] = useState(left);
  useEffect(() => {
    const timer = window.setInterval(() => {
      setSeconds(left());
      if (left() <= 0) hush();
    }, 250);
    return () => window.clearInterval(timer);
  }, [undo, hush]);
  if (seconds <= 0) return null;
  return (
    <button type="button" disabled={locked} onClick={() => run(undo.id)}>
      撤销<span aria-hidden="true">（{seconds}）</span>
    </button>
  );
}
export function Notices() {
  const { toast, hush, panel, unsettled } = useWatchlists();
  useEffect(() => {
    if (!toast || toast.undo || toast.failed) return;
    const timer = window.setTimeout(hush, 6000);
    return () => window.clearTimeout(timer);
  }, [toast, hush]);
  return (
    <>
      {unsettled && !panel && <Unsettled floating />}
      <div className="wl-toast-slot" role="status">
        {toast && !(unsettled && !panel) && (
          <div className={`wl-toast${toast.failed ? ' is-failed' : ''}`} key={toast.key}>
            <span>{toast.message}</span>
            {toast.undo && <UndoButton undo={toast.undo} />}
            {toast.jump && (
              <a href={toast.jump.href} onClick={hush}>
                {toast.jump.label}
              </a>
            )}
            <button type="button" aria-label="关闭提示" onClick={hush}>
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
    </>
  );
}
