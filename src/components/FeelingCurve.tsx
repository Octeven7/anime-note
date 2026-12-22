import { useEffect, useLayoutEffect, useRef } from 'react';
import { feelings, type Episode, type Feeling } from '../types';
import { SPRING, play, still } from '../motion/core';
import { afterDialog } from '../motion/dialogs';
import { squash } from '../motion/moods';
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

interface Point {
  id: string;
  x: number;
  y: number;
}
/** 数据点固定，只让两点之间的线段弓起来；amp 为 0 时就是直线。 */
export function stringPath(points: Point[], amp: (i: number) => number = () => 0) {
  return points
    .map((p, i) => {
      if (!i) return `M${p.x} ${p.y}`;
      const q = points[i - 1];
      const bow = amp(i);
      return bow ? `Q${(q.x + p.x) / 2} ${(q.y + p.y) / 2 + bow} ${p.x} ${p.y}` : `L${p.x} ${p.y}`;
    })
    .join('');
}
/** 找出新落下的那一点：恰好多了一个，或恰好有一个换了高度。 */
export function landedPoint(before: Point[], now: Point[]) {
  const old = new Map(before.map((p) => [p.id, p.y]));
  const moved = now.filter((p) => old.get(p.id) !== p.y);
  return moved.length === 1 && Math.abs(now.length - before.length) <= 1 ? moved[0].id : null;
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
  preview,
  onSelect,
}: {
  episodes: Episode[];
  summary: Map<string, EpisodeSummary>;
  watched: Set<string>;
  nextId?: string;
  selectedId?: string;
  /** 正在曲线下面选、还没记下的观感，用虚线先画出来 */
  preview?: { episodeId: string; feeling: Feeling } | null;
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
  const spots: Point[] = points.map((p) => ({ id: p.ep.id, x: x(p.i), y: p.y }));
  const rated = points.length;
  const ghostAt = preview ? episodes.findIndex((e) => e.id === preview.episodeId) : -1;
  const ghost =
    preview && ghostAt >= 0 ? { x: x(ghostAt), y: top + LEVEL[preview.feeling] * step } : null;
  const ghostFrom = ghost ? spots.filter((p) => p.x < ghost.x).at(-1) : undefined;
  const box = useRef<HTMLDivElement>(null),
    line = useRef<SVGPathElement>(null),
    ghostDot = useRef<SVGCircleElement>(null),
    last = useRef<Point[] | null>(null),
    lastGhost = useRef<number | null>(null),
    frame = useRef(0);
  const signature = spots.map((p) => `${p.id}:${p.y}`).join();
  useEffect(() => {
    const before = last.current;
    last.current = spots;
    if (!before) {
      // 第一次出现：线从左到右画一遍
      void play(
        line.current,
        [
          { strokeDasharray: '1200', strokeDashoffset: 1200 },
          { strokeDasharray: '1200', strokeDashoffset: 0 },
        ],
        600,
      );
      return;
    }
    const id = landedPoint(before, spots);
    if (!id) return;
    // 抽屉还开着时先等它合上，团子再落下来
    return afterDialog(() => {
      const at = spots.findIndex((p) => p.id === id);
      const dot = box.current?.querySelector(`[data-dot="${CSS.escape(id)}"]`);
      void play(
        dot,
        [
          { transform: 'translateY(-34px) scale(.8)', opacity: 0 },
          { transform: 'scale(1.3,.7)', opacity: 1, offset: 0.55 },
          { transform: 'none', opacity: 1 },
        ],
        240,
        { easing: 'ease-in' },
      );
      squash(box.current?.querySelector(`[data-cell="${CSS.escape(id)}"]`), 120);
      pluck(at);
    });
  }, [signature]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  /** 拨弦：从落点往左传，480 ms 内停下。 */
  function pluck(at: number) {
    cancelAnimationFrame(frame.current);
    if (still() || spots.length < 2) return;
    const start = performance.now();
    const draw = () => {
      const t = performance.now() - start;
      const path = line.current;
      if (!path) return;
      if (t >= 480) return path.setAttribute('d', stringPath(spots));
      path.setAttribute(
        'd',
        stringPath(spots, (i) => {
          const away = Math.abs(at - i);
          const lag = Math.max(0, t - away * 22);
          return (
            30 * Math.exp(-away * 0.28) * Math.exp(-lag / 130) * Math.sin(lag / 21) * (1 - t / 480)
          );
        }),
      );
      frame.current = requestAnimationFrame(draw);
    };
    frame.current = requestAnimationFrame(draw);
  }
  useLayoutEffect(() => {
    const y = ghost?.y ?? null,
      old = lastGhost.current;
    lastGhost.current = y;
    if (y === null || old === y) return;
    void play(
      ghostDot.current,
      [
        { transform: old === null ? 'scale(.4)' : `translateY(${old - y}px)` },
        { transform: 'none' },
      ],
      160,
      { easing: SPRING },
    );
  }, [ghost?.y, ghost?.x]);
  const master = points.filter((p) => p.f === 'masterpiece').length;
  return (
    <div className="feeling-curve" ref={box}>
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
              <FeelFace value={f.value} size={22} />
              {f.label}
            </span>
          ))}
        </span>
      </div>
      {(rated > 0 || ghost) && (
        <svg
          viewBox={`0 0 ${width} 120`}
          className="feeling-curve-svg"
          role="img"
          aria-label={`单集观感变化，共 ${rated} 话有观感`}
        >
          {[0, 1, 2, 3, 4].map((n) => (
            <line key={n} x1={left} x2={right} y1={top + n * step} y2={top + n * step} />
          ))}
          {rated > 1 && <path ref={line} d={stringPath(spots)} className="feeling-curve-line" />}
          {ghost && (
            <g className="feel-ghost" aria-hidden="true">
              {ghostFrom && <path d={`M${ghostFrom.x} ${ghostFrom.y}L${ghost.x} ${ghost.y}`} />}
              <circle
                ref={ghostDot}
                cx={ghost.x}
                cy={ghost.y}
                r={7}
                className={`feel-dot feel-${feelings.findIndex((f) => f.value === preview!.feeling)}`}
              />
            </g>
          )}
          {points.map((p) => (
            <circle
              key={p.ep.id}
              data-dot={p.ep.id}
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
    </div>
  );
}
