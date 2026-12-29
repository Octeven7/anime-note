import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';

export const scripts = {
  'scripts/check-contrast.mjs': [':root', '[data-theme=dark]'].flatMap((theme) =>
    [
      'ink/canvas',
      'muted/canvas',
      'muted/surface',
      'brand/surface',
      'brand-on/brand',
      'control/surface',
      ...['awful', 'weak', 'fair', 'good', 'master'].map((k) => k + '/' + k + '-bg'),
    ].map((pair) => theme + ' ' + pair),
  ),
  'scripts/companion-packages.mjs': ['manifest-version', 'source-bytes'],
  'tests/installed-companion.mjs': ['chrome', 'msedge'].flatMap((name) =>
    ['legacy-capture', 'upgrade-repair', 'restart-capture'].map((step) => name + ' ' + step),
  ),
  'tests/installed-rollback.mjs': ['chrome', 'msedge'].flatMap((name) =>
    ['capture', 'upgrade', 'restart', 'rollback', 'again'].map((step) => name + ' release-' + step),
  ),
  'tests/installed-panel.mjs': ['chrome', 'msedge'].flatMap((name) =>
    ['fullscreen', 'cancel-close', 'sealed-deleted', 'replaced'].map((step) => name + ' ' + step),
  ),
  'tests/installed-resize.mjs': ['chrome', 'msedge'].flatMap((name) =>
    ['zoom-positions', 'capture-edit-save'].map((step) => name + ' ' + step),
  ),
  'tests/installed-dual.mjs': [
    'chrome-limit',
    'msedge-limit',
    'expired-wrong-account',
    'concurrent-retry',
    'save-cleanup',
    'private-images',
  ],
};
export function reportCheck(name, ok = true) {
  const path = process.env.REGRESSION_SCRIPT_OUTPUT;
  if (path) appendFileSync(path, JSON.stringify({ name, status: ok ? 'pass' : 'fail' }) + '\n');
}
export function validateScript(file, checks) {
  assert.ok(scripts[file]?.length, '未知脚本 ' + file);
  assert.deepEqual(
    checks.map((c) => c.name).sort(),
    [...scripts[file]].sort(),
    '脚本漏项、重复或发生变化 ' + file,
  );
  assert.ok(
    checks.every((c) => c.file === file && c.status === 'pass'),
    '脚本检查失败 ' + file,
  );
}
