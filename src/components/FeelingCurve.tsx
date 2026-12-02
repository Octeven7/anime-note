import { feelings, type Episode, type Feeling } from '../types';
import { FeelFace } from './common';

export interface EpisodeSummary {
  episodeId: string;
  noteCount: number;
  feeling: Feeling | null;
  spoiler: boolean;
}

const LEVEL: Record<Feeling, number> = { masterpiece: 0, good: 1, fair: 2, weak: 3, awful: 4 };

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

/**
 * 观感曲线：上方折线只连有观感的话数，下方每话一个格子，颜色为观感、
 * 下一话有脉冲提示。点格子选中该话，由父组件显示详情。
 */
export function FeelingCurve({
  episodes,
  summary,
  watched,
  nextId,
  selectedId,
  onSelect,
}: {
  episodes: Episode[];
  summary: Map<string, EpisodeSummary>;
  watched: Set<string>;
  nextId?: string;
  selectedId?: string;
  onSelect: (episode: Episode) => void;
}) {
  const width = 600,
    left = 20,
    right = 580,
    top = 12,
    step = 24;
  const count = Math.max(episodes.length, 2);
  const x = (i: number) => left + (i * (right - left)) / (count - 1);
  const points = episodes
    .map((ep, i) => {
      const f = summary.get(ep.id)?.feeling;
      return f ? { ep, i, f, y: top + LEVEL[f] * step } : null;
    })
    .filter((p): p is NonNullable<typeof p> => !!p);
  const rated = points.length;
  const master = points.filter((p) => p.f === 'masterpiece').length;
  return (
    <div className="feeling-curve">
      <div className="feeling-curve-head">
        <span className="feeling-curve-stat">
          已标观感 {rated} 话{master ? ` · 神回 ${master}` : ''}
        </span>
        <span className="feeling-legend">
          <span>
            <span className="seen-mark" aria-hidden="true">
              ✓
            </span>
            已看
          </span>
          {[...feelings].reverse().map((f) => (
            <span key={f.value}>
              <FeelFace value={f.value} size={18} />
              {f.label}
            </span>
          ))}
        </span>
      </div>
      {rated > 0 && (
        <svg
          viewBox={`0 0 ${width} 120`}
          className="feeling-curve-svg"
          role="img"
          aria-label={`单集观感变化，共 ${rated} 话有观感`}
        >
          {[0, 1, 2, 3, 4].map((n) => (
            <line key={n} x1={left} x2={right} y1={top + n * step} y2={top + n * step} />
          ))}
          {rated > 1 && (
            <polyline
              points={points.map((p) => `${x(p.i)},${p.y}`).join(' ')}
              className="feeling-curve-line"
            />
          )}
          {points.map((p) => (
            <circle
              key={p.ep.id}
              cx={x(p.i)}
              cy={p.y}
              r={p.ep.id === selectedId ? 9 : 6}
              className={`feel-dot feel-${feelings.findIndex((f) => f.value === p.f)}`}
            />
          ))}
        </svg>
      )}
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
              aria-pressed={ep.id === selectedId}
              aria-label={cell.label}
              onClick={() => onSelect(ep)}
            >
              {ep.sort}
            </button>
          );
        })}
      </div>
    </div>
  );
}
