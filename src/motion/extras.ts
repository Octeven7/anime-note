import { flushSync } from 'react-dom';
import { INOUT, inView, layer, pin, play, still, stop } from './core';

/** 6 收进书架：海报沿弧线飞到导航的「追番」。加入成功之后才调用。 */
export function flyToShelf(poster: Element | null | undefined) {
  if (!poster || still()) return;
  const goal = [
    ...document.querySelectorAll<HTMLElement>('.main-nav button, .tab-bar button'),
  ].find((b) => b.textContent?.trim() === '追番' && b.offsetWidth > 0);
  const a = poster.getBoundingClientRect();
  if (!goal || !inView(a)) return;
  const b = goal.getBoundingClientRect();
  const size = 50;
  const flyer = pin(poster, a);
  const k = size / flyer.el.offsetWidth;
  const c0 = { x: a.left + a.width / 2, y: a.top + a.height / 2 };
  const q = { x: b.left + b.width / 2, y: b.top + b.height / 2 };
  const c = { x: c0.x + (q.x - c0.x) * 0.25, y: Math.min(c0.y, q.y) - 20 };
  const frames = Array.from({ length: 13 }, (_, n) => {
    const t = n / 12,
      u = 1 - t;
    const x = u * u * c0.x + 2 * u * t * c.x + t * t * q.x,
      y = u * u * c0.y + 2 * u * t * c.y + t * t * q.y;
    return {
      transform: `translate(${x - c0.x}px,${y - c0.y}px) rotate(${-14 * Math.sin(t * Math.PI)}deg) scale(${k * (1.9 - 1.4 * t)})`,
      opacity: t > 0.95 ? 0.2 : 1,
    };
  });
  void play(flyer.el, frames, 300, { easing: 'cubic-bezier(.45,.05,.75,.7)', fill: 'both' }).then(
    () => {
      flyer.remove();
      stop(goal);
      void play(
        goal,
        [
          { transform: 'none' },
          { transform: 'scale(1.16,.9)', offset: 0.35 },
          { transform: 'scale(.97,1.08)', offset: 0.7 },
          { transform: 'none' },
        ],
        160,
        { easing: 'ease-out' },
      );
    },
  );
}

/** 7 揭胶带：样式已经切换，这里只补胶带揭开或贴上的过程。 */
export function peelTape(text: Element | null | undefined, reveal: boolean) {
  if (!text || still()) return;
  const range = document.createRange();
  range.selectNodeContents(text);
  const rects = [...range.getClientRects()].filter((r) => r.width > 2 && inView(r)).slice(0, 24);
  rects.forEach((r, i) => {
    const tape = document.createElement('i');
    tape.className = 'motion-tape';
    Object.assign(tape.style, {
      left: `${r.left - 3}px`,
      top: `${r.top}px`,
      width: `${r.width + 4}px`,
      height: `${r.height}px`,
    });
    layer().append(tape);
    if (!reveal) {
      void play(tape, [{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 0 0 0)' }], 160, {
        delay: Math.min(i * 40, 120),
        fill: 'both',
      }).then(() => tape.remove());
      return;
    }
    const delay = Math.min(i * 60, 120);
    const curl = document.createElement('i');
    curl.className = 'motion-curl';
    Object.assign(curl.style, {
      left: `${r.left - 6}px`,
      top: `${r.top - 1}px`,
      height: `${r.height + 2}px`,
    });
    layer().append(curl);
    void play(tape, [{ clipPath: 'inset(0 0 0 0)' }, { clipPath: 'inset(0 0 0 100%)' }], 200, {
      delay,
      easing: 'ease-in-out',
      fill: 'both',
    }).then(() => tape.remove());
    void play(
      curl,
      [
        { transform: 'scaleX(.5)', easing: 'ease-in-out' },
        { transform: `translateX(${r.width}px) scaleX(1.3)`, opacity: 1, offset: 200 / 260 },
        { transform: `translate(${r.width + 10}px,12px) rotate(24deg)`, opacity: 0 },
      ],
      260,
      { delay, easing: 'linear', fill: 'both' },
    ).then(() => curl.remove());
  });
}

/* ---------- 8 昼夜 ---------- */
const LOGO = [
  [11.3, 37],
  [6.4, 37, 4, 33.7, 4, 28.7],
  [4, 18, 13.3, 11, 24, 11],
  [34.7, 11, 44, 18, 44, 28.7],
  [44, 33.7, 41.6, 37, 36.7, 37],
];
const blobPath = (x: number, y: number, s: number) =>
  `path("${LOGO.map((seg, i) => (i ? 'C' : 'M') + seg.map((v, k) => (k % 2 ? y + (v - 25) * s : x + (v - 24) * s).toFixed(1)).join(' ')).join('')}Z")`;
/** 新的颜色从按钮里以团子的形状漫开。apply 必须同步改好主题。 */
export function switchTheme(from: Element | null | undefined, apply: () => void) {
  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => { ready: Promise<void>; finished: Promise<void> };
  };
  if (still() || !doc.startViewTransition || !from) return apply();
  const r = from.getBoundingClientRect(),
    x = r.left + r.width / 2,
    y = r.top + r.height / 2;
  const far = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  const root = document.documentElement;
  root.classList.add('theme-switching');
  const done = () => root.classList.remove('theme-switching');
  try {
    const t = doc.startViewTransition(() => flushSync(apply));
    t.ready
      .then(() =>
        root.animate(
          { clipPath: [blobPath(x, y, 0.4), blobPath(x, y, far / 10)] },
          {
            duration: 480,
            easing: INOUT,
            fill: 'both',
            pseudoElement: '::view-transition-new(root)',
          },
        ),
      )
      .catch(() => {});
    t.finished.catch(() => {}).then(done);
  } catch {
    done();
    apply();
  }
}
