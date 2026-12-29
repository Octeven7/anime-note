import type { ApiError } from '../lib/api';
import {
  extractWatchlists,
  validateArchive,
  type Archive,
  type PersonalV3,
  type Plan,
  type RestoreChoice,
} from '../lib/watchlistsApi';
import { nameProblem } from '../watchlists/model';

export type Range = 'all' | 'personal' | 'watchlists';
/** 带片单的备份。personal 为空表示文件里只有片单。旧版备份不走这里。 */
export type Loaded = { name: string; archive: Archive; personal?: PersonalV3 };

type Rows = Record<string, unknown>;
const rows = (data: unknown, key: string) => {
  const value = (data as Rows | undefined)?.[key];
  return Array.isArray(value) ? (value as Rows[]) : [];
};
const list = (parts: [number, string, string][]) =>
  parts
    .filter(([n]) => n > 0)
    .map(([n, label, unit]) => `${label} ${n.toLocaleString()} ${unit}`)
    .join('、');

/** 认出带片单的备份，返回 null 时按旧版备份处理。内容不完整会直接报错。 */
export function readScoped(value: unknown, name: string): Loaded | null {
  const header = value as { format?: string; version?: number } | null;
  if (header?.format === 'paper-screen-watchlists') {
    validateArchive(value);
    return { name, archive: value };
  }
  if (header?.format === 'paper-screen-split')
    throw new Error('这份自动备份里打包了两份文件，需要先拆开，再分别恢复。请保留原文件。');
  if (header?.format !== 'paper-screen-personal' || header.version !== 3) return null;
  const file = value as PersonalV3;
  const archive = extractWatchlists(file);
  return hasPersonal(file) ? { name, archive, personal: file } : { name, archive };
}
function hasPersonal(file: PersonalV3) {
  return Object.entries(file.data).some(
    ([key, value]) =>
      key !== 'subjects' && key !== 'watchlists' && Array.isArray(value) && value.length > 0,
  );
}

/** 「笔记 2 篇、追番 1 部」。只列有内容的，全空时返回空字符串。 */
export function personalContents(data: unknown) {
  return list([
    [rows(data, 'notes').length, '笔记', '篇'],
    [rows(data, 'collections').length, '追番', '部'],
    [rows(data, 'progress').filter((p) => p.watched).length, '已看', '话'],
    [new Set(rows(data, 'ratings').map((r) => r.subject_id)).size, '评分', '部'],
  ]);
}
export function listContents(archive: Archive) {
  const { watchlists, subjects } = archive.data;
  return `片单 ${watchlists.length} 张` + (subjects.length ? `，收录 ${subjects.length} 部番` : '');
}
export function insertedText(inserted: Record<string, number>) {
  return list([
    [inserted.notes ?? 0, '笔记', '篇'],
    [inserted.collections ?? 0, '追番', '部'],
    [inserted.episode_progress ?? 0, '已看进度', '话'],
    [inserted.overall_ratings ?? 0, '评分', '次'],
  ]);
}

/** 自动备份里有没有片单，以服务端核验过的那份文件为准。旧服务没有这两个字段，不能当作包含。 */
export type AutoBackup = { includesWatchlists?: boolean | null; split?: boolean };
export function autoBackupLists({ includesWatchlists, split }: AutoBackup) {
  if (includesWatchlists === true)
    return split ? '已包含片单。这份文件里打包了两份内容，恢复前需要先拆开。' : '已包含片单。';
  return includesWatchlists === false
    ? '上次自动备份里没有片单。如果之后建了片单，请先手动下载一份。'
    : '还不能确认自动备份是否包含片单，请另外手动下载一份。';
}

const pad = (n: number) => String(n).padStart(2, '0');
const day = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** 文件名写清内容，用户之后不用打开也能分辨。 */
export const fileNames = {
  whole: (d?: Date) => `团子手记-个人备份-${day(d)}.json`,
  withoutLists: (d?: Date) => `团子手记-个人备份-${day(d)}-不含片单.json`,
  part: (n: 1 | 2, d?: Date) =>
    `团子手记-个人备份-${day(d)}-2份中的第${n}份-${n === 1 ? '个人记录' : '片单'}.json`,
};
/** 分成两份的备份靠文件名认出来。改过名就认不出，那时只按文件本身的内容说明。 */
export const isPart = (name: string) => /2份中的第[12]份/.test(name);
/** 同一次导出的两份，来源账号和时间完全相同。 */
export const originOf = (file: { owner?: unknown; exportedAt?: unknown }) =>
  `${String(file?.owner)}|${String(file?.exportedAt)}`;

export const nameKey = (name: string) => name.normalize('NFKC').trim().toLowerCase();
export type ListChoice = { action?: 'keep' | 'copy'; name: string };
/** 另存的名称有问题时说明原因。站内其他片单是否重名，由服务端在确认时再查一次。 */
export function copyProblem(
  choices: Record<string, ListChoice>,
  id: string,
  plan: Plan,
  archive: Archive,
) {
  const choice = choices[id];
  if (choice?.action !== 'copy') return '';
  const problem = nameProblem(choice.name);
  if (problem) return problem;
  const key = nameKey(choice.name);
  const taken =
    plan.conflicts.some((c) => nameKey(c.current.name) === key) ||
    archive.data.watchlists.some((w) => w.id !== id && nameKey(w.name) === key) ||
    Object.entries(choices).some(
      ([other, c]) => other !== id && c.action === 'copy' && nameKey(c.name) === key,
    );
  return taken ? '已有同名片单，请换个名字。' : '';
}
/** 每处都明确选过才返回，否则为 null。不替用户补默认值。 */
export function finalChoices(
  choices: Record<string, ListChoice>,
  plan: Plan,
  archive: Archive,
): RestoreChoice[] | null {
  const out: RestoreChoice[] = [];
  for (const { sourceId } of plan.conflicts) {
    const choice = choices[sourceId];
    if (!choice?.action || copyProblem(choices, sourceId, plan, archive)) return null;
    out.push(
      choice.action === 'keep'
        ? { sourceId, action: 'keep' }
        : { sourceId, action: 'copy', name: choice.name.trim() },
    );
  }
  return out;
}

/** 服务端明确拒绝时使用，此时什么都没有写入。 */
export function explainRestore(error: ApiError, range: Range): string {
  const nothing = '没有写入任何内容。';
  switch (error.code) {
    case 'WL_PLAN_STALE':
      return nothing + '核对之后站内内容有变化，或者已经超过 15 分钟，请重新核对。';
    case 'WL_UPLOAD_EXPIRED':
      return nothing + '截图上传已过期，请重新核对。';
    case 'WL_DAILY_PENDING':
      return nothing + '有番的日常同步还没完成，请重新核对，并保留待同步的记录。';
    case 'WL_NAME_EXISTS':
      return nothing + '另存的名称和站内片单重复，请重新核对后换个名字。';
    case 'WL_LIMIT_REACHED':
      return (
        nothing +
        '恢复后会超过片单的数量上限。可以先整理现有片单，再重新核对。' +
        (range === 'all' ? '也可以改为只恢复个人记录。' : '')
      );
    case 'WL_TOO_LARGE':
    case 'PAYLOAD_TOO_LARGE':
      return nothing + '文件超过网页能恢复的大小，请保留原文件。';
    case 'WL_READ_ONLY':
      return nothing + '片单暂时不能恢复。个人记录可以单独恢复，片单请保留文件稍后再试。';
    case 'FEATURE_DISABLED':
      return nothing + '这里暂时不能恢复带片单的备份，请保留文件。';
    case 'WL_SUBJECT_UNAVAILABLE':
      if (range === 'personal')
        return nothing + '个人记录里有番剧或章节在本站还没有资料，补齐后才能恢复。';
      return (
        nothing +
        (range === 'all'
          ? '备份里有番剧在本站没有资料或暂时不能显示。可以试试只恢复个人记录，并保留文件。'
          : '片单里有暂时不能显示的番剧，这份片单现在恢复不了，请保留文件。')
      );
    case 'RATE_LIMITED':
      return nothing + '操作太频繁，请稍后再试。';
    case 'WL_STORAGE_UNAVAILABLE':
      return nothing + '服务器暂时不能保存，请稍后重新核对。';
    case 'AUTH_REQUIRED':
    case 'ACCOUNT_CHANGED':
      return nothing + '登录状态已变化，请重新登录后再试。';
    default:
      return nothing + (error.message || '请稍后再试。');
  }
}
