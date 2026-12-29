import { describe, expect, it } from 'vitest';
import { ApiError } from './api';
import {
  applyFailure,
  authorizeUrl,
  bindingChanged,
  connectProblem,
  previewFailure,
  readAuthReturn,
  sourceHopeless,
  sourceProblem,
} from './bangumi';

const error = (status: number, code?: string, retryAfter?: number) =>
  new ApiError(status, 'upstream private-detail HTTP 502', code, retryAfter);

describe('公开收藏来源', () => {
  it('接受 UID、用户名、@ 和三个域名的个人主页', () => {
    for (const value of [
      '12345',
      'example_user',
      '@example_user',
      ' a-b_C9 ',
      'a'.repeat(64),
      'https://bgm.tv/user/12345',
      'http://www.bgm.tv/user/12345/',
      'https://bangumi.tv/user/example_user?from=x',
      'https://chii.in/user/example_user#top',
      'bgm.tv/user/12345',
    ])
      expect(sourceProblem(value), value).toBe('');
  });
  it('拒绝空值、昵称和其他页面，并指出是哪一种', () => {
    expect(sourceProblem('  ')).toContain('先填');
    expect(sourceProblem('https://bgm.tv/anime/list/sai/collect')).toContain('收藏列表');
    expect(sourceProblem('https://bgm.tv/subject/400602')).toContain('番剧页面');
    for (const value of [
      '团子',
      'two words',
      '@@name',
      'a'.repeat(65),
      'https://bgm.tv/user/',
      'https://bgm.tv/user/sai/timeline',
      'https://bgm.tv.example.com/user/sai',
      'https://example.com/user/sai',
    ])
      expect(sourceProblem(value), value).toContain('不能使用昵称或收藏列表链接');
  });
  it('输入途中只拦不可能对的内容，不猜合法字符串是不是昵称', () => {
    expect(sourceHopeless('团子')).not.toBe('');
    expect(sourceHopeless('https://bgm.tv/subject/1')).not.toBe('');
    for (const value of ['', 'https://bgm.tv/us', 'dango', 'https://'])
      expect(sourceHopeless(value), value).toBe('');
  });
});

describe('授权', () => {
  it('只允许 Bangumi 官方授权页', () => {
    expect(authorizeUrl('https://bgm.tv/oauth/authorize?state=x')).toContain('state=x');
    for (const value of [
      'http://bgm.tv/oauth/authorize',
      'https://bgm.tv.example.com/oauth/authorize',
      'https://bgm.tv/oauth/authorize/../../login',
      'javascript:alert(1)',
      undefined,
    ])
      expect(() => authorizeUrl(value)).toThrow();
  });
  it('只认固定的回跳结果，不回显陌生参数', () => {
    expect(readAuthReturn('#/settings?section=bangumi-import')).toBeNull();
    expect(readAuthReturn('#/settings?bangumi=whatever')).toBeNull();
    expect(readAuthReturn('#/settings?bangumi=connected')?.connected).toBe(true);
    const plain = readAuthReturn('#/settings?bangumi=failed')!;
    for (const reason of ['constructor', '__proto__', '<img src=x>', 'BGM_AUTH_NEW'])
      expect(readAuthReturn('#/settings?bangumi=failed&reason=' + reason)).toEqual(plain);
  });
  it('十种原因都有各自的说法，且不露错误码', () => {
    const messages = [
      'DENIED',
      'SESSION',
      'EXPIRED',
      'STATE',
      'CHANGED',
      'CODE',
      'EXCHANGE',
      'PROFILE',
      'STORE',
      'CONFIG',
    ].map((x) => readAuthReturn('#/settings?bangumi=failed&reason=BGM_AUTH_' + x)!.message);
    expect(new Set(messages).size).toBe(10);
    expect(messages).not.toContain(readAuthReturn('#/settings?bangumi=failed')!.message);
    for (const message of messages) expect(message).not.toMatch(/BGM_|OAuth|state|HTTP/i);
  });
});

describe('失败提示', () => {
  const codes: [number, string][] = [
    [400, 'BGM_SOURCE_INVALID'],
    [422, 'BGM_USER_MISSING'],
    [409, 'BGM_LINK_REQUIRED'],
    [409, 'IMPORT_BUSY'],
    [409, 'IMPORT_PREVIEW_STALE'],
    [429, 'BGM_THROTTLED'],
    [429, 'IMPORT_CAPACITY'],
    [502, 'BGM_READ_NETWORK'],
    [502, 'BGM_READ_UPSTREAM'],
    [502, 'BGM_READ_INVALID'],
    [502, 'BGM_PAGE_MISSING'],
    [502, 'BGM_LINK_MISSING'],
    [504, 'BGM_READ_TIMEOUT'],
  ];
  it('每个错误码各有说法，不带状态码、错误码和外站原文', () => {
    const messages = codes.map(
      ([status, code]) => previewFailure(error(status, code), false).message,
    );
    expect(new Set(messages).size).toBe(codes.length);
    for (const message of messages)
      expect(message).not.toMatch(/private|HTTP|BGM_|IMPORT_|\b[45]\d\d\b/);
  });
  it('格式和用户问题落在输入框，绑定问题重新查状态', () => {
    expect(previewFailure(error(400, 'BGM_SOURCE_INVALID'), false).field).toBe(true);
    expect(previewFailure(error(422, 'BGM_USER_MISSING'), false).field).toBe(true);
    expect(previewFailure(error(409, 'BGM_LINK_REQUIRED'), true).recheck).toBe(true);
    expect(previewFailure(error(502, 'BGM_LINK_MISSING'), true).recheck).toBe(true);
  });
  it('遵守有效的等待时间，没有给出时不编造', () => {
    expect(previewFailure(error(429, 'BGM_THROTTLED', 60), false).wait).toBe(60);
    expect(previewFailure(error(429, 'IMPORT_CAPACITY'), false).wait).toBeUndefined();
  });
  it('不认识的 409 不说成任务繁忙', () => {
    const busy = previewFailure(error(409, 'IMPORT_BUSY'), false).message;
    expect(previewFailure(error(409), false).message).not.toBe(busy);
    expect(previewFailure(error(409, 'NEW_CODE'), true).message).not.toBe(busy);
  });
  it('兼容不带细分错误码的旧版服务端', () => {
    expect(previewFailure(error(400, 'VALIDATION_ERROR'), false).field).toBe(true);
    expect(previewFailure(error(422), false).field).toBe(true);
    expect(previewFailure(error(502), false).message).toContain('重新预览');
    expect(previewFailure(error(401), true).rebind).toBe(true);
    // 公开读取和登录失效都不是绑定账号的授权问题。
    expect(previewFailure(error(401), false).rebind).toBeUndefined();
    expect(previewFailure(error(401, 'AUTH_REQUIRED'), true).rebind).toBeUndefined();
  });
  it('确认导入时，只有明确没开始才保留预览，结果未知不说没写入', () => {
    for (const [status, code] of [
      [0, 'TIMEOUT'],
      [0, 'NETWORK_ERROR'],
      [502, 'BAD_RESPONSE'],
      [500, undefined],
      [401, 'AUTH_REQUIRED'],
    ] as const) {
      const result = applyFailure(error(status, code), true);
      expect(result.message).toContain('还不能确认');
      expect(result.message).not.toContain('没有导入');
      expect(result.keep).toBeUndefined();
    }
    expect(applyFailure(error(409, 'IMPORT_BUSY'), true).keep).toBe(true);
    expect(applyFailure(error(429, 'IMPORT_CAPACITY', 15), true)).toMatchObject({
      keep: true,
      wait: 15,
    });
    expect(applyFailure(error(409, 'IMPORT_PREVIEW_STALE'), true).keep).toBeUndefined();
    expect(applyFailure(error(409), true).recheck).toBe(true);
    expect(applyFailure(new Error('x'), true).message).toContain('还不能确认');
  });
  it('绑定变化在每个入口都先重查，不留旧预览，也不说成要重新授权', () => {
    const changed = error(409, 'BGM_BINDING_CHANGED');
    for (const result of [previewFailure(changed, true), applyFailure(changed, true)]) {
      expect(result.message).toContain('Bangumi 绑定信息已变化');
      expect(result).toMatchObject({ recheck: true });
      expect(result.keep).toBeUndefined();
      expect(result.rebind).toBeUndefined();
    }
    expect(connectProblem(changed)).toBe(bindingChanged);
    expect(connectProblem(error(409, 'BGM_LINK_REQUIRED'))).toContain('已经解除');
  });
  it('公开收藏导入被代理拒绝时不提示重新授权，私密导入保留旧版兼容', () => {
    for (const status of [400, 401, 403]) {
      const result = applyFailure(error(status), false);
      expect(result.rebind).toBeUndefined();
      expect(result.message).not.toContain('授权');
      expect(result.message).not.toContain('private-detail');
      expect(applyFailure(error(status), true).rebind).toBe(true);
    }
  });
  it('授权失效只引导重新授权，不当成站内登录失效', () => {
    const expired = error(401, 'BGM_REAUTH_REQUIRED');
    for (const result of [previewFailure(expired, true), applyFailure(expired, true)]) {
      expect(result.rebind).toBe(true);
      expect(result.message).toContain('Bangumi 授权已失效');
      expect(result.recheck).toBeUndefined();
    }
  });
  it('私密预览失效时重查绑定，公开的不用；任务繁忙时保留原预览', () => {
    const stale = error(409, 'IMPORT_PREVIEW_STALE');
    expect(applyFailure(stale, true).recheck).toBe(true);
    expect(applyFailure(stale, false).recheck).toBe(false);
    const busy = previewFailure(error(409, 'IMPORT_BUSY'), true);
    expect(busy).toMatchObject({ keep: true });
    expect(busy.rebind ?? busy.recheck).toBeUndefined();
  });
  it('发起绑定失败时不带请求细节', () => {
    for (const code of ['FEATURE_DISABLED', 'RATE_LIMITED', 'TIMEOUT', 'AUTH_REQUIRED', undefined])
      expect(connectProblem(error(500, code))).not.toMatch(/private|HTTP/);
  });
});
