// A synthetic player on the site the extension supports. Nothing leaves the machine.
import { delaySizes } from './panel-frames.mjs';
import assert from 'node:assert/strict';

const url = 'https://www.bilibili.com/video/BV1TEST00003/';

/** Open the player, take the first capture and return its panel. */
export async function openPlayer(browser, page, id) {
  await browser.route(url, (r) =>
    r.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><title>${'很长的番名'.repeat(12)} 第1集</title>
<body style="margin:8px;height:2400px"><div data-dango-player style="width:800px;height:450px;background:#000">
<video width="800" height="450" muted></video></div>`,
    }),
  );
  const player = await browser.newPage();
  player.setDefaultTimeout(8000);
  await player.setViewportSize({ width: 1440, height: 900 });
  await player.goto(url);
  await player.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 1920;
    canvas.height = 1080;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#37a';
    ctx.fillRect(0, 0, 1920, 1080);
    const video = document.querySelector('video');
    video.srcObject = canvas.captureStream(2);
    await video.play();
  });
  await player.bringToFront();
  const tab = (action, value) =>
    page.evaluate(
      async ({ url, action, value }) => {
        const [tab] = await chrome.tabs.query({ url });
        if (action === 'zoom') return chrome.tabs.setZoom(tab.id, value);
        return chrome.tabs.sendMessage(tab.id, { type: 'mark', quality: value });
      },
      { url, action, value },
    );
  const mark = async (quality) => {
    const reply = await tab('mark', quality);
    assert.ok(reply.ok, reply.error);
  };
  const opened = player.waitForEvent('framenavigated', {
    predicate: (f) => f.url().startsWith('chrome-extension://' + id + '/panel.html'),
  });
  await mark(720);
  const panel = await opened;
  await panel.locator('.record-shot').waitFor();
  await delaySizes(panel);
  return { player, panel, mark, zoom: (value) => tab('zoom', value) };
}
