import { randomUUID } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { access, chmod, copyFile, link, lstat, open, realpath, rm, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';

/**
 * Whole-database maintenance backup and offline restore drills.
 *
 * The backup goes through SQLite's online backup API, so it is safe while the
 * API server is writing to a WAL database. Restore deliberately only writes to
 * a new, explicit drill path: it never replaces the live database.
 */

export const EXIT_CODES = Object.freeze({
  OK: 0,
  INTERNAL: 1,
  USAGE: 2,
  SOURCE_MISSING: 3,
  SOURCE_INVALID: 4,
  DESTINATION: 5,
  PERMISSION: 6,
  VERIFY: 7,
  IO: 8,
  TARGET: 9,
});

export const SUPPORTED_SCHEMA_VERSION = 37;

export const REQUIRED_TABLES = Object.freeze([
  'schema_migrations',
  'users',
  'account_credentials',
  'invite_codes',
  'auth_sessions',
  'account_preferences',
  'user_follows',
  'subjects',
  'episodes',
  'notes',
  'note_drafts',
  'note_revisions',
  'collections',
  'episode_progress',
  'watch_events',
  'overall_ratings',
  'subject_ratings',
  'impression_likes',
  'impression_replies',
  'community_notifications',
]);

const SIDECARS = Object.freeze(['-wal', '-shm', '-journal']);

export class BackupError extends Error {
  constructor(exitCode, message, options) {
    super(message, options);
    this.name = 'BackupError';
    this.exitCode = exitCode;
  }
}

export function defaultDatabasePath(env = process.env) {
  return resolve(env.DATABASE_PATH || 'data/anime-note.sqlite');
}

function fail(exitCode, message, cause) {
  return new BackupError(exitCode, message, cause);
}

function isPermissionError(error) {
  return error?.code === 'EACCES' || error?.code === 'EPERM' || error?.code === 'EROFS';
}

function isSqliteError(error) {
  return typeof error?.code === 'string' && error.code.startsWith('SQLITE_');
}

function ioFailure(error, fallbackCode, action) {
  if (error instanceof BackupError) return error;
  if (isPermissionError(error))
    return fail(EXIT_CODES.PERMISSION, `${action}失败：权限不足`, { cause: error });
  if (error?.code === 'SQLITE_BUSY' || error?.code === 'SQLITE_LOCKED')
    return fail(EXIT_CODES.IO, `${action}失败：数据库正被其他进程占用`, { cause: error });
  if (error?.code === 'ENOSPC' || error?.code === 'EDQUOT')
    return fail(EXIT_CODES.IO, `${action}失败：磁盘空间不足`, { cause: error });
  if (isSqliteError(error))
    return fail(fallbackCode, `${action}失败：数据库错误`, { cause: error });
  return fail(fallbackCode, `${action}失败`, { cause: error });
}

async function fileInfo(filename, { missingCode, invalidCode, label }) {
  let info;
  try {
    info = await stat(filename);
  } catch (error) {
    if (error.code === 'ENOENT')
      throw fail(missingCode, `${label}不存在：${filename}`, { cause: error });
    if (isPermissionError(error))
      throw fail(EXIT_CODES.PERMISSION, `无法读取${label}：权限不足`, { cause: error });
    throw fail(invalidCode, `无法读取${label}：${filename}`, { cause: error });
  }
  if (!info.isFile()) throw fail(invalidCode, `${label}不是普通文件：${filename}`);
  return info;
}

async function assertParentDirectory(filename, missingCode, label) {
  const parent = dirname(filename);
  let info;
  try {
    info = await stat(parent);
  } catch (error) {
    if (error.code === 'ENOENT')
      throw fail(missingCode, `${label}目录不存在：${parent}`, { cause: error });
    if (isPermissionError(error))
      throw fail(EXIT_CODES.PERMISSION, `无法访问${label}目录：权限不足`, { cause: error });
    throw fail(missingCode, `无法访问${label}目录：${parent}`, { cause: error });
  }
  if (!info.isDirectory()) throw fail(missingCode, `${label}目录不是文件夹：${parent}`);
  try {
    await access(parent, fsConstants.W_OK);
  } catch (error) {
    throw fail(EXIT_CODES.PERMISSION, `${label}目录不可写：权限不足`, { cause: error });
  }
}

async function assertDoesNotExist(filename, exitCode, message) {
  try {
    await lstat(filename);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    if (error.code === 'ENOTDIR')
      throw fail(exitCode, `路径无效（上级目录不是文件夹）：${filename}`, { cause: error });
    if (isPermissionError(error))
      throw fail(EXIT_CODES.PERMISSION, `无法检查目标路径：权限不足`, { cause: error });
    throw fail(exitCode, `无法检查目标路径：${filename}`, { cause: error });
  }
  throw fail(exitCode, message);
}

async function comparablePath(filename) {
  const absolute = resolve(filename);
  try {
    return await realpath(absolute);
  } catch (error) {
    if (error.code !== 'ENOENT') {
      if (isPermissionError(error))
        throw fail(EXIT_CODES.PERMISSION, '无法解析路径：权限不足', { cause: error });
      throw error;
    }
    const parent = dirname(absolute);
    const realParent = await realpath(parent).catch(() => parent);
    return join(realParent, basename(absolute));
  }
}

function samePath(a, b) {
  const fold = process.platform === 'win32' ? (value) => value.toLowerCase() : (value) => value;
  return fold(a) === fold(b);
}

async function assertNotSourcePath(source, output) {
  const sourcePath = await comparablePath(source);
  const outputPath = await comparablePath(output);
  if (samePath(sourcePath, outputPath))
    throw fail(EXIT_CODES.DESTINATION, '输出路径不能与源数据库相同');
  for (const suffix of SIDECARS) {
    const sidecar = await comparablePath(source + suffix);
    if (samePath(outputPath, sidecar))
      throw fail(
        EXIT_CODES.DESTINATION,
        `输出路径不能是源数据库的 ${suffix.slice(1).toUpperCase()} 文件`,
      );
  }
}

async function assertNotSnapshotPath(snapshot, target) {
  const snapshotPath = await comparablePath(snapshot);
  const targetPath = await comparablePath(target);
  if (samePath(snapshotPath, targetPath)) throw fail(EXIT_CODES.TARGET, '恢复目标不能与快照相同');
  for (const suffix of SIDECARS) {
    const sidecar = await comparablePath(snapshot + suffix);
    if (samePath(targetPath, sidecar))
      throw fail(EXIT_CODES.TARGET, '恢复目标不能是快照的附属文件');
  }
}

async function assertNoHotSidecars(snapshot) {
  for (const suffix of ['-wal', '-journal']) {
    let info;
    try {
      info = await stat(snapshot + suffix);
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      if (isPermissionError(error))
        throw fail(EXIT_CODES.PERMISSION, '无法检查快照附属文件：权限不足', { cause: error });
      throw fail(EXIT_CODES.VERIFY, '无法检查快照附属文件', { cause: error });
    }
    if (info.size > 0)
      throw fail(
        EXIT_CODES.VERIFY,
        `快照旁存在未合并的 ${suffix.slice(1).toUpperCase()} 文件，疑似活动数据库；` +
          '请先停服，并用 backup 命令生成离线快照',
      );
  }
}

function openInspection(filename) {
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout=5000');
  } catch {
    // A read-only connection may reject a setting on unusual builds; the
    // integrity and foreign-key checks below still fail closed.
  }
  return db;
}

function inspectAppDatabase(db, { exitCode, label }) {
  let version;
  try {
    version = db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get()?.version;
  } catch (error) {
    throw fail(exitCode, `${label}不是本应用的数据库（缺少 schema_migrations）`, {
      cause: error,
    });
  }
  if (!Number.isInteger(version))
    throw fail(exitCode, `${label}的 schema_migrations 没有有效版本号`);
  if (version < 14 || version > SUPPORTED_SCHEMA_VERSION)
    throw fail(
      exitCode,
      `${label}的 schema 版本为 ${version}，当前工具支持版本 14–${SUPPORTED_SCHEMA_VERSION}`,
    );
  let tables;
  try {
    tables = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all()
        .map((row) => row.name),
    );
  } catch (error) {
    throw fail(exitCode, `无法读取${label}的表结构`, { cause: error });
  }
  const missing = REQUIRED_TABLES.filter((name) => !tables.has(name));
  if (version >= 37)
    for (const table of ['watchlists', 'watchlist_items', 'watchlist_requests'])
      if (!tables.has(table)) missing.push(table);
  if (version >= 36 && !tables.has('feedback_reports')) missing.push('feedback_reports');
  if (version >= 33 && !tables.has('handbook_versions')) missing.push('handbook_versions');
  if (version >= 34 && !tables.has('desktop_grants')) missing.push('desktop_grants');
  if (version >= 35)
    for (const t of ['search_terms', 'search_term_works']) if (!tables.has(t)) missing.push(t);
  if (version >= 32)
    for (const t of ['viewing_guides', 'viewing_steps', 'series_feedback'])
      if (!tables.has(t)) missing.push(t);
  if (version >= 31)
    for (const t of ['series_links', 'series_overrides']) if (!tables.has(t)) missing.push(t);
  if (version >= 30 && !tables.has('removed_releases')) missing.push('removed_releases');
  if (version >= 29)
    for (const table of ['announcements', 'announcement_reads', 'feedback'])
      if (!tables.has(table)) missing.push(table);
  if (
    version >= 28 &&
    !db.prepare("SELECT 1 FROM pragma_table_info('operations') WHERE name='edit_key'").get()
  )
    missing.push('operations.edit_key');
  if (version >= 27 && !tables.has('restore_sync')) missing.push('restore_sync');
  if (version >= 26)
    for (const table of ['avatars', 'activity', 'operations', 'hidden_replies'])
      if (!tables.has(table)) missing.push(table);
  if (version >= 25 && !tables.has('bangumi_writes')) missing.push('bangumi_writes');
  if (version >= 24 && !tables.has('bangumi_collection_jobs'))
    missing.push('bangumi_collection_jobs');
  if (version >= 22) {
    for (const name of ['account_emails', 'auth_email_challenges', 'auth_email_deliveries'])
      if (!tables.has(name)) missing.push(name);
  }
  if (version >= 21) {
    for (const name of ['bangumi_watched_retries', 'bangumi_rating_retries', 'catalog_score_order'])
      if (!tables.has(name)) missing.push(name);
  }
  if (version >= 17 && !tables.has('companion_batches')) missing.push('companion_batches');
  if (version >= 18) {
    for (const name of ['subject_title_keys', 'subject_title_search']) {
      if (!tables.has(name)) missing.push(name);
    }
  }
  if (version >= 19) {
    for (const name of ['catalog_refresh', 'detail_failures', 'detail_cooldown', 'detail_recovery'])
      if (!tables.has(name)) missing.push(name);
  }
  if (version >= 15 && !tables.has('bangumi_connections')) missing.push('bangumi_connections');
  if (version >= 16 && !tables.has('bangumi_private_subjects'))
    missing.push('bangumi_private_subjects');
  if (
    version >= 16 &&
    !missing.includes('bangumi_connections') &&
    !db
      .prepare('PRAGMA table_info(bangumi_connections)')
      .all()
      .some(({ name }) => name === 'sync_rating')
  )
    throw fail(exitCode, `${label}缺少 Bangumi 评分同步字段`);
  if (
    version >= 23 &&
    !db
      .prepare('PRAGMA table_info(bangumi_connections)')
      .all()
      .some((column) => column.name === 'sync_collection')
  )
    throw fail(exitCode, `${label}缺少 Bangumi 收藏同步字段`);
  if (missing.length)
    throw fail(exitCode, `${label}缺少必要的表：${missing.slice(0, 5).join('、')}`);
  if (version === 37) {
    const uniqueName = db
      .prepare(
        "SELECT sql FROM sqlite_schema WHERE type='index' AND name='wl_name' AND tbl_name='watchlists'",
      )
      .get()?.sql;
    if (
      !/^CREATE UNIQUE INDEX wl_name ON watchlists\(user_id,name_key\) WHERE deleted_at IS NULL$/i.test(
        uniqueName ?? '',
      )
    )
      throw fail(exitCode, `${label}缺少片单名称唯一约束`);
  }
  return version;
}

function checkIntegrityAndForeignKeys(db, { exitCode, label }) {
  let integrity;
  try {
    integrity = db.prepare('PRAGMA integrity_check').all();
  } catch (error) {
    throw fail(exitCode, `${label}完整性检查无法执行`, { cause: error });
  }
  if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok')
    throw fail(exitCode, `${label}完整性检查未通过`);
  let foreignKeys;
  try {
    foreignKeys = db.prepare('PRAGMA foreign_key_check').all();
  } catch (error) {
    throw fail(exitCode, `${label}外键检查无法执行`, { cause: error });
  }
  if (foreignKeys.length)
    throw fail(exitCode, `${label}外键检查未通过（${foreignKeys.length} 条孤立引用）`);
}

/**
 * Opens a snapshot, makes it self-contained (DELETE journal mode), then runs
 * the acceptance checks. The caller owns the file and must clean it up.
 */
function verifySnapshotFile(filename) {
  let db;
  try {
    db = new DatabaseSync(filename);
    db.exec('PRAGMA busy_timeout=5000');
    const mode = db.prepare('PRAGMA journal_mode=DELETE').get()?.journal_mode;
    if (String(mode).toLowerCase() !== 'delete')
      throw fail(EXIT_CODES.VERIFY, '无法把快照切换为自包含日志模式');
    const version = inspectAppDatabase(db, { exitCode: EXIT_CODES.VERIFY, label: '快照' });
    checkIntegrityAndForeignKeys(db, { exitCode: EXIT_CODES.VERIFY, label: '快照' });
    return { version };
  } catch (error) {
    if (error instanceof BackupError) throw error;
    throw fail(EXIT_CODES.VERIFY, '快照不是有效且完整的本应用 SQLite 数据库', { cause: error });
  } finally {
    db?.close();
  }
}

function temporaryPath(target) {
  return join(dirname(target), `.paper-screen-${randomUUID()}.tmp`);
}

async function reserveTemporaryFile(filename) {
  let handle;
  try {
    handle = await open(filename, 'wx', 0o600);
    await handle.sync();
  } catch (error) {
    if (error.code === 'ENOENT')
      throw fail(EXIT_CODES.IO, `临时文件目录不存在：${dirname(filename)}`, { cause: error });
    throw ioFailure(error, EXIT_CODES.IO, '创建临时文件');
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function syncFile(filename) {
  let handle;
  try {
    handle = await open(filename, 'r+');
    await handle.sync();
  } catch (error) {
    throw ioFailure(error, EXIT_CODES.IO, '同步临时文件');
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function removeOwnedDatabase(filename) {
  for (const suffix of ['', ...SIDECARS]) {
    await rm(filename + suffix, { force: true }).catch(() => {});
  }
}

/**
 * Publishes a verified temporary file without overwriting an existing path.
 * A hard link makes the verified file visible atomically on the same filesystem.
 */
async function publishWithoutOverwrite(temporary, target, conflictCode = EXIT_CODES.DESTINATION) {
  try {
    await link(temporary, target);
    return;
  } catch (error) {
    if (error.code === 'EEXIST')
      throw fail(conflictCode, `目标已存在，拒绝覆盖：${target}`, { cause: error });
    if (['ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'EMLINK'].includes(error.code))
      throw fail(EXIT_CODES.IO, '目标目录须支持同文件系统硬链接才能原子发布', { cause: error });
    throw ioFailure(error, EXIT_CODES.IO, '发布备份文件');
  }
}

/**
 * Creates a consistent whole-database snapshot with SQLite's online backup API.
 * Source defaults to DATABASE_PATH (or data/anime-note.sqlite).
 */
export async function backupDatabase({
  source = defaultDatabasePath(),
  output,
  offline = false,
} = {}) {
  if (!output) throw fail(EXIT_CODES.USAGE, '必须用 --out 指定输出文件');
  const requestedSource = resolve(source);
  const outputPath = resolve(output);

  await fileInfo(requestedSource, {
    missingCode: EXIT_CODES.SOURCE_MISSING,
    invalidCode: EXIT_CODES.SOURCE_INVALID,
    label: '源数据库',
  });
  const sourcePath = await comparablePath(requestedSource);
  await assertNotSourcePath(sourcePath, outputPath);
  await assertDoesNotExist(
    outputPath,
    EXIT_CODES.DESTINATION,
    `输出文件已存在，拒绝覆盖：${outputPath}`,
  );
  await assertParentDirectory(outputPath, EXIT_CODES.DESTINATION, '输出');

  const temporary = temporaryPath(outputPath);
  let db;
  try {
    try {
      if (offline) {
        // In WAL mode an ordinary write lock would still admit old readers.
        // Acquire the exclusive lock before the first read, and hold it through backup.
        db = new DatabaseSync(sourcePath);
        db.exec('PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;');
      } else {
        db = openInspection(sourcePath);
      }
    } catch (error) {
      if (isPermissionError(error))
        throw fail(EXIT_CODES.PERMISSION, '无法打开源数据库：权限不足', { cause: error });
      throw fail(
        EXIT_CODES.SOURCE_INVALID,
        '源数据库无法打开（可能损坏、被占用或不是 SQLite 数据库）',
        { cause: error },
      );
    }
    inspectAppDatabase(db, { exitCode: EXIT_CODES.SOURCE_INVALID, label: '源数据库' });
    await reserveTemporaryFile(temporary);
    let pages;
    try {
      pages = await backup(db, temporary);
    } catch (error) {
      throw ioFailure(error, EXIT_CODES.SOURCE_INVALID, '创建数据库一致性快照');
    }
    db.close();
    db = undefined;
    const verified = verifySnapshotFile(temporary);
    await chmod(temporary, 0o600);
    await syncFile(temporary);
    const size = (await stat(temporary)).size;
    await publishWithoutOverwrite(temporary, outputPath);
    return {
      source: sourcePath,
      output: outputPath,
      pages,
      size,
      schemaVersion: verified.version,
      integrity: 'ok',
      foreignKeys: 'ok',
    };
  } finally {
    db?.close();
    await removeOwnedDatabase(temporary);
  }
}

/**
 * Copies a verified snapshot to a new, explicit drill path. The live database
 * path is always rejected, even when the file is currently absent.
 */
export async function restoreSnapshot({
  snapshot,
  target,
  protectedPath = defaultDatabasePath(),
} = {}) {
  if (!snapshot || !target)
    throw fail(EXIT_CODES.USAGE, '必须用 --snapshot 与 --target 指定快照和恢复目标');
  const requestedSnapshot = resolve(snapshot);
  const targetPath = resolve(target);

  await fileInfo(requestedSnapshot, {
    missingCode: EXIT_CODES.SOURCE_MISSING,
    invalidCode: EXIT_CODES.VERIFY,
    label: '备份快照',
  });
  const snapshotPath = await comparablePath(requestedSnapshot);
  await assertNoHotSidecars(snapshotPath);
  await assertNotSnapshotPath(snapshotPath, targetPath);
  const resolvedTarget = await comparablePath(targetPath);
  for (const suffix of ['', ...SIDECARS]) {
    if (samePath(resolvedTarget, await comparablePath(protectedPath + suffix)))
      throw fail(EXIT_CODES.TARGET, '恢复目标不能是当前运行库路径或其附属文件');
  }
  await assertDoesNotExist(
    targetPath,
    EXIT_CODES.TARGET,
    `恢复目标已存在，拒绝覆盖：${targetPath}`,
  );
  for (const suffix of SIDECARS) {
    await assertDoesNotExist(
      targetPath + suffix,
      EXIT_CODES.TARGET,
      `恢复目标存在 SQLite 附属文件：${targetPath + suffix}`,
    );
  }
  await assertParentDirectory(targetPath, EXIT_CODES.TARGET, '恢复目标');

  const temporary = temporaryPath(targetPath);
  try {
    await reserveTemporaryFile(temporary);
    try {
      await copyFile(snapshotPath, temporary);
    } catch (error) {
      throw ioFailure(error, EXIT_CODES.IO, '复制快照到临时文件');
    }
    await chmod(temporary, 0o600);
    const verified = verifySnapshotFile(temporary);
    await syncFile(temporary);
    const size = (await stat(temporary)).size;
    await publishWithoutOverwrite(temporary, targetPath, EXIT_CODES.TARGET);
    return {
      snapshot: snapshotPath,
      target: targetPath,
      size,
      schemaVersion: verified.version,
      integrity: 'ok',
      foreignKeys: 'ok',
    };
  } finally {
    await removeOwnedDatabase(temporary);
  }
}
