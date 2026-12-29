import { statSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { randomUUID } from 'node:crypto';
import { lstat, open, readFile, rename, unlink } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { localSnapshot, verifyLocalFile } from './local-backup.mjs';
import { watchlistSchemaReady } from './database.mjs';
import { LOCAL_USER_ID } from './personal.mjs';

const DAY = 24 * 60 * 60 * 1000;

export function autoBackup(
  db,
  { directory = '', now = Date.now, userId = LOCAL_USER_ID, snapshot, canExport = true } = {},
) {
  const file =
    directory && isAbsolute(directory) ? join(directory, 'paper-screen-personal.json') : null;
  const state = {
    enabled: Boolean(directory),
    file,
    lastSuccess: null,
    includesWatchlists: null,
    split: false,
    errorCode: directory && !file ? 'BACKUP_DIRECTORY_INVALID' : null,
    error: directory && !file ? 'PERSONAL_BACKUP_DIR 必须是绝对路径。' : null,
  };
  let timer, inFlight;
  let closed = false;

  // A second connection can only read a named database. Keep injected
  // snapshots and private in-memory databases on their original connection.
  const source = file && !snapshot && db.location();
  const identity = source && sourceIdentity(source);
  const stop = new Int32Array(new SharedArrayBuffer(4));
  async function run() {
    try {
      const stamp = now();
      if (state.lastSuccess && stamp - Date.parse(state.lastSuccess) < DAY) return;
      const job = { state, userId, stamp, canExport };
      if (!source) return await runBackup(db, job, () => closed, snapshot);
      const result = await background({ source, identity, stop, job });
      if (!closed) Object.assign(state, result);
    } catch {
      state.errorCode = 'BACKUP_IO_FAILED';
      state.error = '自动备份读写失败，请检查备份目录。';
    }
  }
  function check() {
    if (!file || closed) return;
    inFlight ??= run().finally(() => {
      inFlight = undefined;
    });
    return inFlight;
  }
  return {
    status: () => ({ ...state }),
    check,
    start() {
      if (!file || timer || closed) return;
      void check();
      timer = setInterval(check, 15 * 60 * 1000);
      timer.unref();
    },
    close() {
      closed = true;
      Atomics.store(stop, 0, 1);
      clearInterval(timer);
    },
  };
}

// Refuse to follow a path that was removed or replaced while the app was open.
export function sourceIdentity(path) {
  try {
    const stat = statSync(path, { bigint: true });
    if (stat.isFile() && stat.ino) return stat.dev + ':' + stat.ino;
  } catch {}
  return null;
}

function background(workerData) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./auto-backup-worker.mjs', import.meta.url), {
      workerData,
      execArgv: [],
      env: {},
    });
    let result;
    worker.once('message', (state) => {
      result = state;
    });
    worker.once('error', reject);
    worker.once('exit', (code) => {
      if (code === 0 && result) resolve(result);
      else reject(Error('Backup worker failed'));
    });
  });
}

export async function runBackup(db, { state, userId, stamp, canExport }, cancelled, snapshot) {
  const { file } = state;
  function report(code, message) {
    state.errorCode = code;
    state.error = message;
  }
  let temporary;
  let code = 'BACKUP_IO_FAILED';
  try {
    let previous;
    try {
      if (!(await lstat(file)).isFile())
        return report('BACKUP_PREVIOUS_INVALID', '已有备份不是普通文件，未替换。');
      previous = await readFile(file);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (previous) {
      code = 'BACKUP_PREVIOUS_INVALID';
      const prior = verifyLocalFile(JSON.parse(previous.toString('utf8')), userId, stamp);
      if (prior.includesWatchlists && !watchlistSchemaReady(db))
        return report(
          'BACKUP_SCHEMA_MISMATCH',
          '已有备份包含片单，当前数据库版本较旧，已保留原文件。',
        );
      Object.assign(state, prior);
      if (stamp - Date.parse(prior.lastSuccess) < DAY) {
        report(null, null);
        return;
      }
    }
    if (cancelled()) return;
    code = 'BACKUP_VALIDATION_FAILED';
    const backup = snapshot ? snapshot() : localSnapshot(db, userId, stamp, canExport);
    if (backup.format === 'paper-screen-partial')
      return report('BACKUP_INCOMPLETE', '片单暂不可导出，自动备份未替换原文件。');
    const bytes = Buffer.from(JSON.stringify(backup));
    code = 'BACKUP_IO_FAILED';
    if (cancelled()) return;
    const path = file + '.' + randomUUID() + '.tmp';
    const handle = await open(path, 'wx', 0o600);
    temporary = path;
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    const saved = await readFile(temporary);
    if (!saved.equals(bytes)) throw Error('Backup readback failed');
    code = 'BACKUP_VALIDATION_FAILED';
    const verified = verifyLocalFile(JSON.parse(saved.toString('utf8')), userId, stamp);
    code = 'BACKUP_IO_FAILED';
    // Do not replace a backup another process updated during verification.
    // Serialize the short publish step even across app instances. A stale
    // lock fails closed, it never causes deletion of someone else's file.
    if (cancelled()) return;
    const lock = file + '.lock';
    const guard = await open(lock, 'wx', 0o600);
    try {
      const current = await lstat(file).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (previous ? !current?.isFile() || !(await readFile(file)).equals(previous) : !!current)
        return report('BACKUP_CHANGED', '原备份已变化，本次未替换文件。');
      if (cancelled()) return;
      await rename(temporary, file);
      temporary = undefined;
      Object.assign(state, verified);
      report(null, null);
    } finally {
      await guard.close();
      await unlink(lock);
    }
  } catch (error) {
    if (error.code === 'ENOSPC') code = 'BACKUP_NO_SPACE';
    report(
      code,
      {
        BACKUP_IO_FAILED: '自动备份读写失败，请检查备份目录。',
        BACKUP_NO_SPACE: '磁盘空间不足，未替换原备份。',
        BACKUP_VALIDATION_FAILED: '新备份未通过恢复检查，未替换原文件。',
        BACKUP_PREVIOUS_INVALID: '已有备份无法核验，请保留原文件并检查备份目录。',
      }[code],
    );
  } finally {
    if (temporary) await unlink(temporary).catch(() => {});
  }
}
