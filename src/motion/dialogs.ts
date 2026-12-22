import { OUT, inView, lastPress, layer, mid, pin, play, still, stop, type Box } from './core';

/**
 * 弹窗和抽屉的开合。只观察 body 下弹窗的出现和移除，不参与开关逻辑：
 * 打开时从刚点的按钮里长出来；关闭时功能上已经关掉、焦点已经还回去，
 * 留在屏幕上的是被移除的那块内容，播完就丢，也不挡点击。
 */
export const DIALOG_CLOSED = 'dango-dialog-closed';
export const dialogOpen = () => !!document.querySelector('body > [role=dialog]');
/** 等弹窗都关了再做；没有弹窗就马上做。返回取消函数。 */
export function afterDialog(run: () => void) {
  if (!dialogOpen()) {
    run();
    return () => {};
  }
  const listen = () => {
    if (dialogOpen()) return;
    removeEventListener(DIALOG_CLOSED, listen);
    run();
  };
  addEventListener(DIALOG_CLOSED, listen);
  return () => removeEventListener(DIALOG_CLOSED, listen);
}

const origins = new WeakMap<Element, { el: Element; box: Box }>();
const isDrawer = (el: Element) => el.classList.contains('recorder');
const dialogOf = (node: Node) =>
  node instanceof HTMLElement && node.getAttribute('role') === 'dialog' ? node : null;
const veilOf = (node: Node) =>
  node instanceof HTMLElement && node.classList.contains('dialog-overlay') ? node : null;

function growFrom(el: HTMLElement, from: Box) {
  const a = mid(from),
    b = mid(el);
  return `translate(${a.x - b.x}px,${a.y - b.y}px) scale(${Math.max(0.08, from.width / el.offsetWidth)},${Math.max(0.05, from.height / el.offsetHeight)})`;
}
/** 弹窗靠 translate(-50%,-50%) 居中，动画要在它前面叠加。 */
const baseOf = (el: Element) => {
  const t = getComputedStyle(el).transform;
  return t === 'none' ? '' : ` ${t}`;
};

/**
 * 抽屉滑到位之前，它将要停下的地方点到的还是背景。双击按钮或者手快去点输入框，
 * 都会被当成「点了外面」而关掉，所以进场这一小段不算点外面。Esc 和关闭按钮照常。
 */
let settledAt = 0;
function ignoreEarlyOutside(e: Event) {
  if (performance.now() >= settledAt || !dialogOpen()) return;
  if (!(e.target instanceof Element) || !e.target.classList.contains('dialog-overlay')) return;
  e.stopPropagation();
  e.preventDefault();
}
const OUTSIDE = ['pointerdown', 'mousedown', 'click'] as const;

function open(el: HTMLElement) {
  settledAt = performance.now() + 340;
  const press = lastPress();
  if (press && !el.contains(press.el)) origins.set(el, press);
  const from = press && !el.contains(press.el) && inView(press.box) ? press.box : null;
  if (isDrawer(el)) {
    const w = el.offsetWidth;
    const tag = el.querySelector<HTMLElement>('.issue'),
      tagBox = tag?.getBoundingClientRect();
    void play(
      el,
      [
        { transform: `translateX(${w}px)`, borderRadius: '50% 0 0 50%' },
        { transform: 'translateX(0)', borderRadius: '6% 0 0 6%', offset: 0.72 },
        { transform: 'none', borderRadius: '0' },
      ],
      340,
    );
    const parts = [
      ...el.querySelectorAll('.drawer-header > *, .drawer-scroll > *, .drawer-footer > *'),
    ];
    parts.slice(0, 12).forEach(
      (p, i) =>
        void play(
          p,
          [
            { transform: 'translateX(36px)', opacity: 0 },
            { transform: 'none', opacity: 1 },
          ],
          200,
          { delay: 70 + i * 20 },
        ),
    );
    if (tag && tagBox && from) flyTag(tag, tagBox, from);
    return;
  }
  const base = baseOf(el);
  void play(
    el,
    from
      ? [
          { transform: growFrom(el, from) + base, opacity: 0.4 },
          { transform: `scale(1.02,.985)${base}`, opacity: 1, offset: 0.65 },
          { transform: base.trim() || 'none', opacity: 1 },
        ]
      : [
          { transform: `scale(.94)${base}`, opacity: 0 },
          { transform: base.trim() || 'none', opacity: 1 },
        ],
    from ? 280 : 220,
  );
}
/** 按钮上的话数飞到页头。box 是纸还没动之前量到的位置。 */
function flyTag(tag: HTMLElement, box: Box, from: Box) {
  const flyer = pin(tag, box);
  const a = mid(from),
    b = mid(box);
  void play(tag, [{ opacity: 0 }, { opacity: 0 }], 330);
  void play(
    flyer.el,
    [
      { transform: `translate(${a.x - b.x}px,${a.y - b.y}px) scale(.8)`, opacity: 0.3 },
      {
        transform: `translate(${(a.x - b.x) * 0.35}px,${(a.y - b.y) * 0.35 - 14}px) scale(1.12) rotate(-6deg)`,
        opacity: 1,
        offset: 0.6,
      },
      { transform: 'none', opacity: 1 },
    ],
    330,
    { fill: 'both' },
  ).then(flyer.remove);
}

function close(el: HTMLElement, scrolls: [Element, number][]) {
  const origin = origins.get(el);
  stop(el);
  el.classList.add('motion-ghost');
  layer().append(el);
  scrolls.forEach(([node, top]) => (node.scrollTop = top));
  const done = () => el.remove();
  if (isDrawer(el)) {
    void play(
      el,
      [
        { transform: 'none', borderRadius: '0' },
        { transform: `translateX(${el.offsetWidth + 4}px)`, borderRadius: '40% 0 0 40%' },
      ],
      220,
      { easing: 'cubic-bezier(.5,0,.9,.6)', fill: 'both' },
    ).then(done);
    return;
  }
  const base = baseOf(el);
  const back = origin?.el.isConnected ? origin.el.getBoundingClientRect() : null;
  void play(
    el,
    [
      { transform: base.trim() || 'none', opacity: 1 },
      { transform: (back && inView(back) ? growFrom(el, back) : 'scale(.94)') + base, opacity: 0 },
    ],
    180,
    { easing: 'ease-in', fill: 'both' },
  ).then(done);
}

/** 移除后滚动位置就丢了，开着的时候先记住。 */
const scrolled = new WeakMap<Element, Map<Element, number>>();
function onScroll(e: Event) {
  const node = e.target;
  if (!(node instanceof Element)) return;
  const dialog = node.closest('body > [role=dialog]');
  if (!dialog) return;
  const map = scrolled.get(dialog) ?? new Map<Element, number>();
  map.set(node, node.scrollTop);
  scrolled.set(dialog, map);
}

export function startDialogMotion() {
  const observer = new MutationObserver((records) => {
    let closed = false;
    for (const record of records) {
      for (const node of record.addedNodes) {
        const dialog = dialogOf(node);
        try {
          if (dialog?.isConnected && !still()) open(dialog);
          const veil = veilOf(node);
          if (veil) void play(veil, [{ opacity: 0 }, { opacity: 1 }], 200, { easing: OUT });
        } catch {
          /* 只丢动画 */
        }
      }
      for (const node of record.removedNodes) {
        const dialog = dialogOf(node),
          veil = veilOf(node);
        if (dialog) closed = true;
        if (still() || node.isConnected) continue;
        try {
          if (dialog) close(dialog, [...(scrolled.get(dialog) ?? [])]);
          if (veil) {
            veil.classList.add('motion-ghost');
            layer().prepend(veil);
            void play(veil, [{ opacity: 1 }, { opacity: 0 }], 200, { fill: 'both' }).then(() =>
              veil.remove(),
            );
          }
        } catch {
          (node as Element).remove?.();
        }
      }
    }
    if (closed) dispatchEvent(new Event(DIALOG_CLOSED));
  });
  observer.observe(document.body, { childList: true });
  document.addEventListener('scroll', onScroll, { capture: true, passive: true });
  OUTSIDE.forEach((t) => addEventListener(t, ignoreEarlyOutside, true));
  return () => {
    observer.disconnect();
    document.removeEventListener('scroll', onScroll, true);
    OUTSIDE.forEach((t) => removeEventListener(t, ignoreEarlyOutside, true));
  };
}
