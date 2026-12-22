import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { SPRING, play, slideFrom, still, stop } from './core';

/** 数字滚动：值变了，旧的滚走、新的滚进来。读屏只读到新值；ready 之前的变化是读取数据，不滚。 */
export function Roll({ value, ready = true }: { value: string | number; ready?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  const last = useRef(value);
  const wasReady = useRef(ready);
  useLayoutEffect(() => {
    const old = last.current,
      settled = wasReady.current && ready;
    last.current = value;
    wasReady.current = ready;
    const box = ref.current;
    if (old === value || !settled || !box || still()) return;
    const up = !(Number(value) < Number(old));
    const gone = document.createElement('span');
    gone.className = 'roll-old';
    gone.setAttribute('aria-hidden', 'true');
    gone.textContent = String(old);
    box.querySelectorAll('.roll-old').forEach((n) => n.remove());
    box.append(gone);
    const now = box.firstElementChild;
    stop(now);
    box.classList.add('is-rolling');
    void play(now, [{ transform: `translateY(${up ? 100 : -100}%)` }, { transform: 'none' }], 240, {
      easing: SPRING,
    });
    void play(
      gone,
      [{ transform: 'none' }, { transform: `translateY(${up ? -110 : 110}%)` }],
      200,
      {
        fill: 'both',
      },
    ).then(() => {
      gone.remove();
      if (!box.querySelector('.roll-old')) box.classList.remove('is-rolling');
    });
  }, [value, ready]);
  return (
    <span className="roll" ref={ref}>
      <span>{value}</span>
    </span>
  );
}

/**
 * 列表补位：条目增减后，留下来的从旧位置滑到新位置。
 * 旧位置按相对列表左上角记，滚动不影响；中途换成占位再回来也接得上。
 * 只处理一两条的增减，翻页和换筛选条件时整批都变，不动。
 */
export function useReflow(ref: RefObject<HTMLElement | null>, keys: string[], ready = true) {
  const spots = useRef(new Map<string, { x: number; y: number }>());
  const signature = keys.join('\n');
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box || !ready) return;
    const items = [...box.children].filter(
      (c) => !(c as HTMLElement).dataset.skip,
    ) as HTMLElement[];
    const before = spots.current;
    const next = new Map<string, { x: number; y: number }>();
    items.forEach((el, i) => keys[i] && next.set(keys[i], { x: el.offsetLeft, y: el.offsetTop }));
    const kept = [...next.keys()].filter((k) => before.has(k)).length;
    const changed = before.size - kept + (next.size - kept);
    if (before.size && changed > 0 && changed <= 3 && kept > 0 && !still())
      items.forEach((el, i) => {
        const a = before.get(keys[i]),
          b = next.get(keys[i]);
        if (a && b && el.getBoundingClientRect().top < innerHeight + 200)
          slideFrom(el, a.x - b.x, a.y - b.y);
      });
    spots.current = next;
  }, [signature, ready]);
}

export function usePlaceholder(view: string, result: { data: unknown; loading: boolean }) {
  const data = useRef<unknown>(null),
    shown = useRef<string | null>(null);
  if (result.data !== data.current) {
    data.current = result.data;
    shown.current = view;
  }
  return result.loading && !(result.data && shown.current === view);
}
