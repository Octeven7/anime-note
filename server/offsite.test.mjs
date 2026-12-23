import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, writeFile, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes, createHash } from 'node:crypto';
import { Readable } from 'node:stream';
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
  assert.equal((await readdir(dir)).length, 2);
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
  await utimes(lock, old, old);
  await utimes(temp, old, old);
  await utimes(other, old, old);
  await run(1);
  await assert.rejects(stat(temp));
  await assert.rejects(stat(lock));
  assert.equal(await readFile(other, 'utf8'), 'keep');
});
