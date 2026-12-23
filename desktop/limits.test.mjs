import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { LARGE_BODY_TIMEOUT } from '../server/app.mjs';
import { companionBatchBytes } from '../server/companion.mjs';

const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
for (const file of ['./app.js', '../companion/popup.js']) {
  test('CAP-02 ' + file + ' 时间输入必须在上传前拦截非法值', () => {
    const code = source(file).match(
      /function clock\(sec\)[\s\S]*?function parseClock\(text\)[\s\S]*?\n}/,
    )[0];
    const { clock, parseClock } = vm.runInNewContext(code + ';({clock,parseClock})');
    for (const n of [0, 59, 60, 3599, 3600, 359998, 359999]) {
      assert.equal(parseClock(clock(n)), n);
      assert.equal(parseClock(String(n)), n);
    }
    assert.equal(parseClock('01：02：03'), 3723);
    assert.equal(parseClock('90:00'), 5400);
    for (const invalid of ['-1', '360000', '999999', '1:60:00', '99:999:59', '10:60', ''])
      assert.equal(parseClock(invalid), null, invalid);
  });
}
test('CAP-02 大包上传预算与网页一致，插件与桌面保留相同分批边界', () => {
  const web = source('../src/lib/api.ts').match(/export const UPLOAD_TIMEOUT_MS = ([\d_ *]+);/);
  assert.equal(vm.runInNewContext(web[1]), LARGE_BODY_TIMEOUT);
  assert.equal(companionBatchBytes, 13 * 1024 * 1024);
  assert.match(source('./desktop.js'), /current.rows.length < 25/);
  assert.match(source('../companion/worker.js'), /batch\?\.rows.length >= 25/);
  assert.match(source('./app.js'), /最多 25 个/);
});

test('EXT-01 换包时使用新版本后台入口，避免新面板连到上版服务进程', () => {
  const { version, background } = JSON.parse(source('../companion/manifest.json'));
  assert.equal(background.service_worker, 'worker-' + version + '.js');
  const entry = source('../companion/' + background.service_worker);
  assert.ok(entry.includes("importScripts('worker.js');"));
  assert.ok(entry.includes('self.skipWaiting()'));
});
