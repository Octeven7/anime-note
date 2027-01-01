import { flushSync } from 'react-dom';
import { INOUT, inView, lastPress, layer, mid, pin, play, still, stop, type Box } from './core';

/**
 * 整页转场。旧页面在切换前按「贴纸」拆成替身，放进不挡点击的浮层里离场；
 * 新页面立刻就位、立刻能点，只补一段逐件贴上的过程。
 * 任何一步出错都只丢动画，不影响换页。
 */
const NAV_ORDER = ['/catalog', '/library', '/schedule', '/companion', '/settings'];
export const familyOf = (path: string) => {
  if (path.startsWith('/subject/')) return path;
  if (path === '/notes' || path.startsWith('/library')) return '/library';
  if (path.startsWith('/settings')) return '/settings';
  if (path.startsWith('/companion')) return '/companion';
  if (path.startsWith('/admin')) return '/admin';
  return path;
};
const isSubject = (family: string) => family.startsWith('/subject/');
/** 按主导航的顺序决定往哪边走；不在导航上的页面算在最右边。 */
export const direction = (from: string, to: string) => {
  const at = (f: string) => {
    const i = NAV_ORDER.indexOf(f);
    return i < 0 ? NAV_ORDER.length : i;
  };
  return at(to) >= at(from) ? 1 : -1;
};

const LIMIT = 48;
/** 把页面拆成一件件贴纸：有底色或描边的整块算一件，纯布局的容器往里拆。 */
export function pieces(root: Element, limit = LIMIT): HTMLElement[] {
  const out: HTMLElement[] = [];
  const visit = (el: Element, depth: number) => {
    for (const child of el.children) {
      if (out.length >= limit) return;
      if (!(child instanceof HTMLElement)) continue;
      const box = child.getBoundingClientRect();
      const css = getComputedStyle(child);
      if (css.display === 'contents') {
        visit(child, depth);
        continue;
      }
      if (!inView(box) || css.position === 'fixed' || css.visibility === 'hidden') continue;
      const painted =
        css.backgroundColor !== 'rgba(0, 0, 0, 0)' ||
        parseFloat(css.borderTopWidth) > 0 ||
        child.classList.contains('detail-poster');
      if (!painted && depth < 6 && child.children.length && box.height > 90)
        visit(child, depth + 1);
      else out.push(child);
    }
  };
  visit(root, 0);
  return out;
}

const posterIn = (el: Element | null | undefined) =>
  el?.querySelector<HTMLElement>('.poster') ?? null;
const seen = (el: HTMLElement | null) => (el && inView(el.getBoundingClientRect()) ? el : null);

interface Trip {
  finish: () => void;
}
let trip: Trip | null = null;
export const finishTrip = () => trip?.finish();

/** 每部番是从哪一页点进来的。只有回到那一页，海报才飞回去。 */
const cameFrom = new Map<string, string>();
/** 回程时列表数据没到，最多等最新结果这么久，等待期间不显示飞行的海报。 */
const HOLD = 450;

/** 换页：commit 里真正更新路由。 */
export function changePage(
  from: string,
  to: string,
  commit: () => void,
  scroll: () => void = () => {},
) {
  const a = familyOf(from),
    b = familyOf(to);
  if (isSubject(b) && !isSubject(a)) cameFrom.set(b, a);
  // 上一段还没播完就直接跳到它的终点，再从那里出发
  finishTrip();
  const main = document.getElementById('main');
  if (a === b || !main || still() || document.querySelector('[role=dialog]')) return commit();
  let start: ReturnType<typeof capture> | null = null;
  try {
    start = capture(main, a, b);
  } catch {
    document.querySelector('.motion-page')?.remove();
  }
  flushSync(commit);
  // 先滚到位再量位置，否则新页面的贴纸和海报会对不上
  scroll();
  if (!start) return;
  try {
    trip = run(main, start);
  } catch {
    start.stage.remove();
    document.documentElement.classList.remove('hero-flying');
  }
}

function capture(main: HTMLElement, from: string, to: string) {
  const stage = document.createElement('div');
  stage.className = 'motion-page';
  stage.setAttribute('aria-hidden', 'true');
  stage.inert = true;
  const opening = isSubject(to),
    closing = isSubject(from) && !opening;
  // 主角：点开的那张海报，或详情页的海报
  let hero: HTMLElement | null = null,
    card: Element | null = null;
  if (opening) {
    const href = `#${to}`;
    const press = lastPress()?.el;
    const link = press?.isConnected ? press.closest(`a[href="${CSS.escape(href)}"]`) : null;
    card = link?.closest('.airing-card,.shelf-card,.catalog-card') ?? link ?? null;
    hero = seen(posterIn(card));
    if (!hero) {
      card =
        [...main.querySelectorAll(`a[href="${CSS.escape(href)}"]`)].find((l) =>
          seen(posterIn(l)),
        ) ?? null;
      hero = posterIn(card);
    }
  } else if (closing && cameFrom.get(from) === to)
    hero = seen(main.querySelector<HTMLElement>('.detail-poster .poster'));
  const heroBox = hero?.getBoundingClientRect();
  const list = pieces(main).map((el) => ({ el, box: el.getBoundingClientRect() as Box }));
  document.body.append(stage);
  const out = list.map(({ el, box }) => ({
    ghost: pin(el, box, stage).el,
    box,
    card: el === card,
    el,
  }));
  // 详情海报只参与有落点的飞回，不跟着旧页副本叠在新页面上。
  if (isSubject(from))
    stage.querySelectorAll<HTMLElement>('.detail-poster').forEach((el) => {
      el.style.visibility = 'hidden';
    });
  const flyer = hero && heroBox ? pin(hero, heroBox) : null;
  flyer?.el.classList.add('motion-hero');
  // 替身里的那张海报先藏起来，免得看到两张
  if (hero)
    for (const o of out) {
      if (!o.el.contains(hero)) continue;
      const i = [...o.el.querySelectorAll('.poster')].indexOf(hero);
      const twin = o.ghost.querySelectorAll<HTMLElement>('.poster')[i];
      if (twin) twin.style.visibility = 'hidden';
    }
  return {
    stage,
    out,
    flyer,
    heroBox,
    hero: !!hero,
    opening,
    closing,
    subject: opening ? to : from,
    dir: direction(from, to),
  };
}

function run(main: HTMLElement, s: NonNullable<ReturnType<typeof capture>>): Trip {
  const root = document.documentElement;
  const t0 = performance.now();
  let over = false;
  const touched = new Set<Element>();
  const timers: ReturnType<typeof setTimeout>[] = [];
  const src = s.flyer && s.heroBox ? { ...s.flyer, box: s.heroBox as Box } : null;
  const leave = src ? 170 : 140;
  const a = src ? mid(src.box) : null;
  // 旧页面离场：有主角时，离它越近越先散开；没有主角就顺着导航方向退
  for (const o of s.out) {
    if (a) {
      const c = mid(o.box),
        dx = c.x - a.x,
        dy = c.y - a.y,
        d = Math.hypot(dx, dy) || 1;
      void play(
        o.ghost,
        o.card
          ? [{ opacity: 1 }, { opacity: 0 }]
          : [
              { transform: 'none', opacity: 1 },
              {
                transform: `translate(${(dx / d) * 18}px,${(dy / d) * 18}px) rotate(${dx > 0 ? 1.4 : -1.4}deg)`,
                opacity: 0,
              },
            ],
        o.card ? 100 : leave - 40,
        { delay: o.card ? 0 : Math.min(d * 0.06, 40), easing: 'ease-in', fill: 'both' },
      );
    } else
      void play(
        o.ghost,
        [
          { transform: 'none', opacity: 1 },
          { transform: `translateX(${-s.dir * 26}px)`, opacity: 0 },
        ],
        leave,
        { easing: 'ease-in', fill: 'both' },
      );
  }
  timers.push(setTimeout(() => s.stage.remove(), leave + 60));

  // 主角飞到新页面上的位置
  let target: Box | null = null;
  const landed = () => {
    root.classList.remove('hero-flying', 'hero-home');
    src?.remove();
  };
  if (src && s.opening) {
    const dst = main.querySelector<HTMLElement>('.detail-poster .poster');
    if (dst) {
      root.classList.add('hero-flying');
      const w = dst.offsetWidth,
        h = dst.offsetHeight,
        // 去掉海报自身的轻微旋转，只取中心
        c = mid(dst);
      target = { left: c.x - w / 2, top: c.y - h / 2, width: w, height: h };
      fly(src, target, true).then(() => {
        landed();
        if (over) return;
        const tape = main.querySelector('.detail-poster .tape');
        void play(
          tape,
          [
            { transform: 'translateY(-14px) rotate(8deg) scale(1.3)', opacity: 0 },
            { transform: 'rotate(-4deg)', opacity: 1 },
          ],
          120,
        );
      });
    } else landed();
  }
  if (src && s.closing) {
    // 有可见原卡时才展示飞行副本，避免慢请求或卡片消失时悬停。
    const link = `a[href="${CSS.escape('#' + s.subject)}"]`;
    src.el.style.visibility = 'hidden';
    // 先摆出的上次海报已经看得见，就留在原位，不再藏起来重飞一遍。
    let held = false;
    const settled = (home: HTMLElement) => {
      const card = home.closest('.catalog-card,.airing-card,.shelf-card') ?? home;
      return Number(getComputedStyle(card).opacity) > 0;
    };
    // 第一次找时入场动画还没开始，那时的透明度不算数。
    const seek = (again = true) => {
      if (over) return;
      const home = [...main.querySelectorAll(link)]
        .map((l) => posterIn(l) ?? posterIn(l.closest('.airing-card,.shelf-card,.catalog-card')))
        .find((p) => p && inView(p.getBoundingClientRect()));
      const loading = !!main.querySelector('[aria-busy=true]');
      if (home && loading) held = true;
      if (home && held && again && settled(home)) landed();
      else if (home && !loading) {
        const own = home;
        src.el.style.visibility = '';
        own.classList.add('hero-home');
        stop(own.closest('.catalog-card,.airing-card,.shelf-card'));
        fly(src, own.getBoundingClientRect(), false).then(() => {
          own.classList.remove('hero-home');
          landed();
        });
      } else if (loading && performance.now() - t0 < HOLD)
        timers.push(setTimeout(() => seek(), 30));
      else landed();
    };
    seek(false);
  }

  // 新页面逐件贴上
  const first = src ? (s.opening ? 170 : 130) : 100,
    spread = src ? 150 : 90;
  const enter = (list: HTMLElement[], late: boolean) => {
    const from = target ? mid(target) : null;
    const order = list
      .filter((el) => !touched.has(el))
      .map((el) => ({ el, c: mid(el) }))
      .sort((p, q) =>
        from
          ? Math.hypot(p.c.x - from.x, p.c.y - from.y) - Math.hypot(q.c.x - from.x, q.c.y - from.y)
          : s.dir * (p.c.x - q.c.x) || p.c.y - q.c.y,
      );
    const passed = performance.now() - t0;
    order.forEach(({ el }, i) => {
      touched.add(el);
      const poster = el.matches('.detail-poster') || posterIn(el);
      // 占位换成真内容时，带海报的卡片不能再空一下，直接就位
      if ((late && poster) || (el.matches('.detail-poster') && src)) return;
      const x = src ? 0 : s.dir * 34;
      const at = first + (i / Math.max(1, order.length - 1)) * spread;
      void play(
        el,
        [
          {
            transform: `translate(${x}px,${src ? 14 : 0}px) scale(1.03) rotate(${i % 2 ? 0.6 : -0.6}deg)`,
            opacity: 0,
          },
          { transform: 'scale(.99)', opacity: 1, offset: 0.7 },
          { transform: 'none', opacity: 1 },
        ],
        s.closing && src ? 200 : 220,
        { delay: Math.max(0, late ? Math.min(at, at - passed + 40) : at) },
      );
    });
  };
  // 数据常常晚一点才到：占位换成内容的那一刻，把新来的几件也贴上
  const busy = () => !!main.querySelector('[aria-busy=true]');
  enter(pieces(main), false);
  let waiting = busy();
  const watch = new MutationObserver(() => {
    if (over) return;
    const now = busy();
    if (waiting && !now) {
      waiting = false;
      enter(pieces(main), true);
      timers.push(setTimeout(() => watch.disconnect(), 60));
    } else if (!waiting && now) waiting = true;
  });
  watch.observe(main, { childList: true, subtree: true });
  timers.push(setTimeout(() => watch.disconnect(), 4000));
  const settle = () => watch.disconnect();
  addEventListener('pointerdown', settle, { once: true, capture: true });

  return {
    finish() {
      over = true;
      trip = null;
      timers.forEach(clearTimeout);
      watch.disconnect();
      removeEventListener('pointerdown', settle, true);
      s.stage.remove();
      touched.forEach(stop);
      main.querySelectorAll('.hero-home').forEach((el) => el.classList.remove('hero-home'));
      landed();
    },
  };
}

function fly(src: { el: HTMLElement; box: Box }, to: Box, opening: boolean) {
  const from = mid(src.box),
    c = mid(to);
  const w = src.el.offsetWidth || src.box.width;
  const k = to.width / w;
  const now = getComputedStyle(src.el).transform;
  stop(src.el);
  const dx = c.x - from.x,
    dy = c.y - from.y;
  return play(
    src.el,
    opening
      ? [
          { transform: 'none' },
          {
            transform: `translate(${dx}px,${dy - 10}px) scale(${k * 1.05}) rotate(-4deg)`,
            offset: 0.7,
            easing: 'ease-in',
          },
          { transform: `translate(${dx}px,${dy}px) scale(${k}) rotate(-2deg)` },
        ]
      : [{ transform: now }, { transform: `translate(${dx}px,${dy}px) scale(${k})` }],
    opening ? 340 : 320,
    { easing: INOUT, fill: 'both' },
  );
}
