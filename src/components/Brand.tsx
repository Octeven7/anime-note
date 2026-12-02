import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';

/**
 * 团子 Logo：取自《CLANNAD》的团子大家族。上圆下平的麻糬形，两条竖线眼睛偏左，没有嘴巴。
 * 描边颜色读取 --dango-outline，深色模式在 styles.css 中提亮。
 */
export function DangoLogo({ size = 44 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
      <path
        d="M11.3 37C6.4 37 4 33.7 4 28.7C4 18 13.3 11 24 11C34.7 11 44 18 44 28.7C44 33.7 41.6 37 36.7 37Z"
        fill="#E89AA8"
        strokeWidth="2.2"
        strokeLinejoin="round"
        style={{ stroke: 'var(--dango-outline, #A9506A)' }}
      />
      <path
        d="M13.7 19.6L14.3 27.1M18.7 19.6L19.3 27.1"
        stroke="#3A2A2E"
        strokeWidth="2.1"
        strokeLinecap="round"
      />
    </svg>
  );
}

const BUBBLE_COLORS = ['#FFE1EC', '#E0F4E8', '#FFF2C4', '#E3E9FF', '#F1E6FF'];
const FALLBACK_TAGS = [
  '治愈',
  '日常',
  '奇幻',
  '冒险',
  '音乐',
  '推理',
  '美食',
  '运动',
  '校园',
  '恋爱',
];
const COUNT_KEY = 'paper-screen:bubbles-popped';
const FRAGMENTS = [
  [-46, -34, 14],
  [44, -38, 12],
  [52, 18, 10],
  [-50, 22, 12],
  [4, -58, 8],
  [-6, 50, 10],
] as const;

interface Burst {
  id: string;
  x: number;
  y: number;
  color: string;
}

function readCount() {
  try {
    return Number(localStorage.getItem(COUNT_KEY)) || 0;
  } catch {
    return 0;
  }
}

/**
 * 背景气泡：位于内容下层，只在空白处可以戳破。
 * 纯装饰：键盘焦点跳过，计数只存在本机浏览器；系统开启“减少动态效果”时由 CSS 隐藏。
 */
export function Bubbles({ tags, count = 10 }: { tags: string[]; count?: number }) {
  const words = useMemo(() => {
    const unique = [...new Set(tags.map((t) => t.trim()).filter(Boolean))];
    return (unique.length >= 4 ? unique : [...unique, ...FALLBACK_TAGS]).slice(0, count);
  }, [tags, count]);
  const [generation, setGeneration] = useState<Record<number, number>>({});
  const [bursts, setBursts] = useState<Burst[]>([]);
  const [popped, setPopped] = useState(readCount);
  const timers = useRef<number[]>([]);
  useEffect(() => () => timers.current.forEach((t) => window.clearTimeout(t)), []);
  useEffect(() => {
    try {
      localStorage.setItem(COUNT_KEY, String(popped));
    } catch {}
  }, [popped]);

  function pop(index: number, target: HTMLElement) {
    const rect = target.getBoundingClientRect();
    const id = `${Date.now()}-${index}`;
    setBursts((list) => [
      ...list,
      {
        id,
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
        color: BUBBLE_COLORS[index % BUBBLE_COLORS.length],
      },
    ]);
    setGeneration((g) => ({ ...g, [index]: (g[index] || 0) + 1 }));
    setPopped((n) => n + 1);
    timers.current.push(
      window.setTimeout(() => setBursts((list) => list.filter((b) => b.id !== id)), 900),
    );
  }

  return (
    <>
      <div className="bubble-layer" aria-hidden="true">
        {words.map((word, i) => {
          const size = 74 + ((i * 37) % 48);
          const duration = 22 + ((i * 7) % 14);
          const g = generation[i] || 0;
          const delay = g ? 0 : -((i * 5.3) % duration);
          const left = ((i + 0.4) / words.length) * 96;
          return (
            <div
              key={i}
              className="bubble-track"
              style={{
                left: `${left}%`,
                animation: `${g % 2 ? 'bubble-rise-b' : 'bubble-rise'} ${duration}s linear ${delay}s infinite`,
              }}
            >
              <button
                type="button"
                tabIndex={-1}
                className="bubble"
                onClick={(e) => pop(i, e.currentTarget)}
                style={
                  {
                    width: size,
                    height: size,
                    fontSize: size > 100 ? 16 : 14,
                    background: BUBBLE_COLORS[i % BUBBLE_COLORS.length],
                    '--sway': `${3 + (i % 3)}s`,
                  } as CSSProperties
                }
              >
                #{word}
              </button>
            </div>
          );
        })}
        {bursts.map((b) => (
          <div key={b.id} className="bubble-burst" style={{ left: b.x, top: b.y }}>
            {FRAGMENTS.map(([dx, dy, s], k) => (
              <span
                key={k}
                style={
                  {
                    left: -s / 2,
                    top: -s / 2,
                    width: s,
                    height: s,
                    background: k === 2 ? '#FFD34D' : k === 4 ? '#FF6FA3' : b.color,
                    '--dx': `${dx}px`,
                    '--dy': `${dy}px`,
                  } as CSSProperties
                }
              />
            ))}
            <span className="plus">+1</span>
          </div>
        ))}
      </div>
      {popped > 0 && (
        <div className="bubble-counter" role="status">
          已戳破 {popped.toLocaleString()} 个气泡
        </div>
      )}
    </>
  );
}
