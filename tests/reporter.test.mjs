import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempDisposableSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test('回归报告 · 真实失败要有断言位置，不收录截图或私密值', () => {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'dango-report-'));
  try {
    const path = join(dir.path, 'fixture.test.mjs');
    writeFileSync(
      path,
      [
        "import test from 'node:test';",
        "import assert from 'node:assert/strict';",
        "test('mock failure', () => {",
        "  assert.equal('private-note', 'data:image/jpeg;base64,abc');",
        '});',
      ].join('\n'),
    );
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const proc = spawnSync(
      process.execPath,
      ['--test', '--test-reporter=./scripts/node-results.mjs', path],
      { encoding: 'utf8', windowsHide: true, env },
    );
    assert.equal(proc.status, 1, proc.stderr);
    const [report] = proc.stdout
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.equal(report.status, 'fail');
    assert.equal(report.failure?.code, 'ERR_ASSERTION');
    assert.match(report.failure.frames[0], /fixture\.test\.mjs:4:\d+$/);
    assert.doesNotMatch(proc.stdout, /private-note|base64,abc/);
  } finally {
    dir.remove();
  }
});
