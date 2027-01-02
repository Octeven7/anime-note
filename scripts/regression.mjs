// One command for local runs and CI. No AI, external accounts or live services required.
import { spawnSync, execFileSync } from 'node:child_process';
import { validateScript } from './script-results.mjs';
import { mkdirSync, readFileSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const dir = 'artifacts/regression';
mkdirSync(dir, { recursive: true });
const file = dir + '/latest.json';
const root = process.cwd();
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const head = git('rev-parse', 'HEAD');
const dirty = !!git('status', '--porcelain');
const report = {
  head,
  dirty,
  runId: process.env.REGRESSION_RUN_ID || null,
  started: new Date().toISOString(),
  node: process.version,
  status: 'running',
  suites: [],
  problems: [],
  excluded: [
    'Windows 原生播放器、安装升级',
    '真实外站播放、扩展权限授予与系统输入法',
    '真实账号、外部服务、生产环境与长时观察',
  ],
};
const save = () => writeFileSync(file, JSON.stringify(report, null, 2) + '\n');
save();
const snapshot = 'tests/inventory.json';
const baseline = existsSync(snapshot) ? JSON.parse(readFileSync(snapshot, 'utf8')) : {};
const tracked = git('ls-files', '-co', '-z', '--exclude-standard').split('\0');
const candidate = (p) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(p);
const files = tracked.filter(candidate);
const inventory = {};
const relativeFile = (p) => relative(root, p).replaceAll('\\', '/');
const problem = (msg) => {
  report.problems.push(msg);
  console.error('FAIL', msg);
};
// Node's runner warns about an accidental .only but can otherwise return success.
for (const path of files) {
  if (!existsSync(path)) {
    problem('缺少测试文件 ' + path);
    continue;
  }
  if (
    /\b(?:test|it|describe|suite)\s*\.\s*only\b|\bonly\s*:\s*true\b/.test(
      readFileSync(path, 'utf8'),
    )
  )
    problem('不允许只运行选中的测试 ' + path);
}
const suites = [
  ['网页', 'src'],
  ['服务端', 'server'],
  ['桌面', 'desktop'],
  // Two groups run one after the other. Each keeps the same time limit and file checks.
  ['跨端浏览器 1', 'tests', 0],
  ['跨端浏览器 2', 'tests', 1],
  ['主题对比度', null, 'scripts/check-contrast.mjs'],
  ['插件实包', null, 'scripts/companion-packages.mjs', '--check'],
];
if (
  process.platform === 'win32' &&
  existsSync('C:/Program Files/Google/Chrome/Application/chrome.exe') &&
  existsSync('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
) {
  suites.push(['Chrome 和 Edge 插件升级', null, 'tests/installed-companion.mjs']);
  suites.push(['Chrome 和 Edge 正式版升级与回退', null, 'tests/installed-rollback.mjs']);
  suites.push(['Chrome 和 Edge 双端陪看', null, 'tests/installed-dual.mjs']);
  suites.push(['Chrome 和 Edge 浮窗尺寸', null, 'tests/installed-resize.mjs']);
  suites.push(['Chrome 和 Edge 全屏与恢复', null, 'tests/installed-panel.mjs']);
} else report.excluded.push('Windows Chrome 和 Edge 插件原位升级与回退、双端陪看、浮窗尺寸、全屏与恢复');
for (const [title, folder, ...command] of suites) {
  const start = Date.now();
  const suite = { title, status: 'running', checks: [] };
  report.suites.push(suite);
  const found = folder ? files.filter((p) => p.startsWith(folder + '/')).sort() : [];
  const planned = folder === 'tests' ? found.filter((_, i) => i % 2 === command[0]) : found;
  const results = resolve(dir, report.suites.length + '-' + process.pid + '.json');
  if (existsSync(results)) unlinkSync(results);
  const before = report.problems.length;
  console.log('\n=== ' + title + ' ===');
  try {
    if (folder && !planned.length) throw Error('没有发现测试文件');
    const args = !folder
      ? command
      : folder === 'src'
        ? [
            'node_modules/vitest/vitest.mjs',
            'run',
            '--allowOnly=false',
            '--reporter=default',
            '--reporter=json',
            '--outputFile.json=' + results,
          ]
        : [
            '--test',
            '--test-timeout=120000',
            '--test-reporter=spec',
            '--test-reporter-destination=stdout',
            '--test-reporter=./scripts/node-results.mjs',
            '--test-reporter-destination=' + results,
            ...planned,
          ];
    const proc = spawnSync(process.execPath, args, {
      stdio: 'inherit',
      timeout: 300000,
      env: {
        ...process.env,
        CI: 'true',
        VITE_SHARE_CARDS_ENABLED: 'false',
        REGRESSION_SCRIPT_OUTPUT: folder ? '' : results,
      },
    });
    if (proc.error) throw proc.error;
    if (proc.status !== 0) problem(title + ' 进程未通过 ' + (proc.signal || proc.status));
    if (!folder) {
      const file = command[0];
      for (const line of readFileSync(results, 'utf8').trim().split('\n')) {
        const { name, status } = JSON.parse(line);
        suite.checks.push({ file, name, status });
      }
      validateScript(file, suite.checks);
    } else {
      const raw = readFileSync(results, 'utf8');
      const checks =
        folder === 'src'
          ? JSON.parse(raw).testResults.flatMap((f) =>
              f.assertionResults.map((a) => ({
                file: f.name,
                name: a.fullName,
                status: a.status === 'passed' ? 'pass' : a.status,
              })),
            )
          : raw
              .trim()
              .split('\n')
              .map((line) => JSON.parse(line));
      for (const c of checks) {
        const path = relativeFile(c.file);
        if (!planned.includes(path)) throw Error('未登记测试文件 ' + path);
        suite.checks.push({ ...c, file: path });
        if (c.status !== 'pass') problem(path + ' ' + c.status + ' ' + c.name);
        inventory[path] = (inventory[path] || 0) + 1;
      }
      for (const p of planned) if (!inventory[p]) problem(p + ' 未执行');
    }
  } catch (err) {
    problem(title + ' ' + err.message);
  } finally {
    if (existsSync(results)) unlinkSync(results);
  }
  suite.status = report.problems.length === before ? 'pass' : 'fail';
  suite.ms = Date.now() - start;
  console.log(title, suite.status, suite.checks.length || '', suite.ms + ' ms');
  save();
}
for (const p of files) if (!inventory[p]) problem('未覆盖 ' + p);
const record = process.argv.includes('--record-inventory');
if (!record) {
  if (!Object.keys(baseline).length) problem('缺少测试基线');
  for (const [p, min] of Object.entries(baseline)) {
    if (!(inventory[p] >= min)) problem(p + ' 消失或测试减少，原有 ' + min);
  }
}
if (head !== git('rev-parse', 'HEAD') || (!dirty && git('status', '--porcelain')))
  problem('测试期间目标发生变化');
report.finished = new Date().toISOString();
report.status = report.problems.length ? 'fail' : 'pass';
if (report.status === 'fail') {
  const path = dir + '/failed-' + head.slice(0, 12) + '-' + Date.now() + '.json';
  writeFileSync(path, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.error('已单独保留失败报告', path);
}
if (record && !report.problems.length)
  writeFileSync(
    snapshot,
    JSON.stringify(Object.fromEntries(Object.entries(inventory).sort()), null, 2) + '\n',
  );
save();
console.log('回归结果', report.status, file, '本轮未覆盖', report.excluded.join('、'));
if (report.problems.length) process.exitCode = 1;
