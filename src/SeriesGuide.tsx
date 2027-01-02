import { useState } from 'react';
import { ArrowLeft, ArrowRight, Lightbulb, ListOrdered, RefreshCw, X } from 'lucide-react';
import { api, useRemote } from './lib/api';
import { Poster } from './components/common';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
} from './components/ui/dialog';
import { SeriesFeedback } from './SeriesFeedback';
import { RelatedWorks, type Related } from './SeriesRelated';
import { HandbookRoute, usableHandbook, type Handbook } from './SeriesHandbook';
import './series-guide.css';

type Step = { id: string; bgm: number; title: string; airDate: string | null; optional?: boolean };
type Branch = { label: string; steps: Step[] };
export type Guide = {
  key: string;
  name: string;
  source: string;
  note: string;
  branches: Branch[];
  /** 审核通过的补番指南，只有部分系列有。 */
  handbook?: Handbook;
};
export type SeriesData = { guides?: Guide[]; items: Related[] };

/** 编辑写的理由按句拆开，一行一条，方便扫读。 */
export function reasons(note: string) {
  return (note.match(/[^。！？]+[！？]?/g) || []).map((s) => s.trim()).filter(Boolean);
}

/** 上次选的分支含当前作品时沿用，否则落到第一条包含当前作品的分支。 */
export function pickBranch(branches: Branch[], id: string, saved: string | null) {
  const has = (b: Branch) => b.steps.some((x) => x.id === id);
  const preferred = branches.findIndex((b) => b.label === saved && has(b));
  return preferred >= 0 ? preferred : Math.max(0, branches.findIndex(has));
}

/** 入口文案。没有路线时只写关联数量；两者都没有则不出现入口。 */
export function entryLabel(data: SeriesData) {
  const guide = data.guides?.[0];
  if (guide) return guide.source === 'manual' ? '补番指南' : '首播顺序';
  return data.items.length ? '系列关联' : null;
}

const branchKey = (guide: string) => 'series-branch:' + guide;
function readBranch(guide: string) {
  try {
    return sessionStorage.getItem(branchKey(guide));
  } catch {
    return null;
  }
}

function Route({ guide: g, id, onLeave }: { guide: Guide; id: string; onLeave: () => void }) {
  const [idx, select] = useState(() => pickBranch(g.branches, id, readBranch(g.key)));
  const active = g.branches[idx] ?? g.branches[0];
  const manual = g.source === 'manual';
  return (
    <section className="sg-route" aria-label={g.name}>
      {manual ? (
        <div className="sg-why">
          <h3>
            <Lightbulb size={17} aria-hidden="true" />
            为什么这样看
          </h3>
          <ul>
            {reasons(g.note).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="sg-auto">{g.note}</p>
      )}
      {g.branches.length > 1 && (
        <div className="choice-row compact" role="group" aria-label="观看路线">
          {g.branches.map((b, i) => (
            <button
              type="button"
              key={b.label}
              aria-pressed={active === b}
              onClick={() => {
                select(i);
                try {
                  sessionStorage.setItem(branchKey(g.key), b.label);
                } catch {
                  /* 存储不可用时只在本次弹窗内生效 */
                }
              }}
            >
              {b.label}
            </button>
          ))}
        </div>
      )}
      <ol className="sg-steps">
        {active.steps.map((x, i) => (
          <li key={x.id} className={x.optional ? 'is-optional' : undefined}>
            <span className="sg-num" aria-hidden="true">
              {i + 1}
            </span>
            <a
              href={'#/subject/' + x.id}
              aria-current={x.id === id ? 'page' : undefined}
              onClick={onLeave}
            >
              <Poster bangumiId={x.bgm} subjectId={x.id} className="sg-poster" />
              <span className="sg-step-text">
                <strong>{x.title}</strong>
                <small>{x.airDate?.slice(0, 4) || '日期待定'}</small>
              </span>
              {x.optional && <span className="sg-tag">可选</span>}
              {x.id === id ? (
                <span className="sg-tag sg-here">本页作品</span>
              ) : (
                <ArrowRight size={16} className="sg-go" aria-hidden="true" />
              )}
            </a>
          </li>
        ))}
      </ol>
      <SeriesFeedback key={active.label} id={id} guide={g.key} branch={active.label} />
    </section>
  );
}

/** 详情页标签栏右侧的入口，点开为弹窗，不占用详情页版面。 */
export function SeriesGuide({
  id,
  title,
  original,
}: {
  id: string;
  title: string;
  original: string;
}) {
  const [open, setOpen] = useState(false);
  const [comparing, setComparing] = useState<string | null>(null);
  const { data, error, reload } = useRemote<SeriesData>('series:' + id, (signal) =>
    api('/api/catalog/' + id + '/series', { signal }),
  );
  if (error)
    return (
      <button type="button" className="sg-entry" onClick={reload}>
        <RefreshCw size={16} aria-hidden="true" />
        重新加载系列
      </button>
    );
  const label = data && entryLabel(data);
  if (!data || !label) return null;
  const guides = data.guides || [];
  const compared = guides.find((g) => g.key === comparing && usableHandbook(g.handbook));
  const toggle = (next: boolean) => {
    setOpen(next);
    if (!next) setComparing(null);
  };
  const close = () => toggle(false);
  return (
    <Dialog open={open} onOpenChange={toggle}>
      <DialogTrigger asChild>
        <button type="button" className="sg-entry">
          <ListOrdered size={18} aria-hidden="true" />
          {label}
        </button>
      </DialogTrigger>
      <DialogPortal>
        <DialogOverlay className="dialog-overlay" />
        <DialogContent
          className={
            'welcome-dialog sg-dialog' + (compared ? ' sg-wide' : guides.length ? '' : ' sg-works')
          }
          aria-describedby={undefined}
          onEscapeKeyDown={(e) => {
            // 反馈里的下拉菜单打开时，Esc 只收起菜单
            if (document.activeElement?.closest('.dropdown-popover')) e.preventDefault();
          }}
        >
          <header className="welcome-head">
            {compared && (
              <button
                type="button"
                className="icon-button"
                aria-label="返回观看顺序"
                autoFocus
                onClick={() => setComparing(null)}
              >
                <ArrowLeft size={20} />
              </button>
            )}
            <div className="welcome-head-text">
              <span className="welcome-kicker">
                {compared
                  ? '路线与版本'
                  : guides.length
                    ? guides[0].source === 'manual'
                      ? '团子推荐 · 补番指南'
                      : label
                    : label + ' · ' + data.items.length + ' 部'}
              </span>
              <DialogTitle className="welcome-title font-display">
                {(compared || guides[0])?.name || title}
              </DialogTitle>
            </div>
            <DialogClose asChild>
              <button type="button" className="icon-button" aria-label="关闭">
                <X size={20} />
              </button>
            </DialogClose>
          </header>
          <div className="sg-body">
            {guides.map((g) =>
              usableHandbook(g.handbook) ? (
                (!compared || compared === g) && (
                  <HandbookRoute
                    key={g.key}
                    guide={g.key}
                    book={g.handbook}
                    id={id}
                    comparing={compared === g}
                    onCompare={() => setComparing(g.key)}
                    onBack={() => setComparing(null)}
                    onLeave={close}
                    onRefresh={reload}
                  />
                )
              ) : compared ? null : (
                <Route key={g.key} guide={g} id={id} onLeave={close} />
              ),
            )}
            {!compared &&
              !!data.items.length &&
              (guides.length ? (
                <details className="sg-more">
                  <summary>全部关联作品 · {data.items.length}</summary>
                  <RelatedWorks items={data.items} original={original} onLeave={close} />
                </details>
              ) : (
                <RelatedWorks items={data.items} original={original} onLeave={close} />
              ))}
          </div>
        </DialogContent>
      </DialogPortal>
    </Dialog>
  );
}
