import type { ApiError } from '../lib/api';
import type {
  ErrorDetails,
  ItemsQuery,
  Mascot,
  PickQuery,
  Watchlist,
  WatchStatus,
} from '../lib/watchlistsApi';
import cocoa from '../../docs/brand/dango-family/svg/cocoa.svg';
import lemon from '../../docs/brand/dango-family/svg/lemon.svg';
import matcha from '../../docs/brand/dango-family/svg/matcha.svg';
import milk from '../../docs/brand/dango-family/svg/milk.svg';
import momo from '../../docs/brand/dango-family/svg/momo.svg';
import orange from '../../docs/brand/dango-family/svg/orange.svg';
import soda from '../../docs/brand/dango-family/svg/soda.svg';
import taro from '../../docs/brand/dango-family/svg/taro.svg';

/** 团子和底色成对出现：汽水蓝配蓝底，抹茶绿配绿底。底色固定为浅色，上面一律用深色字。 */
export const MASCOTS: { id: Mascot; label: string; art: string; tint: string }[] = [
  { id: 'momo', label: '桃团', art: momo, tint: '#ffcfde' },
  { id: 'lemon', label: '柠檬', art: lemon, tint: '#ffe497' },
  { id: 'matcha', label: '抹茶', art: matcha, tint: '#b4e7ce' },
  { id: 'taro', label: '芋泥', art: taro, tint: '#d9c8ff' },
  { id: 'soda', label: '汽水', art: soda, tint: '#bce2ff' },
  { id: 'orange', label: '橘子', art: orange, tint: '#ffd1ae' },
  { id: 'milk', label: '牛乳', art: milk, tint: '#f6ead6' },
  { id: 'cocoa', label: '可可', art: cocoa, tint: '#dfc2bc' },
];
export const mascotOf = (id: Mascot) => MASCOTS.find((m) => m.id === id) ?? MASCOTS[0];

export const STATUSES: [WatchStatus, string][] = [
  ['doing', '在看'],
  ['wish', '想看'],
  ['done', '看完'],
  ['hold', '搁置'],
  ['dropped', '弃番'],
  ['unmarked', '未标记'],
];
export const statusLabel = (s: WatchStatus) => STATUSES.find(([v]) => v === s)?.[1] ?? '未标记';

export const NAME_MAX = 24;
export const TEXT_MAX = 90;
/** 和服务端一样按 Unicode 码点计数，一个表情算一个字，而不是两个。 */
export const textLength = (value: string) => [...value].length;
export function nameProblem(name: string) {
  if (!name.trim()) return '请填写片单名称。';
  if (textLength(name.trim()) > NAME_MAX) return `名称最多 ${NAME_MAX} 个字。`;
  return '';
}

export type Filters = {
  q: string;
  status: WatchStatus | '';
  category: string;
  year: string;
  episodes: '' | NonNullable<PickQuery['episodes']>;
  tags: string[];
  sort: NonNullable<ItemsQuery['sort']>;
};
export const noFilters: Filters = {
  q: '',
  status: '',
  category: '',
  year: '',
  episodes: '',
  tags: [],
  sort: 'added',
};
export const EPISODES: [Filters['episodes'], string][] = [
  ['', '全部集数'],
  ['1-12', '12 集以内'],
  ['13-24', '13–24 集'],
  ['25+', '25 集以上'],
];
export const SORTS: [Filters['sort'], string][] = [
  ['added', '默认顺序'],
  ['score', '评分从高到低'],
  ['date', '首播从新到旧'],
  ['name', '番名顺序'],
];
/** 空条件不发给服务端。随机挑选用同一份条件，保证只从看得到的结果里挑。 */
export function pickQuery(f: Filters): PickQuery {
  return {
    ...(f.q.trim() ? { q: f.q.trim() } : {}),
    ...(f.status ? { status: f.status } : {}),
    ...(f.category ? { category: f.category } : {}),
    ...(f.year ? { year: Number(f.year) } : {}),
    ...(f.episodes ? { episodes: f.episodes } : {}),
    ...(f.tags.length ? { tags: f.tags } : {}),
  };
}
/** 已选条件的摘要。状态有自己的一排按钮，不重复写。 */
export function filterSummary(f: Filters) {
  return [
    f.q.trim(),
    f.category,
    f.episodes && EPISODES.find(([v]) => v === f.episodes)![1],
    f.year,
    ...f.tags,
    f.sort !== 'added' && SORTS.find(([v]) => v === f.sort)![1],
  ].filter(Boolean) as string[];
}
export const isFiltered = (f: Filters) => Object.keys(pickQuery(f)).length > 0;

/** 每页数量改变时，落到仍包含原来第一项的那一页。 */
export const samePlace = (page: number, from: number, to: number) =>
  Math.floor(((page - 1) * from) / to) + 1;

export type Failure = ApiError & { details?: ErrorDetails };
/** 按错误码说明结果和下一步。提示会进入后台记录，所以不拼入片单名和番名。 */
export function explain(error: Failure): string {
  const limit = error.details?.limit;
  switch (error.code) {
    case 'WL_NAME_EXISTS':
      return '已有同名片单，请换个名字。';
    case 'WL_STALE':
      return '片单刚在别处改过，本次没有保存。已读回最新内容，请核对后再试。';
    case 'WL_SUBJECT_UNAVAILABLE':
      return '有番剧暂时不能加入片单，本次没有保存。';
    case 'WL_LIMIT_REACHED':
      if (error.details?.kind === 'lists')
        return `最多可以建 ${limit ?? 100} 张片单，本次没有保存。`;
      if (error.details?.kind === 'members')
        return `所有片单合计最多收录 ${(limit ?? 20000).toLocaleString()} 部，本次没有保存。`;
      return '超过了片单的数量上限，本次没有保存。';
    case 'WL_TOO_LARGE':
    case 'PAYLOAD_TOO_LARGE':
      return '一次选得太多了，请减少后再试。';
    case 'WL_UNDO_EXPIRED':
      return '已经过了可以撤销的时间。';
    case 'WL_READ_ONLY':
      return '片单暂时只能查看，本次没有保存。';
    case 'FEATURE_DISABLED':
      return '片单暂时不可用，本次没有保存。';
    case 'NOT_FOUND':
      return '这张片单不存在或已删除。';
    case 'RATE_LIMITED':
      return error.retryAfter
        ? `操作太频繁，请 ${error.retryAfter} 秒后再试。`
        : '操作太频繁，请稍后再试。';
    case 'WL_REQUEST_REUSED':
      return '这次操作已经提交过，请先核对片单内容。';
    case 'AUTH_REQUIRED':
    case 'ACCOUNT_CHANGED':
      return '登录状态已变化，请重新登录后再试。';
    default:
      return error.message || '操作没有完成，请稍后再试。';
  }
}
/** 撤销失败时保留较新的内容，并说明原因。 */
export function explainUndo(error: Failure) {
  if (error.code === 'WL_STALE') return '片单之后又改过，为保留新内容，没有撤销。';
  if (error.code === 'WL_NAME_EXISTS')
    return '已有同名的新片单，没有撤销。请先给新片单改名，再在时限内重试。';
  return explain(error);
}

export type Draft = Pick<Watchlist, 'name' | 'description' | 'mascot'>;
export const draftOf = ({ name, description, mascot }: Draft): Draft => ({
  name,
  description,
  mascot,
});
/** 只取用户自己改过的字段。提交和合并都以它为准，没动过的字段不会盖掉别处的新值。 */
export function changedFields(draft: Draft, from: Draft) {
  const patch: Partial<Draft> = {};
  if (draft.name.trim() !== from.name) patch.name = draft.name.trim();
  if (draft.description.trim() !== from.description) patch.description = draft.description.trim();
  if (draft.mascot !== from.mascot) patch.mascot = draft.mascot;
  return patch;
}
/** 换到更新的已保存版本：改过的字段留用户的，其余跟随最新。 */
export const rebase = (draft: Draft, from: Draft, to: Draft): Draft => ({
  ...draftOf(to),
  ...changedFields(draft, from),
});

export type Subject = { id: string; title: string };
export const titleOf = (s: { name: string; name_cn: string }) => s.name_cn || s.name;
export const listUrl = (id = '') => '#/library/watchlists' + (id && '/' + id);
