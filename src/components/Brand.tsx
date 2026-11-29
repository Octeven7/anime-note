import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';

/** 小猫 Logo。浅色与深色模式共用，深色时换成戴睡帽的版本。 */
export function CatLogo({ size = 44, sleepy = false }: { size?: number; sleepy?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
      <circle cx="22" cy="28" r="17" fill="#FFD34D" stroke="#1F2340" strokeWidth="2.5" />
      <path
        d="M8 18 L12 8 L18 15 M36 18 L32 8 L26 15"
        fill="#FFD34D"
        stroke="#1F2340"
        strokeWidth="2.5"
        strokeLinejoin="round"
      />
      {sleepy ? (
        <>
          <path
            d="M9 14 Q20 -2 38 12 L44 6"
            fill="#7C9CFF"
            stroke="#1F2340"
            strokeWidth="2.5"
            strokeLinejoin="round"
          />
          <circle cx="44" cy="6" r="3.5" fill="#F2EFFF" stroke="#1F2340" strokeWidth="2" />
          <path
            d="M13 27 q3 2 6 0 M25 27 q3 2 6 0"
            fill="none"
            stroke="#1F2340"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
        </>
      ) : (
        <>
          <circle cx="16" cy="27" r="2.5" fill="#1F2340" />
          <circle cx="28" cy="27" r="2.5" fill="#1F2340" />
          <circle cx="12" cy="32" r="2.5" fill="#FF8FB8" />
          <circle cx="32" cy="32" r="2.5" fill="#FF8FB8" />
        </>
      )}
      <path
        d="M19 33 q3 3 6 0"
        fill="none"
        stroke="#1F2340"
        strokeWidth="2.2"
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
