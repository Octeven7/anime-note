import { useId, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { feelings, type Episode, type Feeling } from '../types';
import { currentPart, episodeParts, followProgress, isOpen } from '../lib/episodeParts';
import type { EpisodeSummary } from './FeelingCurve';

/**
 * 单个话数格子的状态。观感与已看相互独立：已看用角标表示，观感用底色表示，
 * 两者可以同时存在；可访问名称依次读出话数、已看、观感和下一话。
 */
export function episodeCellState(
  ep: Pick<Episode, 'id' | 'sort'>,
  feeling: Feeling | null | undefined,
  seen: boolean,
  nextId?: string,
  selectedId?: string,
) {
  const index = feeling ? feelings.findIndex((x) => x.value === feeling) : -1;
  const isNext = ep.id === nextId;
  const className = [
    'episode-cell',
    index >= 0 ? `feel-${index}` : '',
    seen ? 'is-seen' : '',
    isNext ? 'is-next' : '',
    ep.id === selectedId ? 'is-selected' : '',
  ]
    .filter(Boolean)
    .join(' ');
  const parts = [`第 ${ep.sort} 话`];
  if (seen) parts.push('已看');
  if (index >= 0) parts.push(`观感：${feelings[index].label}`);
  if (isNext) parts.push('下一话');
  if (!seen && index < 0 && !isNext) parts.push('未看');
  return { className, label: parts.join('，') };
}

interface GridProps {
  episodes: Episode[];
  summary: Map<string, EpisodeSummary>;
  watched: Set<string>;
  nextId?: string;
  selectedId?: string;
  onSelect: (episode: Episode) => void;
}

function Cells({ episodes, summary, watched, nextId, selectedId, onSelect }: GridProps) {
  return (
    <div className="episode-grid">
      {episodes.map((ep) => {
        const cell = episodeCellState(
          ep,
          summary.get(ep.id)?.feeling,
          watched.has(ep.id),
          nextId,
          selectedId,
        );
        return (
          <button
            type="button"
            key={ep.id}
            className={cell.className}
            data-cell={ep.id}
            aria-pressed={ep.id === selectedId}
            aria-label={cell.label}
            onClick={() => onSelect(ep)}
          >
            {ep.sort}
          </button>
        );
      })}
    </div>
  );
}

/** 每话一格。超过 100 话时每 100 话收成一段，默认只展开正在看的那段。 */
export function EpisodeGrid(props: GridProps) {
  const { episodes, watched, nextId } = props;
  const id = useId();
  const parts = episodeParts(episodes);
  const now = { current: currentPart(parts, nextId), watched: watched.size };
  const [state, setState] = useState({ ...now, open: {} as Record<number, boolean> });
  // 渲染时就跟上进度，不会先闪一下旧的那段
  const view = followProgress(state, now);
  if (view !== state) setState(view);
  if (parts.length <= 1) return <Cells {...props} />;
  return (
    <div className="episode-parts">
      {parts.map((part) => {
        const open = isOpen(view, part.index);
        const seen = part.episodes.filter((ep) => watched.has(ep.id)).length;
        return (
          <section key={part.index} className="episode-part">
            <button
              type="button"
              className="episode-part-head"
              aria-expanded={open}
              aria-controls={`${id}-${part.index}`}
              onClick={() => setState({ ...view, open: { ...view.open, [part.index]: !open } })}
            >
              <span>第 {part.label} 话</span>
              <small>
                {!seen
                  ? '未看'
                  : seen === part.episodes.length
                    ? '已看完'
                    : `已看 ${seen} / ${part.episodes.length}`}
              </small>
              <ChevronDown size={18} aria-hidden="true" />
            </button>
            <div id={`${id}-${part.index}`} hidden={!open}>
              {open && <Cells {...props} episodes={part.episodes} />}
            </div>
          </section>
        );
      })}
    </div>
  );
}
