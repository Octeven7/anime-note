import { play, still, stop } from './core';

/**
 * 团子滑块：导航、标签页、放送表星期的选中底色从旧位置滑到新位置。
 * 平时没有任何额外元素，选中样式仍由各自的 CSS 决定；只在切换的 320 ms 里
 * 垫一块同样底色的团子，并让选中项自己的底色先透明。
 */
const BOXES = '.main-nav, .tab-bar, .segmented, .day-tabs';
const ON = '[aria-current=page], [aria-selected=true], [aria-pressed=true]';
interface Spot {
  l: number;
  t: number;
  w: number;
  h: number;
}
interface Seen {
  box: Element;
  item: Element | null;
  text: string;
  spot: Spot | null;
}
const memory = new Map<string, Seen>();
const keyOf = (box: Element) =>
  `${box.className}|${box.getAttribute('aria-label') ?? ''}`.replace(' is-sliding', '');
const chosen = (box: Element) =>
  [...box.children].find((c): c is HTMLElement => c.matches(ON)) as HTMLElement | undefined;
const spotOf = (el: HTMLElement): Spot => ({
  l: el.offsetLeft,
  t: el.offsetTop,
  w: el.offsetWidth,
  h: el.offsetHeight,
});
const css = (r: Spot, sy = 1): Keyframe => ({
  left: `${r.l}px`,
  top: `${r.t}px`,
  width: `${r.w}px`,
  height: `${r.h}px`,
  transform: `scaleY(${sy})`,
});

function slide(box: HTMLElement, from: Spot, to: HTMLElement) {
  const b = spotOf(to);
  const old = box.querySelector<HTMLElement>(':scope > .nav-blob');
  const look = getComputedStyle(to);
  // 选中项此刻的底色可能正在过渡，先关掉过渡再读终值
  box.classList.remove('is-sliding');
  const before = to.style.transition;
  to.style.transition = 'none';
  const skin = {
    backgroundColor: look.backgroundColor,
    border: `${look.borderTopWidth} ${look.borderTopStyle} ${look.borderTopColor}`,
    borderRadius: look.borderTopLeftRadius,
    boxShadow: look.boxShadow,
  };
  to.style.transition = before;
  const blob = old ?? document.createElement('i');
  blob.className = 'nav-blob';
  blob.setAttribute('aria-hidden', 'true');
  stop(blob);
  Object.assign(blob.style, skin, css(b));
  if (!old) box.append(blob);
  box.classList.add('is-sliding');
  const token = String(Math.random());
  blob.dataset.run = token;
  const d = b.l - from.l;
  const run =
    Math.abs(from.t - b.t) > 4
      ? play(
          blob,
          [
            { transform: 'scale(.7)', opacity: 0 },
            { transform: 'none', opacity: 1 },
          ],
          220,
        )
      : play(
          blob,
          (() => {
            // 前沿先到、后沿拖着，中段最长也最扁
            const l = d > 0 ? from.l + d * 0.3 : b.l,
              r = d > 0 ? b.l + b.w : from.l + from.w + (b.l + b.w - from.l - from.w) * 0.3;
            return [
              css(from),
              { ...css({ ...b, l, w: r - l }, 0.74), offset: 0.42 },
              { ...css({ ...b, l: b.l + b.w * 0.04, w: b.w * 0.92 }, 1.08), offset: 0.74 },
              css(b),
            ];
          })(),
          320,
          { easing: 'ease-out' },
        );
  void run.then(() => {
    if (blob.dataset.run !== token) return;
    // 选中项的底色立刻回来，不走它自己的过渡，否则会闪一下
    const item = chosen(box);
    if (item) {
      const t = item.style.transition;
      item.style.transition = 'none';
      box.classList.remove('is-sliding');
      blob.remove();
      void item.offsetWidth;
      item.style.transition = t;
    } else {
      box.classList.remove('is-sliding');
      blob.remove();
    }
  });
}

function check(box: HTMLElement) {
  const key = keyOf(box);
  const last = memory.get(key);
  const item = chosen(box);
  const shown = box.offsetParent !== null || getComputedStyle(box).position === 'fixed';
  // 整块重新挂载的标签（比如追番页换子页）接着上一块的位置滑
  const sameBox = last?.box === box,
    takeover = !!last && !sameBox && !last.box.isConnected;
  if (
    last &&
    item &&
    shown &&
    !still() &&
    (sameBox || takeover) &&
    item !== last.item &&
    (item.textContent ?? '') !== last.text
  ) {
    const blob = box.querySelector<HTMLElement>(':scope > .nav-blob');
    let from =
      sameBox && last.item instanceof HTMLElement && last.item.isConnected
        ? spotOf(last.item)
        : last.spot;
    if (blob) {
      const c = getComputedStyle(blob);
      from = {
        l: parseFloat(c.left),
        t: parseFloat(c.top),
        w: parseFloat(c.width),
        h: parseFloat(c.height),
      };
    }
    if (from && from.w) slide(box, from, item);
  }
  memory.set(key, {
    box,
    item: item ?? null,
    text: item?.textContent ?? '',
    spot: item && shown ? spotOf(item) : null,
  });
}

export function startSliders() {
  const all = () => document.querySelectorAll<HTMLElement>(BOXES).forEach((b) => safe(b));
  const safe = (b: HTMLElement) => {
    try {
      check(b);
    } catch {
      b.classList.remove('is-sliding');
      b.querySelector(':scope > .nav-blob')?.remove();
    }
  };
  all();
  const observer = new MutationObserver((records) => {
    const boxes = new Set<HTMLElement>();
    for (const r of records) {
      if (r.type === 'attributes') {
        const box = (r.target as Element).parentElement;
        if (box?.matches(BOXES)) boxes.add(box);
      } else
        for (const n of r.addedNodes) {
          if (!(n instanceof HTMLElement) || n.closest('#motion-layer')) continue;
          if (n.matches(BOXES)) boxes.add(n);
          n.querySelectorAll<HTMLElement>(BOXES).forEach((b) => boxes.add(b));
        }
    }
    boxes.forEach(safe);
  });
  observer.observe(document.getElementById('root') ?? document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['aria-current', 'aria-selected', 'aria-pressed'],
  });
  return () => observer.disconnect();
}
