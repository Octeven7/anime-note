import { afterEach, expect, it, vi } from 'vitest';
import { clearPendingLink, readPendingLink, savePendingLink } from './account-email';

afterEach(() => {
  clearPendingLink();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('一次提交完成时只清除自己的链接，其他账号或邮件的后续操作可以继续', () => {
  savePendingLink('register', 'first');
  savePendingLink('bind', 'second');
  clearPendingLink('first');
  expect(readPendingLink('register')).toBeNull();
  expect(readPendingLink('bind')?.token).toBe('second');
  clearPendingLink('second');
  expect(readPendingLink()).toBeNull();
});

it.each([
  ['reset', 15],
  ['bind', 30],
  ['register', 30],
] as const)('%s 链接暂存 %i 分钟，过期读取会清除暂存', (intent, minutes) => {
  const data = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    setItem: (key: string, value: string) => data.set(key, value),
    getItem: (key: string) => data.get(key),
    removeItem: (key: string) => data.delete(key),
  });
  vi.useFakeTimers();
  vi.setSystemTime(0);
  savePendingLink(intent, 'link');
  vi.setSystemTime(minutes * 60_000 - 1);
  expect(readPendingLink(intent)?.token).toBe('link');
  vi.setSystemTime(minutes * 60_000);
  expect(readPendingLink(intent)).toBeNull();
  expect(data.size).toBe(0);
});
