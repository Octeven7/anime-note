// The only plaintext file is created by an explicit offline recovery, in its private drill directory.
import { createCipheriv, createDecipheriv, randomBytes, randomUUID, createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { open, lstat, readdir, statfs, link, unlink, mkdtemp, rm } from 'node:fs/promises';
import { dirname, join, basename } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Writable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { restoreSnapshot } from '../server/db-backup.mjs';

const managed = /^(daily-[0-9]{8}-[0-9]{6}\.sqlite)\.([a-f0-9]{64})\.dnb$/;
const signature = Buffer.from('SQLite format 3\0');
function requireValid(ok, reason) {
  if (!ok) throw Error(reason);
}
// Only these categories may cross the scheduled runner boundary.
export function failureCode(error) {
  if (error?.cmd) return 'CONNECTION';
  switch (error?.code) {
    case 'BACKUP_BUSY':
      return 'BUSY';
    case 'ENOSPC':
      return 'SPACE';
    case 'EACCES':
    case 'EPERM':
      return 'ACCESS';
    case 'ARCHIVE_INVALID':
      return 'ARCHIVE';
    case 'SOURCE_TRANSFER':
      return 'TRANSFER';
  }
  switch (error?.message) {
    case 'Daily snapshot expired':
      return 'STALE';
    case 'Invalid daily time':
      return 'CLOCK';
    case 'Missing daily':
    case 'Invalid daily marker':
    case 'Source rolled back or changed':
    case 'Invalid snapshot identity':
    case 'Invalid snapshot size':
      return 'SOURCE';
    case 'Truncated transfer':
      return 'TRANSFER';
    case 'Source size or checksum mismatch':
    case 'Not SQLite':
    case 'Extra bytes':
      return 'CHECKSUM';
    case 'Insufficient space':
      return 'SPACE';
    case 'Unsafe backup path':
    case 'Unsafe directory':
    case 'Unsafe guard':
      return 'ACCESS';
    case 'Key unavailable':
      return 'KEY';
    default:
      return 'UNKNOWN';
  }
}
const busy = () => Object.assign(Error('Collector busy'), { code: 'BACKUP_BUSY' });

async function optionalStat(path) {
  try {
    return await lstat(path);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
}

// Never delete the guard. SQLite uses an OS file lock, automatically released on
// process exit. No keys, backup data or application tables are written here.
async function acquire(dir) {
  if (await optionalStat(join(dir, '.collect.lock'))) throw busy();
  const path = join(dir, '.collect.guard');
  const info = await optionalStat(path);
  if (info)
    requireValid(
      info.isFile() && !info.isSymbolicLink() && info.nlink === 1 && !info.size,
      'Unsafe guard',
    );
  const guard = new DatabaseSync(path);
  try {
    guard.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');
    return guard;
  } catch (e) {
    guard.close();
    if (e.errcode === 5 || e.errcode === 6) throw busy();
    throw e;
  }
}

async function checkArchive(file, key, id) {
  try {
    await verify(file, key, id);
  } catch (e) {
    if (failureCode(e) !== 'UNKNOWN') throw e;
    throw Object.assign(Error('Backup verification failed'), { code: 'ARCHIVE_INVALID', cause: e });
  }
}
async function regular(file) {
  const s = await lstat(file);
  requireValid(s.isFile() && !s.isSymbolicLink() && s.nlink === 1, 'Unsafe backup path');
  return s.size;
}
// Format v1: 12-byte random nonce | ciphertext | GCM tag. Authenticate file identity as well.
function aad(name) {
  return Buffer.from('DangoNote-offsite-v1/' + name);
}
async function verify(file, key, name = basename(file), output) {
  const match = managed.exec(name);
  requireValid(match, 'Unknown backup');
  const size = await regular(file);
  requireValid(size > 44, 'Truncated backup');
  const fd = await open(file, 'r');
  const iv = Buffer.alloc(12),
    tag = Buffer.alloc(16);
  try {
    await fd.read(iv, 0, 12, 0);
    await fd.read(tag, 0, 16, size - 16);
  } finally {
    await fd.close();
  }
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(aad(name));
  decipher.setAuthTag(tag);
  const hash = createHash('sha256');
  let total = 0;
  await pipeline(
    createReadStream(file, { start: 12, end: size - 17 }),
    decipher,
    async function* (source) {
      for await (const buf of source) {
        hash.update(buf);
        total += buf.length;
        yield buf;
      }
    },
    output
      ? createWriteStream(output, { flags: 'wx', mode: 0o600, flush: true })
      : new Writable({
          write(_c, _e, done) {
            done();
          },
        }),
  );
  requireValid(total === size - 28 && hash.digest('hex') === match[2], 'Backup checksum mismatch');
}

export async function recover({ file, key, target }) {
  await verify(file, key);
  const temp = await mkdtemp(join(dirname(target), '.offsite-'));
  const snapshot = join(temp, 'snapshot.sqlite');
  try {
    await verify(file, key, basename(file), snapshot);
    return await restoreSnapshot({ snapshot, target });
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

export async function collect({ dir, key, meta, open: source, keep = 2 }) {
  const { name, sha, size, mtime } = meta;
  const id = name + '.' + sha + '.dnb';
  requireValid(
    managed.test(id) && typeof name === 'string' && typeof sha === 'string' && sha.length === 64,
    'Invalid snapshot identity',
  );
  requireValid(
    Number.isSafeInteger(size) && size > 16 && size <= 64 * 1024 ** 3,
    'Invalid snapshot size',
  );
  const age = Date.now() - mtime;
  requireValid(Number.isSafeInteger(mtime) && age >= -300000, 'Invalid daily time');
  requireValid(age <= 26 * 3600000, 'Daily snapshot expired');
  requireValid(Number.isInteger(keep) && keep >= 1 && keep <= 3, 'Retention must be 1..3');
  const folder = await lstat(dir);
  requireValid(folder.isDirectory() && !folder.isSymbolicLink(), 'Unsafe directory');
  const file = join(dir, id);
  const guard = await acquire(dir);
  try {
    for (const name of await readdir(dir)) {
      if (!/^\.incoming-[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/.test(name))
        continue;
      const scratch = join(dir, name);
      const info = await lstat(scratch);
      if (info.isFile() && !info.isSymbolicLink()) await unlink(scratch);
    }
    const files = (await readdir(dir))
      .filter((f) => managed.test(f))
      .sort()
      .reverse();
    const same = files[0] === id;
    requireValid(
      !files.length || same || name > managed.exec(files[0])[1],
      'Source rolled back or changed',
    );
    // A bad key or a damaged archive must not trigger pruning.
    for (const entry of files) await checkArchive(join(dir, entry), key);
    if (!same) {
      const space = await statfs(dir);
      requireValid(space.bavail * space.bsize > size + 128 * 1024 ** 2, 'Insufficient space');
      const partial = join(dir, '.incoming-' + randomUUID());
      const tmp = await open(partial, 'wx', 0o600);
      try {
        const iv = randomBytes(12);
        const enc = createCipheriv('aes-256-gcm', key, iv);
        enc.setAAD(aad(id));
        const digest = createHash('sha256');
        let count = 0;
        await tmp.writeFile(iv);
        for await (const chunk of await source()) {
          if (count < 16)
            requireValid(
              chunk
                .subarray(0, 16 - count)
                .equals(signature.subarray(count, Math.min(16, count + chunk.length))),
              'Not SQLite',
            );
          count += chunk.length;
          requireValid(count <= size, 'Extra bytes');
          digest.update(chunk);
          await tmp.writeFile(enc.update(chunk));
        }
        requireValid(count === size, 'Truncated transfer');
        requireValid(digest.digest('hex') === sha, 'Source size or checksum mismatch');
        await tmp.writeFile(enc.final());
        await tmp.writeFile(enc.getAuthTag());
        await tmp.sync();
        await tmp.close();
        await checkArchive(partial, key, id);
        await link(partial, file);
      } finally {
        await tmp.close();
        await unlink(partial);
      }
      files.unshift(id);
    }
    for (const old of files.slice(keep)) {
      await regular(join(dir, old));
      await unlink(join(dir, old));
    }
    return { file, created: !same, count: Math.min(keep, files.length), size, mtime };
  } finally {
    guard.close();
  }
}
