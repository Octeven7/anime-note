/**
 * 动画的公共底座。约定：
 *  - 元素样式先到终态，动画只补过程；动画被取消、跳过或失败时页面仍然是对的。
 *  - 任何功能都不等动画：需要接在动画后面的只能是装饰。
 *  - 系统开启「减少动态效果」或页面在后台时，全部直接到终态。
 */
export const OUT = 'cubic-bezier(.2,.9,.3,1)';
export const SPRING = 'cubic-bezier(.3,1.6,.5,1)';
export const INOUT = 'cubic-bezier(.5,0,.3,1)';

const ID = 'dango';
const query =
  typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
/** 现在能不能播：减少动态、后台标签页、不支持 WAAPI 时都不播。 */
export const still = () =>
  !!query?.matches ||
  typeof document === 'undefined' ||
  document.hidden ||
  typeof Element.prototype.animate !== 'function';

/** 播一段，结束后自动撤掉，不在元素上留下任何东西。返回的 Promise 一定会完成。 */
export function play(
  el: Element | null | undefined,
  frames: Keyframe[],
  duration: number,
  options: KeyframeAnimationOptions = {},
): Promise<void> {
  if (!el || still()) return Promise.resolve();
  let animation: Animation;
  try {
    animation = el.animate(frames, {
      fill: 'backwards',
      easing: OUT,
      ...options,
      id: ID,
      duration,
    });
  } catch {
    return Promise.resolve();
  }
  // 标签页中途切到后台时 finished 可能迟迟不来，用定时器兜底。
  const total = duration * (Number(options.iterations) || 1) + (Number(options.delay) || 0);
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, total + 200);
    animation.finished
      .catch(() => {})
      .then(() => {
        clearTimeout(timer);
        resolve();
      });
  });
}
/** 只停自己播的，不动 CSS 动画。 */
export function stop(el: Element | null | undefined) {
  el?.getAnimations?.().forEach((a) => a.id === ID && a.cancel());
}

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}
export const mid = (el: Element | Box) => {
  const b = 'getBoundingClientRect' in el ? el.getBoundingClientRect() : el;
  return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
};
export const inView = (b: Box) =>
  b.width > 0 &&
  b.height > 0 &&
  b.top < innerHeight &&
  b.top + b.height > 0 &&
  b.left < innerWidth &&
  b.left + b.width > 0;

/** 飞行物、替身等临时元素都放这里：不挡点击，读屏也看不到。 */
export function layer() {
  let el = document.getElementById('motion-layer');
  if (!el) {
    el = document.createElement('div');
    el.id = 'motion-layer';
    el.setAttribute('aria-hidden', 'true');
    el.inert = true;
    document.body.append(el);
  }
  return el;
}
/** 复制一个元素当替身。图片画成 canvas：原图的 blob 地址随时可能被回收，画布不会空一下。 */
export function replica<T extends Element>(el: T): T {
  const copy = el.cloneNode(true) as T;
  copy.removeAttribute('id');
  copy.querySelectorAll('[id]').forEach((n) => !n.closest('svg') && n.removeAttribute('id'));
  const from = [
    ...(el.matches('img') ? [el] : []),
    ...el.querySelectorAll('img'),
  ] as HTMLImageElement[];
  const to = [...(copy.matches('img') ? [copy] : []), ...copy.querySelectorAll('img')];
  from.forEach((img, i) => {
    if (!img.complete || !img.naturalWidth || !to[i] || to[i] === (copy as Element)) return;
    const canvas = document.createElement('canvas');
    const w = Math.min(
      img.naturalWidth,
      Math.ceil(img.offsetWidth * Math.min(2, devicePixelRatio)) || 1,
    );
    canvas.width = w;
    canvas.height = Math.max(1, Math.round((w * img.offsetHeight) / (img.offsetWidth || 1)));
    canvas.className = img.className;
    // object-fit: cover
    const k = Math.max(canvas.width / img.naturalWidth, canvas.height / img.naturalHeight);
    const cw = img.naturalWidth * k,
      ch = img.naturalHeight * k;
    canvas
      .getContext('2d')
      ?.drawImage(img, (canvas.width - cw) / 2, (canvas.height - ch) / 2, cw, ch);
    canvas.style.cssText = img.style.cssText;
    to[i].replaceWith(canvas);
  });
  const areas = el.querySelectorAll('textarea');
  copy.querySelectorAll('textarea').forEach((a, i) => (a.value = areas[i]?.value ?? ''));
  return copy;
}
/**
 * 把替身按原位置放进 layer。外层套一串只保留类名的祖先（display: contents），
 * 这样「.a .b」形式的样式照常命中。
 */
export function pin(el: Element, box: Box = el.getBoundingClientRect(), host: Element = layer()) {
  const copy = replica(el) as unknown as HTMLElement;
  const node = el as HTMLElement;
  const w = node.offsetWidth || box.width,
    h = node.offsetHeight || box.height;
  const c = mid(box);
  let outer: HTMLElement = copy;
  for (let p = el.parentElement; p && p !== document.body && p.id !== 'root'; p = p.parentElement) {
    const shell = document.createElement(p.tagName === 'MAIN' ? 'div' : p.tagName);
    shell.className = p.className;
    shell.style.display = 'contents';
    shell.append(outer);
    outer = shell;
  }
  Object.assign(copy.style, {
    position: 'fixed',
    left: `${c.x - w / 2}px`,
    top: `${c.y - h / 2}px`,
    width: `${w}px`,
    height: `${h}px`,
    margin: '0',
    animation: 'none',
    transition: 'none',
    boxSizing: 'border-box',
  });
  host.append(outer);
  return { el: copy, remove: () => outer.remove() };
}

/* ---------- 最近一次点击：弹窗从哪长出来、海报从哪飞起 ---------- */
let press: { el: Element; box: Box; at: number } | null = null;
export function trackPress() {
  const onClick = (e: Event) => {
    const el = (e.target as Element | null)?.closest?.('a,button,[role=button],label,summary');
    if (el) press = { el, box: el.getBoundingClientRect(), at: performance.now() };
  };
  document.addEventListener('click', onClick, true);
  return () => document.removeEventListener('click', onClick, true);
}
export const lastPress = (within = 1500) =>
  press && performance.now() - press.at < within ? press : null;

/* ---------- 换位 ---------- */
export type Spots = Map<string, { left: number; top: number }>;
/** 从旧位置滑到新位置。hop 那一个跳过去，其余平移。 */
export function slideFrom(el: Element, dx: number, dy: number, hop = false, duration = 260) {
  if (Math.abs(dx) + Math.abs(dy) < 1) return;
  void play(
    el,
    hop
      ? [
          { transform: `translate(${dx}px,${dy}px)` },
          {
            transform: `translate(${dx * 0.45}px,${dy * 0.45 - 16}px) scale(1.12) rotate(-5deg)`,
            offset: 0.5,
          },
          { transform: 'scale(1.06,.9)', offset: 0.84 },
          { transform: 'none' },
        ]
      : [{ transform: `translate(${dx}px,${dy}px)` }, { transform: 'none' }],
    hop ? 300 : duration,
    { easing: hop ? 'ease-out' : OUT },
  );
}
/** 被删掉的卡片：留个替身在原位揭走，真正的元素该怎么消失就怎么消失。 */
export function liftOff(el: Element | null | undefined) {
  if (!el || still()) return;
  const box = el.getBoundingClientRect();
  if (!inView(box)) return;
  const ghost = pin(el, box);
  void play(
    ghost.el,
    [
      { transform: 'none', opacity: 1 },
      { transform: 'translate(10px,-34px) rotate(8deg) scale(1.04)', opacity: 0 },
    ],
    220,
    { fill: 'both' },
  ).then(ghost.remove);
}
