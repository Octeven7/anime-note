import { useEffect, useState } from 'react';
import { emailDisabled, getEmailStatus, type EmailStatus } from './api';
import { useAccount } from '../components/Account';

// 开关在一次页面会话内基本不变，多个组件共用同一次请求。失败时按关闭处理，下次挂载再试。
let cached: Promise<EmailStatus> | null = null;
function loadStatus() {
  cached ??= getEmailStatus().catch(() => {
    cached = null;
    return emailDisabled;
  });
  return cached;
}

/** 邀请部署下读取邮箱功能开关；本机模式和读取失败时全部视为关闭。 */
export function useEmailStatus(): EmailStatus & { loading: boolean } {
  const account = useAccount();
  const invite = account.status === 'ready' && account.mode === 'invite';
  const [state, setState] = useState<{ status: EmailStatus; loading: boolean }>({
    status: emailDisabled,
    loading: invite,
  });
  useEffect(() => {
    if (!invite) {
      setState({ status: emailDisabled, loading: false });
      return;
    }
    let live = true;
    void loadStatus().then((status) => live && setState({ status, loading: false }));
    return () => {
      live = false;
    };
  }, [invite]);
  return { ...state.status, loading: state.loading };
}

export type EmailIntent = 'register' | 'bind' | 'reset';
export const EMAIL_INTENTS: EmailIntent[] = ['register', 'bind', 'reset'];

/**
 * 邮件链接里的令牌只在本标签页的 sessionStorage 暂存：地址栏里的令牌立即清掉，
 * 刷新或先去登录再回来时仍能继续。有效期按最长的 30 分钟截断，完成或失效后删除。
 */
const PENDING_KEY = 'paper-screen:email-link';
const PENDING_MS = 30 * 60 * 1000;
export function savePendingLink(intent: EmailIntent, token: string) {
  try {
    sessionStorage.setItem(PENDING_KEY, JSON.stringify({ intent, token, at: Date.now() }));
  } catch {}
}
export function readPendingLink(
  intent?: EmailIntent,
): { intent: EmailIntent; token: string } | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(PENDING_KEY) || 'null');
    if (
      !value ||
      !EMAIL_INTENTS.includes(value.intent) ||
      typeof value.token !== 'string' ||
      Date.now() - value.at > PENDING_MS ||
      (intent && value.intent !== intent)
    )
      return null;
    return { intent: value.intent, token: value.token };
  } catch {
    return null;
  }
}
export function clearPendingLink() {
  try {
    sessionStorage.removeItem(PENDING_KEY);
  } catch {}
}
