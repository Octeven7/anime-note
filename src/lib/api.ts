import { useCallback, useEffect, useRef, useState } from 'react';

export type UserRole = 'member' | 'admin';
export interface User {
  id: string;
  username: string | null;
  displayName: string;
  role: UserRole;
}
export interface Session {
  mode: 'local' | 'invite';
  user: User | null;
}
export type ApiCode =
  | 'VALIDATION_ERROR'
  | 'INVALID_INVITE'
  | 'INVALID_CREDENTIALS'
  | 'AUTH_REQUIRED'
  | 'EXPECTED_USER_REQUIRED'
  | 'ACCOUNT_CHANGED'
  | 'ORIGIN_FORBIDDEN'
  | 'FORBIDDEN'
  | 'FEATURE_DISABLED'
  | 'NOT_FOUND'
  | 'USERNAME_TAKEN'
  | 'RATE_LIMITED'
  | (string & {});
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: ApiCode,
    public retryAfter?: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}
export interface ApiOptions {
  method?: string;
  body?: unknown;
  signal?: AbortSignal;
  /**
   * Binds a personal request to the account currently shown in the UI. The
   * server still derives the real identity from the session cookie and only
   * uses this header as a consistency check.
   */
  accountId?: string | null;
}
export type ApiRequestContext = {
  accountId: string | null;
  generation: number;
  signal: AbortSignal;
};
const TIMEOUT_MS = 90_000;
export const accountSessionEvent = 'paper-screen:recheck-session';
export async function api<T>(path: string, options: ApiOptions = {}): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, TIMEOUT_MS);
  const onAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) controller.abort();
    else options.signal.addEventListener('abort', onAbort, { once: true });
  }
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.accountId) headers['X-Expected-User-Id'] = options.accountId;
  let response: Response;
  try {
    response = await fetch(path, {
      method: options.method || 'GET',
      headers,
      credentials: 'same-origin',
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
    if (options.signal?.aborted) throw error;
    if (timedOut)
      throw new ApiError(0, '请求超时，请检查服务状态；未保存草稿会留在此浏览器。', 'TIMEOUT');
    throw new ApiError(
      0,
      '无法连接服务，请确认 start.cmd 正在运行；未保存草稿会留在此浏览器。',
      'NETWORK_ERROR',
    );
  }
  try {
    const type = response.headers.get('content-type') || '';
    if (!type.includes('application/json'))
      throw new ApiError(response.status, '服务响应异常，请确认前后端均已启动。', 'BAD_RESPONSE');
    const value = await response.json();
    if (!response.ok) {
      const retry = Number(response.headers.get('retry-after'));
      if (
        options.accountId &&
        typeof window !== 'undefined' &&
        (value.code === 'AUTH_REQUIRED' || value.code === 'ACCOUNT_CHANGED')
      ) {
        window.dispatchEvent(new CustomEvent(accountSessionEvent, { detail: options.accountId }));
      }
      throw new ApiError(
        response.status,
        value.error || '请求失败',
        typeof value.code === 'string' ? value.code : undefined,
        Number.isFinite(retry) && retry > 0 ? retry : undefined,
      );
    }
    return value as T;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (timedOut)
      throw new ApiError(0, '请求超时，请检查服务状态；未保存草稿会留在此浏览器。', 'TIMEOUT');
    throw error;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
  }
}

/** True only for a machine-readable API code. */
export function isApiCode(error: unknown, code: ApiCode): error is ApiError {
  return error instanceof ApiError && error.code === code;
}
/** Personal data lost its session; pause saving but do not show a login-form error. */
export function isAuthRequired(error: unknown): error is ApiError {
  return isApiCode(error, 'AUTH_REQUIRED');
}
/** Only a login/redemption form should turn this into a credential message. */
export function isInvalidCredentials(error: unknown): error is ApiError {
  return isApiCode(error, 'INVALID_CREDENTIALS');
}

export function getSession(signal?: AbortSignal) {
  return api<Session>('/api/auth/session', { signal });
}
export function login(body: { username: string; password: string }, signal?: AbortSignal) {
  return api<Session>('/api/auth/login', { method: 'POST', body, signal });
}
export function redeemInvite(
  body: { inviteCode: string; username: string; displayName: string; password: string },
  signal?: AbortSignal,
) {
  return api<Session>('/api/auth/redeem', { method: 'POST', body, signal });
}
export function logout(accountId: string | null, signal?: AbortSignal) {
  return api<Session>('/api/auth/logout', { method: 'POST', body: {}, accountId, signal });
}

/**
 * Tracks which account currently owns personal requests. Switching accounts
 * aborts in-flight work and changes the generation; responses from an older
 * generation must be ignored even if they still arrive.
 */
export class AccountRequestGate {
  #accountId: string | null;
  #generation = 0;
  #controller = new AbortController();
  constructor(accountId: string | null = null) {
    this.#accountId = accountId;
  }
  switchTo(accountId: string | null): number {
    if (accountId === this.#accountId && this.#generation > 0) return this.#generation;
    this.#accountId = accountId;
    this.#generation++;
    this.#controller.abort();
    this.#controller = new AbortController();
    return this.#generation;
  }
  reset(accountId: string | null = this.#accountId): number {
    this.#accountId = accountId;
    this.#generation++;
    this.#controller.abort();
    this.#controller = new AbortController();
    return this.#generation;
  }
  begin(): ApiRequestContext {
    return {
      accountId: this.#accountId,
      generation: this.#generation,
      signal: this.#controller.signal,
    };
  }
  isCurrent(generation: number, accountId: string | null = this.#accountId) {
    return generation === this.#generation && accountId === this.#accountId;
  }
  get accountId() {
    return this.#accountId;
  }
  get generation() {
    return this.#generation;
  }
}

export interface AccountScope {
  accountId: string | null;
  generation: number;
  enabled?: boolean;
}
export function useRemote<T>(
  key: string,
  fetcher: (signal: AbortSignal, context: ApiRequestContext) => Promise<T>,
  scope?: AccountScope,
) {
  const latest = useRef(fetcher);
  latest.current = fetcher;
  const gate = useRef(new AccountRequestGate(scope?.accountId ?? null));
  if (gate.current.accountId !== (scope?.accountId ?? null))
    gate.current.switchTo(scope?.accountId ?? null);
  const scopeKey = scope ? `${scope.accountId ?? ''}:${scope.generation ?? 0}` : '';
  const enabled = scope ? (scope.enabled ?? scope.accountId !== null) : true;
  const [nonce, setNonce] = useState(0);
  const [state, setState] = useState<{
    scopeKey: string;
    data: T | null;
    loading: boolean;
    error: string;
  }>({
    scopeKey,
    data: null,
    loading: enabled,
    error: '',
  });
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  useEffect(() => {
    if (!enabled) {
      setState({ scopeKey, data: null, loading: false, error: '' });
      return;
    }
    const controller = new AbortController();
    const request = gate.current.begin();
    let active = true;
    setState((previous) =>
      previous.scopeKey === scopeKey
        ? { ...previous, loading: true, error: '' }
        : { scopeKey, data: null, loading: true, error: '' },
    );
    latest
      .current(controller.signal, { ...request, signal: controller.signal })
      .then((data) => {
        if (active && gate.current.isCurrent(request.generation, request.accountId))
          setState({ scopeKey, data, loading: false, error: '' });
      })
      .catch((e) => {
        if (active && gate.current.isCurrent(request.generation, request.accountId))
          setState({ scopeKey, data: null, loading: false, error: e.message });
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [key, nonce, scopeKey, enabled]);
  const visible =
    state.scopeKey === scopeKey ? state : { scopeKey, data: null, loading: enabled, error: '' };
  return { ...visible, reload };
}
export function download(name: string, value: unknown) {
  const url = URL.createObjectURL(
    new Blob([typeof value === 'string' ? value : JSON.stringify(value, null, 2)], {
      type:
        typeof value === 'string'
          ? 'text/markdown;charset=utf-8'
          : 'application/json;charset=utf-8',
    }),
  );
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function formatDate(value: string | null | undefined) {
  return value ? new Date(value).toLocaleString('zh-CN') : '尚未提供';
}
