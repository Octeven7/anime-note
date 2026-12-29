import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { openDatabase, watchlistSchemaReady } from './database.mjs';
import { restorePersonal } from './backup.mjs';
import { projectV3, restoreV3 } from './backup-v3.mjs';
import { restoreLists } from './watchlist-archive.mjs';
import { localSnapshot, verifyLocalFile } from './local-backup.mjs';
import { LOCAL_USER_ID } from './personal.mjs';
import { resolveUser } from './auth.mjs';

const write = (path, bytes) =>
  writeFileSync(path, bytes, { encoding: 'utf8', mode: 0o600, flag: 'wx' });

// A CLI process cannot resume another process's preflight. No token is
// printed, and the file-backed deployment cannot confirm list changes.
function preview(db, userId, file, scope) {
  if (!watchlistSchemaReady(db)) throw Error('目标库不支持片单预检，未进行版本升级。');
  db.exec('BEGIN');
  try {
    const plan =
      scope === 'watchlists'
        ? restoreLists(
            db,
            userId,
            'cli',
            {
              scope,
              dryRun: true,
              backup:
                file.format === 'paper-screen-watchlists'
                  ? file
                  : projectV3(file, { allowListsOnly: true }).archive,
            },
            Date.now(),
            false,
          )
        : restoreV3(db, userId, 'cli', { scope, backup: file, dryRun: true }, Date.now());
    const lists = scope === 'watchlists' ? plan : plan.watchlists;
    return {
      scope,
      dryRun: true,
      localOnly: true,
      canWrite: false,
      notes: plan.notes ?? 0,
      lists: lists ? lists.create + lists.unchanged + lists.conflicts.length : 0,
      conflicts: plan.conflicts.length + (plan.watchlists?.conflicts.length ?? 0),
      missing: lists?.missingSubjects ?? 0,
      ownerDiffers: file.owner !== userId,
    };
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK');
  }
}

function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      user: { type: 'string' },
      scope: { type: 'string' },
      'dry-run': { type: 'boolean' },
    },
  });
  const [action, path, destination] = positionals;
  const dry = values['dry-run'];
  const usage =
    'Usage: personal-cli.mjs export [file] | verify <file> | unpack <split.json> <new-dir> | restore <file> [--user id] [--dry-run] [--scope personal|all|watchlists]';
  if (
    !['export', 'verify', 'unpack', 'restore', 'import'].includes(action) ||
    positionals.length > (action === 'unpack' ? 3 : 2) ||
    (action !== 'export' && !path)
  )
    throw Error(usage);
  const file = action === 'export' ? null : JSON.parse(readFileSync(path, 'utf8'));
  if (action === 'verify' || action === 'unpack') {
    if (values.user !== undefined || values.scope !== undefined || dry) throw Error(usage);
    const status = verifyLocalFile(file, file.owner ?? file.personal?.owner, Date.now(), {
      allowStandalone: true,
    });
    if (action === 'unpack') {
      if (!status.split || !destination) throw Error('需要完整分包和新的输出目录。');
      mkdirSync(destination, { mode: 0o700 });
      // Publish the manifest last. No existing directory or file is reused.
      for (const key of ['personal', 'watchlists', 'manifest'])
        write(join(destination, key + '.json'), JSON.stringify(file[key]));
    }
    console.log(JSON.stringify(status));
    return;
  }
  const scoped =
    file?.format === 'paper-screen-watchlists' ||
    (file?.format === 'paper-screen-personal' && file.version === 3);
  if (scoped) {
    if (
      !['personal', 'all', 'watchlists'].includes(values.scope) ||
      (file.format === 'paper-screen-watchlists' && values.scope !== 'watchlists')
    )
      throw Error('请明确选择 --scope personal、all 或 watchlists。');
    if (!dry) throw Error('片单文件库写入尚未开放，只可使用 --dry-run 预检。');
    if (!existsSync(process.env.DATABASE_PATH || resolve('data/anime-note.sqlite')))
      throw Error('请指定已存在的目标库。');
  } else {
    if (values.scope !== undefined || (action === 'export' && dry)) throw Error(usage);
    if (file?.format === 'paper-screen-split') throw Error('请先用 unpack 校验并拆分备份。');
    if (
      action !== 'export' &&
      (file?.format !== 'paper-screen-personal' || ![1, 2].includes(file.version))
    )
      throw Error('不支持的备份格式。');
  }
  const invite = String(process.env.APP_MODE ?? 'local').toLowerCase() === 'invite';
  const reference = values.user ?? (invite ? null : LOCAL_USER_ID);
  if (!reference) throw Error('Please specify --user <username|userId>');
  // A scope preflight must not run openDatabase's older startup migrations.
  const db = scoped
    ? new DatabaseSync(process.env.DATABASE_PATH || resolve('data/anime-note.sqlite'), {
        enableForeignKeyConstraints: true,
      })
    : openDatabase(undefined, { allowWatchlists: true });
  try {
    const user = resolveUser(db, reference);
    if (invite && user.id === LOCAL_USER_ID)
      throw Error('The local-user profile cannot own invite-mode records');
    if (action === 'export') {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const output = resolve(
        path ||
          'data/backups/personal-' +
            (user.id === LOCAL_USER_ID ? '' : user.id + '-') +
            stamp +
            '.json',
      );
      const bytes = JSON.stringify(localSnapshot(db, user.id));
      const status = verifyLocalFile(JSON.parse(bytes), user.id);
      mkdirSync(dirname(output), { recursive: true });
      write(output, bytes);
      console.log('Saved personal backup: ' + output);
      if (status.split) console.log('分包备份，请用 unpack 提取两份文件及清单。');
      return;
    }
    const result = scoped
      ? preview(db, user.id, file, values.scope)
      : restorePersonal(db, file, { dryRun: !!dry, userId: user.id });
    console.log(JSON.stringify(result));
  } finally {
    db.close();
  }
}
try {
  main();
} catch (error) {
  console.error(error instanceof SyntaxError ? '无效的 JSON 文件。' : error.message);
  process.exitCode = 1;
}
