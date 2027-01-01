import { useLayoutEffect, useRef } from 'react';

const cells = () => [...document.querySelectorAll<HTMLElement>('[data-cell]')];

/**
 * 进出批量整理时每页数量会变，同一部番会换到别的行。
 * 换上新一页之前记住眼前的卡片，换好后滚到让它停在原处，海报就不会突然变成别的番。
 * 只管紧接着切换的那一次更新，翻页和换条件不动滚动位置。
 */
export function useHold(items: unknown, picking: boolean) {
  const last = useRef({ items, picking });
  const armed = useRef(false);
  const spots = useRef<[string, number][]>([]);
  if (last.current.picking !== picking) armed.current = true;
  // 这时页面上还是旧的一页。
  if (last.current.items !== items && armed.current) {
    armed.current = false;
    spots.current = cells()
      .map((el): [string, DOMRect] => [el.dataset.cell!, el.getBoundingClientRect()])
      .filter(([, box]) => box.bottom > 0 && box.top < innerHeight)
      .sort(([, a], [, b]) => Number(a.top < 0) - Number(b.top < 0))
      .map(([id, box]) => [id, box.top]);
  }
  last.current = { items, picking };
  useLayoutEffect(() => {
    const before = spots.current;
    spots.current = [];
    if (!before.length) return;
    const now = new Map(cells().map((el) => [el.dataset.cell!, el]));
    const kept = before.find(([id]) => now.has(id));
    if (!kept) return;
    const moved = now.get(kept[0])!.getBoundingClientRect().top - kept[1];
    if (Math.abs(moved) > 1) window.scrollBy({ top: moved, behavior: 'instant' });
  }, [items]);
}
