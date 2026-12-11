import { emailDisabled, getEmailStatus, useRemote } from './api';
import { useAccount } from '../components/Account';

export type EmailStatusState = ReturnType<typeof useEmailStatus>;
export function useEmailStatus() {
  const account = useAccount();
  const invite = account.status === 'ready' && account.mode === 'invite';
  const status = useRemote('email-status', getEmailStatus, {
    enabled: invite,
    accountId: null,
    generation: account.generation,
  });
  return {
    ...(invite && status.data ? status.data : emailDisabled),
    loading: account.status === 'checking' || (invite && !status.data && !status.error),
    error: status.error,
    retry: status.reload,
  };
}

export type EmailIntent = 'register' | 'bind' | 'reset';
export const EMAIL_INTENTS: EmailIntent[] = ['register', 'bind', 'reset'];

/**
 * 邮件链接里的令牌只在本标签页的 sessionStorage 暂存：地址栏里的令牌立即清掉，
 * 刷新或先去登录再回来时仍能继续。按邮件类型限制暂存时间，最终有效期由服务端确认。
 */
const PENDING_KEY = 'paper-screen:email-link';
// Keep the link across account-driven remounts even if browser storage is unavailable.
let memoryLink: string | null = null;
export function savePendingLink(intent: EmailIntent, token: string) {
  memoryLink = JSON.stringify({ intent, token, at: Date.now() });
  try {
    sessionStorage.setItem(PENDING_KEY, memoryLink);
  } catch {}
}
export function readPendingLink(
  intent?: EmailIntent,
): { intent: EmailIntent; token: string } | null {
  try {
    const value = JSON.parse(memoryLink ?? sessionStorage.getItem(PENDING_KEY) ?? 'null');
    if (
      !value ||
      !EMAIL_INTENTS.includes(value.intent) ||
      typeof value.token !== 'string' ||
      !Number.isFinite(value.at) ||
      Date.now() - value.at >= (value.intent === 'reset' ? 15 : 30) * 60_000
    ) {
      clearPendingLink();
      return null;
    }
    if (intent && value.intent !== intent) return null;
    return { intent: value.intent, token: value.token };
  } catch {
    return null;
  }
}
export function clearPendingLink(expectedToken?: string) {
  if (expectedToken && readPendingLink()?.token !== expectedToken) return;
  memoryLink = null;
  try {
    sessionStorage.removeItem(PENDING_KEY);
  } catch {}
}
