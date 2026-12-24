/**
 * 按历史记录条目记住滚动位置。浏览器前进、后退回到某个条目时恢复原位置，新的跳转仍回到顶部。
 *
 * 每个条目在 history.state.navKey 里放一个随机标识。hashchange 时若当前条目已有标识，
 * 说明是前进或后退；没有则是新跳转，补一个标识。替换地址时请保留 history.state。
 */
const positions = new Map<string, number>();
let currentKey = '';
let lastScroll = 0;
let cancelRestore: (() => void) | null = null;

const newKey = () => Math.random().toString(36).slice(2, 10);
function keyOf(state: unknown) {
  const key = (state as { navKey?: unknown } | null)?.navKey;
  return typeof key === 'string' ? key : null;
}
function tag() {
  const key = newKey();
  history.replaceState({ ...(history.state ?? {}), navKey: key }, '');
  return key;
}

export function startScrollMemory() {
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  currentKey = keyOf(history.state) ?? tag();
  lastScroll = window.scrollY;
  const onScroll = () => {
    lastScroll = window.scrollY;
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  return () => window.removeEventListener('scroll', onScroll);
}

/** 在 hashchange 里、渲染新页面之前调用。返回需要恢复到的位置；新跳转返回 0。 */
export function routeChanged() {
  positions.set(currentKey, lastScroll);
  const existing = keyOf(history.state);
  currentKey = existing ?? tag();
  return existing ? (positions.get(existing) ?? 0) : 0;
}

/** 内容异步加载，页面高度不够时位置会被截断，所以最多重试约 2 秒；用户自己滚动就停止。 */
export function restoreScroll(target: number) {
  cancelRestore?.();
  window.scrollTo(0, target);
  if (target <= 0) return;
  let frame = 0;
  const deadline = performance.now() + 2000;
  const stop = () => {
    cancelAnimationFrame(frame);
    for (const type of ['wheel', 'touchstart', 'keydown', 'pointerdown'])
      window.removeEventListener(type, stop);
    cancelRestore = null;
  };
  const tick = () => {
    window.scrollTo(0, target);
    if (Math.abs(window.scrollY - target) < 2 || performance.now() > deadline) stop();
    else frame = requestAnimationFrame(tick);
  };
  for (const type of ['wheel', 'touchstart', 'keydown', 'pointerdown'])
    window.addEventListener(type, stop, { passive: true });
  cancelRestore = stop;
  frame = requestAnimationFrame(tick);
}
