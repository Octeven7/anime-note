import { ApiError, isApiCode } from './api';

/** 设置页里 Bangumi 绑定和导入用到的判断。只产出给用户看的话，不带状态码和外站原文。 */

const site = String.raw`^(?:https?:\/\/)?(?:www\.)?(?:bgm\.tv|bangumi\.tv|chii\.in)`;
// 与 server/bangumi-import.mjs 的 sourceName 保持一致。
const profileLink = new RegExp(site + String.raw`\/user\/[a-z0-9_-]{1,64}\/?(?:[?#].*)?$`, 'i');
const subjectLink = new RegExp(site + String.raw`\/(?:subject|ep)\/`, 'i');
const listLink = new RegExp(site + String.raw`\/(?:anime|book|music|game|real)\/list\/`, 'i');

export const sourceExample = 'https://bgm.tv/user/12345';
const useProfile = `请换成你的个人主页链接，例如 ${sourceExample}。`;
const wrongSource = '请填写 Bangumi 个人主页链接、用户名或数字 UID，不能使用昵称或收藏列表链接。';

/** 公开收藏的来源写得对不对。返回空字符串表示可以提交。 */
export function sourceProblem(value: string) {
  const raw = value.trim();
  if (!raw) return '先填 Bangumi 个人主页链接、用户名或数字 UID。';
  if (profileLink.test(raw) || /^[a-z\d_-]{1,64}$/i.test(raw.replace(/^@/, ''))) return '';
  if (subjectLink.test(raw)) return `这是番剧页面的链接。${useProfile}`;
  if (listLink.test(raw)) return `这是收藏列表的链接。${useProfile}`;
  return wrongSource;
}
/** 还在输入时，只指出继续写下去也不可能对的内容，例如中文昵称。 */
export function sourceHopeless(value: string) {
  const raw = value.trim();
  return /[^\x21-\x7e]/.test(raw) || subjectLink.test(raw) || listLink.test(raw)
    ? sourceProblem(raw)
    : '';
}

export const bindingChanged = 'Bangumi 绑定信息已变化，请确认当前账号后重新操作。';
const notImported = 'Bangumi 绑定信息已变化，这次没有导入。请确认当前账号后重新预览。';
const reauthorize = 'Bangumi 授权已失效，请重新授权后继续。';

/** 授权页只能是 Bangumi 官方地址，其他一律不跳。 */
export function authorizeUrl(value: unknown) {
  const url = new URL(String(value));
  if (url.origin !== 'https://bgm.tv' || url.pathname !== '/oauth/authorize')
    throw new Error('unexpected authorization address');
  return url.href;
}

const again = '请确认这个浏览器登录的是你的账号，再重新绑定。';
const authReasons = new Map([
  ['BGM_AUTH_DENIED', '你取消了授权，账号没有绑定。可以重新绑定，也可以直接导入公开收藏。'],
  ['BGM_AUTH_SESSION', `授权途中登录状态变了，账号没有绑定。${again}`],
  ['BGM_AUTH_EXPIRED', `授权页停留太久，已经过期。${again}`],
  ['BGM_AUTH_STATE', `这次授权已经失效或用过了。${again}`],
  ['BGM_AUTH_CHANGED', '授权途中绑定状态有变化，这次没有绑定。需要的话请重新绑定。'],
  ['BGM_AUTH_CODE', '没有收到 Bangumi 的授权结果，请重新绑定。'],
  ['BGM_AUTH_EXCHANGE', 'Bangumi 没有完成授权确认，账号没有绑定。请稍后重新绑定。'],
  ['BGM_AUTH_PROFILE', '授权后没能读到你的 Bangumi 账号，所以没有绑定。请稍后重新绑定。'],
  ['BGM_AUTH_STORE', '绑定没有保存成功，请稍后重新绑定。'],
  ['BGM_AUTH_CONFIG', '本站暂时不能绑定 Bangumi 账号，可以先导入公开收藏。'],
]);
export type AuthReturn = { connected: boolean; message: string; publicOnly: boolean };

/** 读出授权回跳的结果。只认固定的值，原因不认识时给通用提示。 */
export function readAuthReturn(hash: string): AuthReturn | null {
  const params = new URLSearchParams(hash.split('?')[1] ?? '');
  const outcome = params.get('bangumi');
  if (outcome !== 'connected' && outcome !== 'failed') return null;
  const reason = params.get('reason') ?? '';
  return {
    connected: outcome === 'connected',
    message: authReasons.get(reason) ?? `授权没有完成。${again}`,
    publicOnly: reason === 'BGM_AUTH_CONFIG',
  };
}

const codeOf = (error: unknown) => (error instanceof ApiError ? error.code : undefined);
const statusOf = (error: unknown) => (error instanceof ApiError ? error.status : 0);
const waitOf = (error: unknown) => (error instanceof ApiError ? error.retryAfter : undefined);
// 旧版后端在令牌失效时只转回 Bangumi 的状态，不带本站错误码。
const revoked = (error: unknown) =>
  codeOf(error) === 'BGM_REAUTH_REQUIRED' ||
  ([400, 401, 403].includes(statusOf(error)) && !codeOf(error));

/** 发起绑定失败时的提示。BGM_AUTH_BUSY 由调用方单独处理。 */
export function connectProblem(error: unknown) {
  switch (codeOf(error)) {
    case 'BGM_BINDING_CHANGED':
      return bindingChanged;
    case 'BGM_LINK_REQUIRED':
      return '之前的绑定已经解除，请确认后重新绑定。';
    case 'FEATURE_DISABLED':
      return '本站暂时不能绑定 Bangumi 账号，可以先导入公开收藏。';
    case 'RATE_LIMITED':
      return '现在绑定的人比较多，请稍后再试。';
    case 'AUTH_REQUIRED':
    case 'ACCOUNT_CHANGED':
      return '登录状态有变化，请重新登录后再绑定。';
    case 'TIMEOUT':
    case 'NETWORK_ERROR':
      return '没有打开授权页。请检查网络后再试。';
    default:
      return '没有打开授权页，请稍后再试。';
  }
}

export type Failure = {
  message: string;
  /** 提示放在输入框旁边 */
  field?: boolean;
  /** 绑定状态可能变了，需要重新查 */
  recheck?: boolean;
  /** 重查后发现绑定确实变了，改用这句 */
  changed?: string;
  /** 下一步是重新授权，重试没有用 */
  rebind?: boolean;
  /** 服务端要求等待的秒数 */
  wait?: number;
  /** 手上的预览还有效，可以再次确认 */
  keep?: boolean;
};

/** 预览失败。预览只读不写，所以可以放心让用户手动重试。 */
export function previewFailure(error: unknown, authorized: boolean): Failure {
  const status = statusOf(error),
    wait = waitOf(error);
  switch (codeOf(error)) {
    case 'BGM_USER_MISSING':
      return {
        field: true,
        message: `没有找到这个 Bangumi 用户。请检查用户名，或直接粘贴个人主页链接，例如 ${sourceExample}。`,
      };
    case 'BGM_BINDING_CHANGED':
      return { recheck: true, message: bindingChanged };
    case 'BGM_LINK_REQUIRED':
      return { recheck: true, message: '现在没有绑定 Bangumi 账号，请先绑定。' };
    case 'BGM_LINK_MISSING':
      return {
        recheck: true,
        message: '没有找到绑定账号的收藏。请到 Bangumi 确认账号正常，或重新授权。',
      };
    case 'IMPORT_BUSY':
      return { keep: true, message: '上一次读取或导入还没结束。等它完成后，再重新预览。' };
    case 'IMPORT_PREVIEW_STALE':
      return {
        recheck: authorized,
        changed: bindingChanged,
        message: '这份预览已经失效，请重新预览。',
      };
    case 'BGM_THROTTLED':
      return { wait, message: 'Bangumi 暂时限制了读取，请等一会儿再重新预览。' };
    case 'IMPORT_CAPACITY':
      return { keep: true, wait, message: '现在导入的人比较多，请等一会儿再重新预览。' };
    case 'BGM_READ_NETWORK':
      return { message: '连不上 Bangumi，没有生成预览。请稍后重新预览。' };
    case 'BGM_READ_UPSTREAM':
      return { message: 'Bangumi 暂时没有返回收藏，没有生成预览。请稍后重新预览。' };
    case 'BGM_READ_INVALID':
      return { message: 'Bangumi 返回的收藏不完整，没有生成预览。请稍后重新预览。' };
    case 'BGM_PAGE_MISSING':
      return { message: '收藏读到一半中断了，没有生成预览。请重新预览。' };
    case 'BGM_READ_TIMEOUT':
    case 'TIMEOUT':
      return { message: '收藏没能及时读完，没有生成预览。填写的内容还在，可以重新预览。' };
    case 'NETWORK_ERROR':
      return { message: '连不上团子手记，请检查网络后重新预览。' };
    case 'AUTH_REQUIRED':
    case 'ACCOUNT_CHANGED':
      return { message: '登录状态有变化，请重新登录后再预览。' };
  }
  if (authorized && revoked(error)) return { rebind: true, message: reauthorize };
  // 旧版服务端不带细分错误码，按状态给出稳妥的说法。
  if (!authorized && status === 400) return { field: true, message: wrongSource };
  if (!authorized && status === 422)
    return { field: true, message: '没有找到这个 Bangumi 用户，请检查后重新预览。' };
  if (status === 409) return { recheck: true, message: '收藏或绑定在读取时有变化，请重新预览。' };
  if (status === 429) return { wait, message: '读取太频繁了，请等一会儿再重新预览。' };
  return { message: '这次没有读完收藏，没有生成预览。请稍后重新预览。' };
}

/** 确认导入失败。只有服务端明确拒绝时才说没有导入，其余一律当作结果未知。 */
export function applyFailure(error: unknown, authorized: boolean): Failure {
  const status = statusOf(error),
    wait = waitOf(error);
  if (isApiCode(error, 'IMPORT_PREVIEW_STALE'))
    return {
      recheck: authorized,
      changed: notImported,
      message: '预览已经过期，或本地记录有变化，这次没有导入。请重新预览。',
    };
  if (isApiCode(error, 'BGM_BINDING_CHANGED')) return { recheck: true, message: notImported };
  if (isApiCode(error, 'BGM_LINK_REQUIRED'))
    return { recheck: true, message: '现在没有绑定 Bangumi 账号，这次没有导入。请先绑定。' };
  if (isApiCode(error, 'IMPORT_BUSY'))
    return { keep: true, message: '另一项导入还没结束，这次没有开始。等它完成后再确认。' };
  if (status === 429)
    return { keep: true, wait, message: '现在导入的人比较多，这次没有开始。请等一会儿再确认。' };
  if (!authorized && status === 403)
    return { message: '当前站点拒绝了公开收藏导入请求。请检查站点是否允许导入，再重新预览。' };
  if (authorized && revoked(error))
    return { rebind: true, message: 'Bangumi 授权已失效，这次没有导入。请重新授权后再预览。' };
  if (status === 409 && !codeOf(error))
    return { recheck: true, message: '绑定或收藏有变化，这次没有导入。请重新预览。' };
  if (isApiCode(error, 'VALIDATION_ERROR'))
    return { message: '导入选项已经失效，这次没有导入。请重新预览。' };
  return {
    message:
      '还不能确认这次导入有没有完成。请重新预览核对，已经写入的内容会显示为一样，不会重复写入。',
  };
}
