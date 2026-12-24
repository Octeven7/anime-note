import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, writeFile, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes, createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
async function fixture(t) {
  const { collect } = await import('../scripts/offsite.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'offsite-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const key = randomBytes(32),
    data = Buffer.concat([Buffer.from('SQLite format 3\0'), randomBytes(4096)]);
  const run = (day, opts = {}) =>
    collect({
      dir,
      key,
      open: () => Readable.from([data]),
      meta: {
        name: 'daily-2026122' + day + '-040000.sqlite',
        size: data.length,
        mtime: Date.now(),
        sha: createHash('sha256').update(data).digest('hex'),
        ...opts.meta,
      },
      ...Object.fromEntries(Object.entries(opts).filter(([k]) => k !== 'meta')),
    });
  return {
    dir,
    key,
    data,
    run,
    files: async () => (await readdir(dir)).filter((x) => x.endsWith('.dnb')).sort(),
  };
}
test('DATA-03 加密轮换只动托管副本，防重复、倒退和误删，最多 3 份', async (t) => {
  const { dir, run, files } = await fixture(t);
  await writeFile(join(dir, '私人.sqlite'), 'unchanged');
  const a = await run(1);
  const b = await run(2);
  await run(2, { open: () => assert.fail('不重复下载') });
  await assert.rejects(run(1));
  await assert.rejects(run(3, { keep: 4 }));
  await run(3, { keep: 3 });
  assert.equal((await files()).length, 3);
  await run(4);
  assert.equal((await files()).length, 2);
  await assert.rejects(stat(a.file));
  await assert.rejects(stat(b.file));
  await run(5, { keep: 1 });
  assert.equal((await files()).length, 1);
  assert.equal(await readFile(join(dir, '私人.sqlite'), 'utf8'), 'unchanged');
});
test('DATA-03 断流、错误摘要、错误密钥、磁盘损坏、过期或异常文件均拒绝，保留可恢复副本', async (t) => {
  const { dir, run, files, data } = await fixture(t);
  const a = await run(1),
    b = await run(2);
  const initial = await files();
  for (const opts of [
    { open: () => Readable.from([data.subarray(0, 50)]) },
    { open: () => Readable.from([data, data]) },
    { meta: { sha: 'f'.repeat(64) } },
    { meta: { mtime: Date.now() - 27 * 3600000 } },
    { meta: { name: '../daily-20261224-040000.sqlite' } },
    { key: randomBytes(32) },
    {
      open: () =>
        Readable.from(
          (async function* () {
            yield data;
            throw Error('ssh failed');
          })(),
        ),
    },
  ]) {
    await assert.rejects(run(3, opts));
    assert.deepEqual(await files(), initial);
  }
  const bytes = await readFile(b.file);
  bytes[bytes.length - 2] ^= 1;
  await writeFile(b.file, bytes);
  await assert.rejects(run(2));
  await assert.rejects(run(3));
  assert.deepEqual(await files(), initial);
  assert.ok((await stat(a.file)).size > 0);
  assert.deepEqual((await readdir(dir)).filter((x) => x !== '.collect.guard').sort(), initial);
});

test('DATA-03 突然关机后回收超时的下载临时文件，活跃任务和其他文件不能动', async (t) => {
  const { dir, run } = await fixture(t);
  const { utimes } = await import('node:fs/promises');
  const lock = join(dir, '.collect.lock'),
    temp = join(dir, '.incoming-' + crypto.randomUUID());
  const other = join(dir, '.incoming-personal');
  await writeFile(temp, 'incomplete');
  await writeFile(other, 'keep');
  await writeFile(lock, '');
  await assert.rejects(run(1));
  assert.equal(await readFile(temp, 'utf8'), 'incomplete');
  const old = new Date(Date.now() - 4 * 3600000);
  // A legacy writer may still own its marker, even if its clock is wrong.
  await utimes(lock, old, old);
  await assert.rejects(run(1));
  await rm(lock);
  await utimes(temp, old, old);
  await utimes(other, old, old);
  await run(1);
  await assert.rejects(stat(temp));
  await assert.rejects(stat(lock));
  assert.equal(await readFile(other, 'utf8'), 'keep');
});

test(
  'DATA-03 活跃下载互斥，进程异常退出后当即重试并轮换，不必等三小时',
  { timeout: 20000 },
  async (t) => {
    const { dir, run, files, key } = await fixture(t);
    await run(1);
    await run(2);
    const before = await files();
    const script = `
    import {collect} from './scripts/offsite.mjs';
    import {once} from 'node:events';
    const [opts]=await once(process,'message');
    await collect({...opts,key:Buffer.from(opts.key,'hex'),open:async function*(){
      yield Buffer.from('SQLite format 3\\0');
      process.send('owned');
      await new Promise(()=>setInterval(()=>{},1000));
    }});
  `;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });
    const closed = once(child, 'close');
    t.after(() => {
      if (child.exitCode === null && !child.killed) child.kill();
    });
    const ready = once(child, 'message');
    child.send({
      dir,
      key: key.toString('hex'),
      meta: {
        name: 'daily-20261223-040000.sqlite',
        mtime: Date.now(),
        size: 128,
        sha: 'a'.repeat(64),
      },
    });
    assert.equal((await Promise.race([ready, closed]))[0], 'owned');
    const partial = (await readdir(dir)).find((x) => x.startsWith('.incoming-'));
    assert.ok(partial);
    let busy;
    try {
      await run(3).catch((e) => {
        busy = e;
      });
      assert.ok(busy);
      assert.deepEqual(await files(), before);
      await stat(join(dir, partial));
    } finally {
      child.kill('SIGKILL');
      await closed;
    }
    const result = await run(3);
    assert.equal(result.count, 2);
    assert.deepEqual(
      (await files()).map((x) => x.slice(0, 14)),
      ['daily-20261222', 'daily-20261223'],
    );
    await assert.rejects(stat(join(dir, partial)), { code: 'ENOENT' });
    assert.equal(busy.code, 'BACKUP_BUSY');
  },
);

test('DATA-03 备份故障分类区分过期、连接、占用、损坏和磁盘，不暴露错误原文', async (t) => {
  const { failureCode } = await import('../scripts/offsite.mjs');
  const { run, key } = await fixture(t);
  const reason = async (fn) => {
    try {
      await fn();
    } catch (e) {
      return failureCode(e);
    }
    assert.fail('expected error');
  };
  assert.equal(await reason(() => run(1, { meta: { mtime: Date.now() - 27 * 3600000 } })), 'STALE');
  assert.equal(await reason(() => run(1, { meta: { mtime: Date.now() + 3600000 } })), 'CLOCK');
  assert.equal(await reason(() => run(1, { meta: { sha: '0'.repeat(64) } })), 'CHECKSUM');
  assert.equal(
    await reason(() => run(1, { open: () => [Buffer.from('SQLite format 3\0')] })),
    'TRANSFER',
  );
  await run(1);
  assert.equal(await reason(() => run(1, { key: randomBytes(key.length) })), 'ARCHIVE');
  assert.equal(failureCode({ code: 'ENOSPC' }), 'SPACE');
  assert.equal(failureCode({ code: 'BACKUP_BUSY' }), 'BUSY');
  assert.equal(failureCode({ cmd: 'ssh private-target', stderr: 'sensitive' }), 'CONNECTION');
  assert.equal(failureCode(Error('unexpected private data')), 'UNKNOWN');
});

test('DATA-03 计划任务仅记录分类，检查能识别缺失的最新副本和过期', async (t) => {
  const { dir } = await fixture(t);
  const runner = await readFile('scripts/Offsite.ps1', 'utf8');
  for (const name of [
    'BUSY',
    'CONNECTION',
    'TRANSFER',
    'STALE',
    'CLOCK',
    'ARCHIVE',
    'SPACE',
    'CHECKSUM',
    'MISSING',
  ])
    assert.match(runner, new RegExp('^ +' + name + ' *=', 'm'), name);
  if (process.platform !== 'win32') return;
  const { mkdir } = await import('node:fs/promises');
  await mkdir(join(dir, 'scripts'));
  await mkdir(join(dir, 'vault'));
  const path = join(dir, 'scripts', 'Offsite.ps1');
  await writeFile(path, '\uFEFF' + runner.replace('DangoNoteOffsiteV1', crypto.randomUUID()));
  const status = (hours) =>
    writeFile(
      join(dir, 'success.json'),
      JSON.stringify({
        daily: 'daily-20261224-040000.sqlite',
        size: 100,
        count: 1,
        mtime: new Date(Date.now() - hours * 3600000),
      }),
    );
  const check = () =>
    spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-File', path, '-Action', 'check'],
      { encoding: 'utf8', timeout: 12000 },
    ).status;
  const failure = () => readFile(join(dir, 'last-failure.txt'), 'utf8');
  await status(27);
  assert.equal(check(), 1);
  assert.match(await failure(), / check STALE$/);
  await status(1);
  await writeFile(
    join(dir, 'vault', 'daily-20261223-040000.sqlite.' + '1'.repeat(64) + '.dnb'),
    Buffer.alloc(128),
  );
  assert.equal(check(), 1);
  assert.match(await failure(), / check MISSING$/);
  const latest = join(dir, 'vault', 'daily-20261224-040000.sqlite.' + '2'.repeat(64) + '.dnb');
  await writeFile(latest, Buffer.alloc(127));
  assert.equal(check(), 1);
  assert.match(await failure(), / check ARCHIVE$/);
  await writeFile(latest, Buffer.alloc(128));
  assert.equal(check(), 0);
  // Real Windows runner, isolated scripts and test key. No SSH or real task.
  const fake = join(dir, 'scripts', 'offsite-pull.mjs');
  await writeFile(join(dir, 'source.json'), JSON.stringify({ node: process.execPath }));
  const legacy = join(dir, 'vault', '.collect.lock');
  const start = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "Add-Type -AssemblyName System.Security; [IO.File]::WriteAllBytes((Join-Path (Get-Location) 'key.dpapi'),[Security.Cryptography.ProtectedData]::Protect([byte[]]::new(32),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))",
    ],
    { cwd: dir, timeout: 12000 },
  );
  assert.equal(start.status, 0);
  await writeFile(fake, "console.log(JSON.stringify({error:'CONNECTION'}));process.exitCode=1");
  const pull = () =>
    spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-File', path, '-Action', 'pull'],
      { encoding: 'utf8', timeout: 12000 },
    ).status;
  const { open } = await import('node:fs/promises');
  const handle = await open(legacy, 'wx');
  try {
    assert.equal(pull(), 1);
    assert.match(await failure(), / pull BUSY$/);
    await stat(legacy);
  } finally {
    await handle.close();
  }
  assert.equal(pull(), 1);
  assert.match(await failure(), / pull CONNECTION$/);
  await assert.rejects(stat(legacy), { code: 'ENOENT' });
  await writeFile(
    fake,
    "console.log(JSON.stringify({error:'not-a-code-private-user-data'}));process.exitCode=1",
  );
  assert.equal(pull(), 1);
  assert.match(await failure(), / pull UNKNOWN$/);
  assert.ok(!(await failure()).includes('private-user'));
  await writeFile(
    fake,
    "console.log(JSON.stringify({daily:'daily-20261224-040000.sqlite',mtime:new Date(),count:2,size:100,created:false}))",
  );
  assert.equal(pull(), 0);
  assert.equal(pull(), 0);
  assert.equal(check(), 0);
  assert.equal(JSON.parse(await readFile(join(dir, 'success.json'), 'utf8')).count, 2);
});
