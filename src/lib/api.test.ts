import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AccountRequestGate,
  ApiError,
  api,
  isAuthRequired,
  isInvalidCredentials,
  logout,
} from './api';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('API 错误与账号绑定', () => {
  it('退出请求绑定界面上的账号', async () => {
    const fetchMock = vi.fn(async (_path: string, _init: RequestInit) =>
      Response.json({ mode: 'invite', user: null }),
    );
    vi.stubGlobal('fetch', fetchMock);
    await logout('user_a');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      method: 'POST',
      headers: { 'X-Expected-User-Id': 'user_a' },
    });
  });
  it('保留机器可读 code 和 Retry-After，并发送当前账号头', async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify({ error: '太频繁', code: 'RATE_LIMITED' }), {
          status: 429,
          headers: { 'content-type': 'application/json', 'retry-after': '7' },
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    let caught: unknown;
    try {
      await api('/api/me/notes', { accountId: 'user_a' });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).code).toBe('RATE_LIMITED');
    expect((caught as ApiError).retryAfter).toBe(7);
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect((init.headers as Record<string, string>)['X-Expected-User-Id']).toBe('user_a');
    expect(init.credentials).toBe('same-origin');
  });

  it('区分个人请求的 AUTH_REQUIRED 和登录表单的 INVALID_CREDENTIALS', () => {
    expect(isAuthRequired(new ApiError(401, '需要登录', 'AUTH_REQUIRED'))).toBe(true);
    expect(isInvalidCredentials(new ApiError(401, '需要登录', 'AUTH_REQUIRED'))).toBe(false);
    expect(isInvalidCredentials(new ApiError(401, '密码错误', 'INVALID_CREDENTIALS'))).toBe(true);
    expect(isAuthRequired(new ApiError(401, '密码错误', 'INVALID_CREDENTIALS'))).toBe(false);
  });

  it('外部 AbortSignal 会中止请求', async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('Aborted', 'AbortError')),
            { once: true },
          );
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const pending = api('/api/me/notes', { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('切号竞态', () => {
  it('A 的迟到响应和排队结果不能清掉 B 的状态', async () => {
    const gate = new AccountRequestGate('user_a');
    const requestA = gate.begin();
    const state: string[] = [];
    const apply = (context: ReturnType<AccountRequestGate['begin']>, value: string) => {
      if (gate.isCurrent(context.generation, context.accountId)) state.push(value);
    };

    // A is still editing when the browser switches to B.
    gate.switchTo('user_b');
    const requestB = gate.begin();
    expect(requestA.accountId).toBe('user_a');
    expect(requestB.accountId).toBe('user_b');
    await Promise.resolve();
    apply(requestA, 'A 的迟到响应');
    apply(requestB, 'B 的状态');
    expect(state).toEqual(['B 的状态']);
    expect(gate.isCurrent(requestA.generation, requestA.accountId)).toBe(false);
    expect(gate.isCurrent(requestB.generation, requestB.accountId)).toBe(true);
  });

  it('旧队列在发出前被识别为过期，切回 A 时仍使用 A 的账号头', () => {
    const gate = new AccountRequestGate('user_a');
    const queuedA = gate.begin();
    gate.switchTo('user_b');
    expect(gate.isCurrent(queuedA.generation, queuedA.accountId)).toBe(false);
    gate.switchTo('user_a');
    const backToA = gate.begin();
    expect(backToA.accountId).toBe('user_a');
    expect(backToA.generation).toBeGreaterThan(queuedA.generation);
  });
});
