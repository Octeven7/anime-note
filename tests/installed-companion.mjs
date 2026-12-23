// Offline installation exercise, using only disposable browser profiles and released ZIPs.
import { chromium } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import { mkdtempDisposableSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
const current = JSON.parse(readFileSync('companion/manifest.json')).version;
mkdirSync('artifacts/regression', { recursive: true });
for (const channel of ['chrome', 'msedge']) {
  const scratch = mkdtempDisposableSync(resolve('artifacts/regression/' + channel + '-'));
  const base = scratch.path;
  const profile = join(base, 'profile'),
    unpacked = join(base, 'plugin');
  mkdirSync(unpacked);
  let previous;
  try {
    for (const version of ['0.3.9', current, current]) {
      execFileSync('tar.exe', [
        '-xf',
        resolve('public/dango-companion-' + version + '.zip'),
        '-C',
        unpacked,
      ]);
      assert.equal(JSON.parse(readFileSync(join(unpacked, 'manifest.json'))).version, version);
      const browser = await chromium.launchPersistentContext(profile, {
        channel,
        headless: true,
        ignoreDefaultArgs: ['--disable-extensions'],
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
      try {
        await browser.route(/^https?:/, (route) => route.abort());
        const page = await browser.newPage();
        let id;
        if (channel === 'chrome') {
          const cdp = await browser.browser().newBrowserCDPSession();
          ({ id } = await cdp.send('Extensions.loadUnpacked', { path: unpacked }));
        } else {
          const isWorker = (w) =>
            w.url().startsWith('chrome-extension://') && w.url().includes('worker');
          const w =
            browser.serviceWorkers().find(isWorker) ||
            (await browser.waitForEvent('serviceworker', { predicate: isWorker, timeout: 8000 }));
          id = new URL(w.url()).hostname;
        }
        await page.goto('chrome-extension://' + id + '/popup.html', { timeout: 6000 });
        assert.equal(await page.evaluate(() => chrome.runtime.getManifest().version), version);
        await page.waitForFunction(
          async () => {
            const r = await navigator.serviceWorker.getRegistration();
            return (
              r?.active?.state === 'activated' &&
              new URL(r.active.scriptURL).pathname ===
                '/' + chrome.runtime.getManifest().background.service_worker
            );
          },
          null,
          { timeout: 8000 },
        );
        const read = () =>
          page.evaluate(async () =>
            Object.values(await chrome.storage.local.get(null)).find((b) => b?.rows),
          );
        if (!previous) {
          const batch = await page.evaluate(async () => {
            const id = crypto.randomUUID(),
              batch = {
                id,
                tab: 1,
                site: 'https://dangonote.com',
                sealed: true,
                rows: [
                  {
                    id: crypto.randomUUID(),
                    seconds: 360000,
                    text: '旧包未同步描述',
                    image: document.createElement('canvas').toDataURL('image/jpeg'),
                  },
                ],
              };
            await chrome.storage.local.set({ ['batch:' + id]: batch });
            return batch;
          });
          previous = { id, batch };
        } else {
          assert.equal(id, previous.id);
          assert.deepEqual(await read(), previous.batch);
          if (previous.batch.rows[0].seconds === 360000) {
            const reply = await page.evaluate(
              (b) =>
                Promise.race([
                  new Promise((_, reject) =>
                    setTimeout(() => reject(Error('worker reply timeout')), 8000),
                  ),
                  chrome.runtime.sendMessage({
                    type: 'repairTimes',
                    id: b.id,
                    changes: [{ mark: b.rows[0].id, previous: 360000, seconds: 42 }],
                  }),
                ]),
              previous.batch,
            );
            assert.ok(reply.ok, reply.error);
            previous.batch.rows[0].seconds = 42;
            assert.deepEqual(await read(), previous.batch);
          }
        }
        console.log('PASS', channel, version, 'seconds', previous.batch.rows[0].seconds);
      } finally {
        await browser.close();
      }
    }
  } catch (e) {
    console.error('FAIL', channel, e.message.slice(0, 220));
    process.exitCode = 1;
  } finally {
    scratch.remove();
  }
}
