#!/usr/bin/env node
import {
  BackupError,
  EXIT_CODES,
  backupDatabase,
  defaultDatabasePath,
  restoreSnapshot,
} from './db-backup.mjs';

const USAGE = `用法：
  node --env-file-if-exists=.env server/db-backup-cli.mjs backup --out <备份文件> [--source <数据库>]
  node --env-file-if-exists=.env server/db-backup-cli.mjs restore --snapshot <备份文件> --target <空目标路径>

说明：
  backup   用 SQLite 在线备份接口生成整库快照。源默认取 DATABASE_PATH，
           未配置时使用 data/anime-note.sqlite。输出必须是尚不存在的文件。
  restore  仅用于离线恢复演练：把已校验的快照复制到显式指定的空目标路径。
           不会覆盖任何现有文件，也不会写入当前运行库路径。

退出码：
  0 成功；2 参数错误；3 源文件不存在；4 源数据库无效或损坏；
  5 输出路径冲突；6 权限不足；7 快照校验失败；8 写入/发布失败；
  9 恢复目标无效或已存在。
`;

function usageError(message) {
  return new BackupError(EXIT_CODES.USAGE, message);
}

function parseOptions(args) {
  const options = {};
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if (argument === '--help' || argument === '-h') {
      options.help = true;
      continue;
    }
    if (!argument.startsWith('--')) throw usageError(`无法识别的参数：${argument}`);
    const equals = argument.indexOf('=');
    const key = equals === -1 ? argument.slice(2) : argument.slice(2, equals);
    if (!['source', 'out', 'snapshot', 'target'].includes(key))
      throw usageError(`无法识别的选项：--${key}`);
    const value = equals === -1 ? args[++index] : argument.slice(equals + 1);
    if (!value) throw usageError(`选项 --${key} 缺少值`);
    if (Object.hasOwn(options, key)) throw usageError(`选项 --${key} 重复出现`);
    options[key] = value;
  }
  return options;
}

function printBackupResult(result) {
  console.log(
    [
      '整库备份完成。',
      `  源数据库：${result.source}`,
      `  输出文件：${result.output}`,
      `  schema 版本：${result.schemaVersion}`,
      `  页数：${result.pages}`,
      `  大小：${result.size} 字节`,
      '  完整性检查：ok',
      '  外键检查：ok',
      '  提醒：备份包含账号、会话与邀请码摘要，请按敏感文件保管。',
    ].join('\n'),
  );
}

function printRestoreResult(result) {
  console.log(
    [
      '离线恢复演练完成。',
      `  快照：${result.snapshot}`,
      `  目标：${result.target}`,
      `  schema 版本：${result.schemaVersion}`,
      `  大小：${result.size} 字节`,
      '  完整性检查：ok',
      '  外键检查：ok',
      '  目标库尚未接入正式服务；请保持隔离，确认无误后再按文档切换。',
      '  提醒：目标库包含账号、会话与邀请码摘要，请按敏感文件保管。',
    ].join('\n'),
  );
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const command = argv[0];
  if (!command || command === '--help' || command === '-h') {
    console.log(USAGE);
    return EXIT_CODES.OK;
  }
  if (!['backup', 'restore'].includes(command))
    throw usageError(`未知命令：${command}（可用：backup、restore）`);

  const options = parseOptions(argv.slice(1));
  if (options.help) {
    console.log(USAGE);
    return EXIT_CODES.OK;
  }

  if (command === 'backup') {
    if (options.snapshot || options.target) throw usageError('backup 只接受 --source 与 --out');
    if (!options.out) throw usageError('backup 必须用 --out 指定输出文件');
    const result = await backupDatabase({
      source: options.source || defaultDatabasePath(env),
      output: options.out,
    });
    printBackupResult(result);
    return EXIT_CODES.OK;
  }

  if (options.source || options.out) throw usageError('restore 只接受 --snapshot 与 --target');
  if (!options.snapshot || !options.target)
    throw usageError('restore 必须用 --snapshot 与 --target 指定快照和恢复目标');
  const result = await restoreSnapshot({
    snapshot: options.snapshot,
    target: options.target,
    protectedPath: defaultDatabasePath(env),
  });
  printRestoreResult(result);
  return EXIT_CODES.OK;
}

try {
  process.exitCode = await main();
} catch (error) {
  if (error instanceof BackupError) {
    console.error(`错误：${error.message}`);
    if (error.exitCode === EXIT_CODES.USAGE) console.error(`\n${USAGE}`);
    process.exitCode = error.exitCode;
  } else {
    console.error('错误：操作失败（内部错误）');
    process.exitCode = EXIT_CODES.INTERNAL;
  }
}
