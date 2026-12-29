// Frame-by-frame checks for the playback panel, shared by the lab and the installed extension.
// Browsers started by Playwright hide scrollbars unless asked not to. Without a real scrollbar
// width the resize loop in BUG-23 cannot appear, so callers must drop --hide-scrollbars.
import assert from 'node:assert/strict';

/** Deliver size reports a few frames late, as a busy playback page does. */
export const delaySizes = (panel) =>
  panel.evaluate(() => {
    const source = window.DangoSource;
    const send = source.toDock.bind(source);
    window.sizeLag = 0;
    source.toDock = (type, extra) => {
      if (type !== 'size' || !window.sizeLag) return send(type, extra);
      let left = window.sizeLag;
      const next = () => (left-- ? requestAnimationFrame(next) : send(type, extra));
      next();
    };
  });

/** Type several lines and clear them again before the first size report arrives. */
export const burst = (panel, wait, lag = 2) =>
  panel.evaluate(
    async ({ wait, lag }) => {
      const frames = async (n) => {
        for (let i = 0; i < n; i++) await new Promise(requestAnimationFrame);
      };
      const field = document.querySelector('[data-key="rec-text"]');
      const before = field.value;
      const put = (text) => {
        field.value = text;
        field.dispatchEvent(new Event('input', { bubbles: true }));
      };
      window.sizeLag = lag;
      put('一\n二\n三\n四\n五\n六\n七\n八');
      await frames(wait);
      put(before);
      await frames(12);
    },
    { wait, lag },
  );

/** Put a shorter and a full-height report in flight together, the state the loop feeds on. */
export const cross = (panel, lag) =>
  panel.evaluate(async (lag) => {
    const { height } = document.getElementById('app').getBoundingClientRect();
    window.sizeLag = lag;
    window.DangoSource.toDock('size', { height: height - 8 });
    await new Promise(requestAnimationFrame);
    window.DangoSource.toDock('size', { height: height + 1 / devicePixelRatio });
  }, lag);

/** Record the layout on every frame. `changes` counts frames that differ from the one before. */
export const watch = (panel, frames = 60) =>
  panel.evaluate(async (frames) => {
    const box = (el) => {
      const r = el?.getBoundingClientRect();
      return r ? [r.x, r.y, r.width, r.height].map((n) => +n.toFixed(2)) : null;
    };
    let last;
    let changes = 0;
    const layouts = {};
    const widths = new Set();
    for (let i = 0; i < frames; i++) {
      await new Promise(requestAnimationFrame);
      const shot = box(document.querySelector('.record-shot'));
      if (shot) widths.add(shot[2]);
      const now = JSON.stringify({
        height: innerHeight,
        shot,
        text: box(document.querySelector('[data-key="rec-text"]')),
        buttons: [...document.querySelectorAll('#app button')].map(box),
      });
      if (last && now !== last) changes++;
      last = now;
      layouts[now] = (layouts[now] || 0) + 1;
    }
    return { changes, widths: [...widths], layouts };
  }, frames);

/** How much the panel scrolls, and whether anything sticks out sideways. */
export const overflow = (panel) =>
  panel.evaluate(() => {
    const { body, documentElement: root } = document;
    return {
      down: Math.max(body.scrollHeight - body.clientHeight, root.scrollHeight - root.clientHeight),
      across: Math.max(body.scrollWidth - body.clientWidth, root.scrollWidth - root.clientWidth),
      room: innerHeight - document.getElementById('app').getBoundingClientRect().height,
    };
  });

/** Leave time for the last change to land, then require 60 identical frames. */
export async function assertStill(panel, label) {
  await panel.evaluate(() => new Promise((done) => setTimeout(done, 250)));
  const seen = await watch(panel);
  assert.equal(
    seen.changes,
    0,
    label + ' 停止操作后仍在变化 ' + Object.keys(seen.layouts).slice(0, 2).join(' | '),
  );
  assert.equal(seen.widths.length, 1, label + ' 没有截图预览');
  return seen.widths[0];
}
