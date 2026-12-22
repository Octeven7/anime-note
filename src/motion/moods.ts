import { layer, mid, play, still, stop } from './core';

const T = (...list: [transform: string, offset?: number][]): Keyframe[] =>
  list.map(([transform, offset]) => (offset === undefined ? { transform } : { transform, offset }));
const REST = 'none';

/** 点中观感时，那只团子按自己的脾气动一下。root 里要有 .feel-face。 */
export function feelMood(root: Element | null | undefined, index: number) {
  const svg = root?.querySelector('.feel-face');
  const g = svg?.querySelector('.fd-all');
  if (!svg || !g || still()) return;
  const eyes = svg.querySelector('.fd-eyes'),
    extra = svg.querySelector('.fd-extra');
  [g, eyes, extra].forEach(stop);
  if (index === 0)
    // 芋泥：先鼓成一团，再化开
    void play(
      g,
      T(
        [REST],
        ['scale(.72,1.5)', 0.22],
        ['scale(1.22,.62)', 0.55],
        ['scale(.95,1.08)', 0.8],
        [REST],
      ),
      440,
      { easing: 'ease-in-out' },
    );
  if (index === 1) {
    // 汽水：泄气歪倒，汗珠滑下来
    void play(
      g,
      T(
        [REST],
        ['scale(.94,1.16) rotate(4deg)', 0.25],
        ['scale(1.14,.74) rotate(-7deg)', 0.6],
        [REST],
      ),
      440,
    );
    void play(
      extra,
      [
        { transform: 'translateY(-7px)', opacity: 0 },
        { transform: REST, opacity: 1, offset: 0.5 },
        { transform: 'translateY(9px)', opacity: 1, offset: 0.85 },
        { transform: REST, opacity: 1 },
      ],
      460,
    );
  }
  if (index === 2)
    void play(eyes, T(['scaleY(1)'], ['scaleY(.1)', 0.4], ['scaleY(.1)', 0.6], ['scaleY(1)']), 300);
  if (index === 3)
    void play(
      g,
      T(
        [REST],
        ['scale(1.1,.84) rotate(6deg)', 0.25],
        ['translateY(-4px) scale(.95,1.07)', 0.5],
        ['scale(1.07,.9) rotate(-5deg)', 0.75],
        [REST],
      ),
      400,
    );
  if (index === 4) {
    void play(
      g,
      T(
        [REST],
        ['translateY(4px) scale(1.2,.72)', 0.2],
        ['translateY(-14px) scale(.9,1.14) rotate(-9deg)', 0.52],
        ['translateY(4px) scale(1.14,.84)', 0.8],
        [REST],
      ),
      460,
      { easing: 'ease-out' },
    );
    const c = mid(svg);
    [
      [-34, -26],
      [32, -30],
      [-40, 6],
      [40, 2],
    ].forEach(([x, y], k) => {
      const s = document.createElement('span');
      s.className = 'motion-spark';
      s.style.left = `${c.x}px`;
      s.style.top = `${c.y}px`;
      s.innerHTML =
        '<svg width="14" height="14" viewBox="0 0 24 24"><path d="M12 1q1.6 9.4 11 11q-9.4 1.6-11 11q-1.6-9.4-11-11q9.4-1.6 11-11z" fill="#ffd34d" stroke="#1f2340" stroke-width="2"/></svg>';
      layer().append(s);
      void play(
        s,
        [
          { transform: 'scale(.2)', opacity: 0 },
          { transform: `translate(${x * 0.8}px,${y * 0.8}px) scale(1)`, opacity: 1, offset: 0.5 },
          { transform: `translate(${x}px,${y}px) scale(.1) rotate(60deg)`, opacity: 0 },
        ],
        340,
        { delay: 110 + k * 12 },
      ).then(() => s.remove());
    });
  }
}

/* ---------- 页头团子的反应 ---------- */
export type LogoMood = 'ok' | 'bad' | 'nod' | 'calm';
const EVENT = 'dango-mood';
/** ok：保存成功；bad：保存失败，一直留到下次成功；nod：小操作成功，点个头；calm：恢复平常。 */
export const logoMood = (mood: LogoMood) =>
  window.dispatchEvent(new CustomEvent(EVENT, { detail: mood }));
export function onLogoMood(listen: (mood: LogoMood) => void) {
  const handler = (e: Event) => listen((e as CustomEvent<LogoMood>).detail);
  window.addEventListener(EVENT, handler);
  return () => window.removeEventListener(EVENT, handler);
}

/** 盖一个「已看」章，盖完自己揭走。 */
export function stampOn(el: Element | null | undefined, text = '已看') {
  if (!el || still()) return;
  const c = mid(el);
  const s = document.createElement('span');
  s.className = 'motion-stamp';
  s.textContent = text;
  layer().append(s);
  s.style.left = `${Math.max(8, Math.min(innerWidth - s.offsetWidth - 8, c.x - s.offsetWidth / 2))}px`;
  s.style.top = `${c.y - s.offsetHeight / 2}px`;
  void play(
    s,
    [
      {
        transform: 'translateY(-26px) rotate(6deg) scale(2)',
        opacity: 0,
        easing: 'cubic-bezier(.6,0,.9,.5)',
      },
      { transform: 'rotate(-12deg) scale(.92)', opacity: 1, offset: 0.17 },
      { transform: 'rotate(-12deg)', opacity: 1, offset: 0.3 },
      { transform: 'rotate(-12deg)', opacity: 1, offset: 0.78 },
      { transform: 'rotate(-12deg)', opacity: 0 },
    ],
    860,
  ).then(() => s.remove());
}
/** 没存上：左右晃一下。 */
export const shake = (el: Element | null | undefined) =>
  void play(
    el,
    [0, -9, 8, -6, 4, 0].map((x) => ({ transform: `translateX(${x}px)` })),
    380,
    { easing: 'ease-in-out' },
  );
export const squash = (el: Element | null | undefined, delay = 0) =>
  void play(
    el,
    [{ transform: 'none' }, { transform: 'scale(1.12,.84)', offset: 0.4 }, { transform: 'none' }],
    240,
    { delay },
  );
