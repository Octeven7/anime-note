import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { Button } from './ui/button';
import { SPRING, play } from '../motion/core';

const BODY =
  'M49.2 148C29.6 148 20 134.7 20 114.7C20 71.9 57.2 44 100 44C142.8 44 180 71.9 180 114.7C180 134.7 170.4 148 150.8 148Z';
const blush = (a: number, b: number) =>
  [a, b].map((x) => <ellipse key={x} cx={x} cy="115" rx="10" ry="6" fill="#f2738f" opacity=".4" />);
const eyes = (...xs: number[]) => xs.map((x) => `M${x} 80l2.5 29`).join('');
const DANGOS = [
  { skin: '#e89aa8', line: '#a9506a', eyes: eyes(60, 80), cheeks: blush(46, 98) },
  { skin: '#f6efdf', line: '#b5a383', eyes: eyes(86, 112), cheeks: blush(68, 132) },
  {
    skin: '#b8dba4',
    line: '#5c8f4c',
    eyes: 'M72 94q10 10 20 0M108 94q10 10 20 0',
    cheeks: blush(70, 130),
    sprout: true,
  },
];

/**
 * 看完一部的庆祝：三只团子依次穿上竹签，不到一秒播完。
 * 是否改成「看完」由用户自己点，这里只问一句。
 */
export function FinishCard({
  title,
  ask,
  busy,
  onDone,
  onClose,
}: {
  title: string;
  ask: boolean;
  busy: boolean;
  onDone: () => void;
  onClose: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  // 打开时要问的，标好之后也留一会儿再收
  const [asked] = useState(ask);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const ds = [...el.querySelectorAll('.skewer-dango')];
    void play(
      el,
      [
        { transform: 'translateY(10px) scale(.88)', opacity: 0 },
        { transform: 'none', opacity: 1 },
      ],
      220,
    );
    void play(
      el.querySelector('.skewer-stick'),
      [{ transform: 'scaleX(0)' }, { transform: 'none' }],
      150,
    );
    ds.forEach((d, i) => {
      void play(
        d,
        [
          { transform: `translateX(${460 - i * 110}px) scale(.9,1.05)`, opacity: 0 },
          { transform: `translateX(${230 - i * 55}px) scale(1.12,.92)`, opacity: 1, offset: 0.35 },
          { transform: 'scale(.82,1.12)', opacity: 1, offset: 0.72 },
          { transform: 'none', opacity: 1 },
        ],
        260,
        { delay: 110 + i * 170, easing: 'ease-out' },
      );
      // 后来的团子到位时，前面的被挤一下
      if (i < 2)
        void play(
          d,
          [
            { transform: 'none' },
            { transform: 'scale(.88,1.08)', offset: 0.4 },
            { transform: 'none' },
          ],
          170,
          { delay: 610 + i * 40, fill: 'none' },
        );
    });
    void play(
      el.querySelector('.finish-title'),
      [
        { transform: 'translateY(8px) scale(.7)', opacity: 0 },
        { transform: 'none', opacity: 1 },
      ],
      180,
      { delay: 700, easing: SPRING },
    );
  }, []);
  useEffect(() => {
    if (ask) return;
    const timer = setTimeout(() => close.current(), asked ? 1600 : 4500);
    return () => clearTimeout(timer);
  }, [ask, asked]);
  // 卡片在屏幕中间，点旁边或按 Esc 就收起；不拦那次点击
  useEffect(() => {
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) close.current();
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close.current();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, []);
  return (
    <div className="finish-card" ref={root} role="status">
      <svg className="skewer" viewBox="0 8 330 62" aria-hidden="true">
        <path
          className="skewer-stick"
          d="M14 45H312"
          stroke="#c99a5b"
          strokeWidth="7"
          strokeLinecap="round"
        />
        {DANGOS.map((d, i) => (
          <g key={d.skin} transform={`translate(${62 + i * 64} 4) scale(.42)`}>
            <g className="skewer-dango">
              {d.sprout && (
                <path
                  d="M100 46V26M100 31C91 20 78 22 78 30C86 37 95 36 100 31ZM100 26C110 13 125 16 124 25C115 32 105 31 100 26Z"
                  fill="#8cc47a"
                  stroke="#4f7f43"
                  strokeWidth="3.6"
                  strokeLinejoin="round"
                />
              )}
              <path
                d={BODY}
                fill={d.skin}
                stroke={d.line}
                strokeWidth="5.4"
                strokeLinejoin="round"
              />
              <path
                d={d.eyes}
                fill="none"
                stroke="#3a2a2e"
                strokeWidth="7.5"
                strokeLinecap="round"
              />
              {d.cheeks}
            </g>
          </g>
        ))}
      </svg>
      <div className="finish-title">
        看完啦
        <small>{title}</small>
      </div>
      {ask && (
        <div className="finish-actions">
          <Button className="small" disabled={busy} onClick={onDone}>
            标为看完
          </Button>
          <Button variant="outline" className="small" onClick={onClose}>
            先不用
          </Button>
        </div>
      )}
      <button type="button" className="finish-close" aria-label="收起" onClick={onClose}>
        <X size={18} />
      </button>
    </div>
  );
}
