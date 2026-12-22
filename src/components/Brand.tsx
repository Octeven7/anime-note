import { SPRING, play, stop } from '../motion/core';
import { onLogoMood } from '../motion/moods';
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

const NAV_GAZE = '.main-nav button';
/**
 * 页头的团子：保存成功会笑着跳一下，失败会瘪下去并挂着感叹号，直到下次保存成功；
 * 鼠标划过导航时眼睛跟着看过去。表情只是装饰，结果文字由各页面自己给出。
 */
export function LiveLogo({ size = 44 }: { size?: number }) {
  const [mood, setMood] = useState<'' | 'ok' | 'bad'>('');
  const all = useRef<SVGGElement>(null),
    eyes = useRef<SVGPathElement>(null),
    badge = useRef<HTMLElement>(null);
  useEffect(() => {
    let timer = 0;
    const off = onLogoMood((next) => {
      window.clearTimeout(timer);
      stop(all.current);
      if (next === 'nod') {
        setMood('');
        void play(
          all.current,
          [
            { transform: 'none' },
            { transform: 'scale(1.1,.82)', offset: 0.3 },
            { transform: 'scale(.95,1.08)', offset: 0.65 },
            { transform: 'none' },
          ],
          340,
        );
        return;
      }
      setMood(next === 'calm' ? '' : next);
      if (next === 'ok') {
        void play(
          all.current,
          [
            { transform: 'none' },
            { transform: 'scale(1.18,.7)', offset: 0.18 },
            { transform: 'translateY(-13px) scale(.9,1.16) rotate(-7deg)', offset: 0.48 },
            { transform: 'scale(1.14,.82)', offset: 0.78 },
            { transform: 'none' },
          ],
          520,
          { easing: 'ease-out' },
        );
        timer = window.setTimeout(() => setMood(''), 1600);
      }
      if (next === 'bad')
        void play(
          all.current,
          [
            { transform: 'none' },
            ...[-3, 3, -3, 2].map((x) => ({ transform: `translateX(${x}px) scale(1.12,.8)` })),
            { transform: 'none' },
          ],
          420,
          { easing: 'ease-in-out' },
        );
    });
    const look = (e: PointerEvent) => {
      const item = (e.target as Element | null)?.closest?.(NAV_GAZE);
      const i = item ? [...item.parentElement!.children].indexOf(item) : -1;
      if (eyes.current) eyes.current.style.transform = i < 0 ? '' : `translateX(${6 + i * 1.6}px)`;
    };
    const header = all.current?.closest('.site-header');
    header?.addEventListener('pointerover', look as EventListener);
    header?.addEventListener('pointerleave', look as EventListener);
    return () => {
      window.clearTimeout(timer);
      off();
      header?.removeEventListener('pointerover', look as EventListener);
      header?.removeEventListener('pointerleave', look as EventListener);
    };
  }, []);
  useEffect(() => {
    if (mood === 'ok')
      void play(
        badge.current,
        [{ transform: 'scale(0) rotate(-40deg)' }, { transform: 'none' }],
        240,
        {
          delay: 220,
          easing: SPRING,
        },
      );
    if (mood === 'bad')
      void play(
        badge.current,
        [
          { transform: 'translateY(-14px)', opacity: 0 },
          { transform: 'none', opacity: 1 },
        ],
        180,
        { delay: 120, easing: 'ease-in' },
      );
  }, [mood]);
  return (
    <span className="logo-box" aria-hidden="true">
      <svg
        width={size}
        height={size}
        viewBox="0 0 48 48"
        className={`logo-face${mood ? ` is-${mood}` : ''}`}
      >
        <g className="logo-all" ref={all}>
          <path
            className="logo-skin"
            d="M11.3 37C6.4 37 4 33.7 4 28.7C4 18 13.3 11 24 11C34.7 11 44 18 44 28.7C44 33.7 41.6 37 36.7 37Z"
            fill="#E89AA8"
            strokeWidth="2.2"
            strokeLinejoin="round"
            style={{ stroke: 'var(--dango-outline, #A9506A)' }}
          />
          <g
            fill="none"
            stroke="#3A2A2E"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path ref={eyes} className="logo-eyes" d="M13.7 19.6L14.3 27.1M18.7 19.6L19.3 27.1" />
            <path className="logo-joy" d="M13 25.5q3-6 6 0M25 25.5q3-6 6 0" />
            <path className="logo-hurt" d="M13 21l5 3-5 3M31 21l-5 3 5 3M19 31.5q3-2.6 6 0" />
          </g>
          <g className="logo-cheek" fill="#D9506E">
            <ellipse cx="12" cy="29.5" rx="2.6" ry="1.6" />
            <ellipse cx="32" cy="29.5" rx="2.6" ry="1.6" />
          </g>
          <path
            className="logo-sweat"
            d="M38 14q3.6 5 0 6.4q-3.6-1.4 0-6.4z"
            fill="#8BD8F0"
            stroke="#2f6d92"
          />
        </g>
      </svg>
      {mood && (
        <i className={`logo-badge is-${mood}`} ref={badge}>
          <svg viewBox="0 0 24 24">
            <path d={mood === 'ok' ? 'M4 13l5.5 5.5L20 6.5' : 'M12 4v10M12 20h.01'} />
          </svg>
        </i>
      )}
    </span>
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
          // 让开标题所在的左侧一带，气泡不从字上飘过
          const f = (i + 0.4) / words.length;
          const left = f < 0.12 ? f * 50 : 38 + (f - 0.12) * 66;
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
