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
          const f = summary.get(ep.id)?.feeling;
          const index = f ? feelings.findIndex((x) => x.value === f) : -1;
          const seen = watched.has(ep.id);
          return (
            <button
              type="button"
              key={ep.id}
              className={[
                'episode-cell',
                index >= 0 ? `feel-${index}` : seen ? 'is-seen' : '',
                ep.id === nextId ? 'is-next' : '',
                ep.id === selectedId ? 'is-selected' : '',
              ].join(' ')}
              aria-pressed={ep.id === selectedId}
              aria-label={`第 ${ep.sort} 话${index >= 0 ? `，${feelings[index].label}` : seen ? '，已看' : ep.id === nextId ? '，下一话' : ''}`}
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
