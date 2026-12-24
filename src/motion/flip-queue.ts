/**
 * 海报翻面的先后。海报到达就进队列，由它决定什么时候翻哪一张：
 *  - 先后：随机抽几张候选，选离最近翻过的三张最远的，避免一排排或一片片地翻。
 *  - 间隔：最多 45 ms；最早到的那张不能等过 320 ms，张数多就自动缩短，整页约半秒。
 */
const WAIT = 320,
  GAP = 45;
export interface FlipItem {
  /** 屏幕上的中心，排先后用 */
  at: () => { x: number; y: number };
  run: () => void;
}
export function flipQueue(now = () => performance.now(), random = Math.random) {
  const waiting: { item: FlipItem; since: number }[] = [];
  const last: { x: number; y: number }[] = [];
  let timer: ReturnType<typeof setTimeout> | 0 = 0;
  const apart = (p: { x: number; y: number }) =>
    Math.min(1e6, ...last.map((b) => Math.hypot(p.x - b.x, p.y - b.y)));
  const tick = () => {
    timer = 0;
    while (waiting.length) {
      const late = waiting[0].since + WAIT - now();
      const pool =
        late <= GAP ? [0] : Array.from({ length: 5 }, () => Math.floor(random() * waiting.length));
      let best = pool[0],
        far = -1;
      for (const k of pool) {
        const d = apart(waiting[k].item.at());
        if (d > far) [best, far] = [k, d];
      }
      const [{ item }] = waiting.splice(best, 1);
      last.push(item.at());
      if (last.length > 3) last.shift();
      item.run();
      if (!waiting.length) return;
      const gap = Math.max(0, Math.min(GAP, (waiting[0].since + WAIT - now()) / waiting.length));
      // 浏览器定时器最短约 4 ms，再密就同一拍翻
      if (gap >= 4) {
        timer = setTimeout(tick, gap);
        return;
      }
    }
  };
  return {
    add(item: FlipItem) {
      waiting.push({ item, since: now() });
      if (!timer) timer = setTimeout(tick, 0);
      return () => {
        const i = waiting.findIndex((w) => w.item === item);
        if (i >= 0) waiting.splice(i, 1);
      };
    },
  };
}
export const posterFlips = flipQueue();
