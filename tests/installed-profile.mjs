// Offline installation exercise, using only disposable browser profiles and released ZIPs.
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
export async function launchProfile(channel, profile, unpacked, { scrollbars = false } = {}) {
  const browser = await chromium.launchPersistentContext(profile, {
    channel,
    headless: true,
    ignoreDefaultArgs: ['--disable-extensions', ...(scrollbars ? ['--hide-scrollbars'] : [])],
    args: [
      '--enable-extensions',
      '--host-resolver-rules=MAP * ~NOTFOUND',
      '--no-proxy-server',
      ...(channel === 'chrome'
        ? []
        : ['--disable-extensions-except=' + unpacked, '--load-extension=' + unpacked]),
      '--enable-unsafe-extension-debugging',
      '--disable-background-networking',
      '--no-first-run',
    ],
  });
  return browser;
}
export async function openPopup(browser, channel, unpacked, version) {
  const page = await browser.newPage();
  let id;
  if (channel === 'chrome') {
    const cdp = await browser.browser().newBrowserCDPSession();
    ({ id } = await cdp.send('Extensions.loadUnpacked', { path: unpacked }));
  } else {
    const isWorker = (w) => w.url().startsWith('chrome-extension://') && w.url().includes('worker');
    const w =
      browser.serviceWorkers().find(isWorker) ||
      (await browser.waitForEvent('serviceworker', { predicate: isWorker, timeout: 8000 }));
    id = new URL(w.url()).hostname;
  }
  await page.goto('chrome-extension://' + id + '/popup.html', { timeout: 6000 });
  assert.equal(await page.evaluate(() => chrome.runtime.getManifest().version), version);
  const deadline = Date.now() + 8000;
  while (
    !(await page.evaluate(async () => {
      const r = await navigator.serviceWorker.getRegistration();
      return (
        r?.active?.state === 'activated' &&
        new URL(r.active.scriptURL).pathname ===
          '/' + chrome.runtime.getManifest().background.service_worker
      );
    }))
  ) {
    if (Date.now() > deadline) throw Error('未激活目标版本 worker ' + version);
    await page.waitForTimeout(60);
  }
  return { page, id };
}
