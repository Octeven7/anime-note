import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  accountSessionEvent,
  getSession,
  type Session,
  type User,
  type AccountScope,
} from '../lib/api';

/**
 * 当前账号。本机模式下 accountId 为 null（个人请求不带账号头）；
 * 邀请模式下为登录用户的 id，未登录则为 null 且 canPersonal 为 false。
 */
export interface AccountState {
  status: 'checking' | 'ready' | 'error';
  error: string;
  mode: Session['mode'];
  user: User | null;
  accountId: string | null;
  generation: number;
  /** 能否读写个人记录：本机模式总是可以，邀请模式需要登录。 */
  canPersonal: boolean;
  refresh: () => void;
  /** 登录、兑换或退出后用新会话替换当前状态。 */
  apply: (session: Session) => void;
}

const fallback: AccountState = {
  status: 'ready',
  error: '',
  mode: 'local',
  user: null,
  accountId: null,
  generation: 0,
  canPersonal: true,
  refresh: () => {},
  apply: () => {},
};
const AccountContext = createContext<AccountState>(fallback);

export function AccountProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [status, setStatus] = useState<AccountState['status']>('checking');
  const [error, setError] = useState('');
  const [generation, setGeneration] = useState(0);
  const lastId = useRef<string | null | undefined>(undefined);
  const pending = useRef<AbortController | null>(null);

  const apply = useCallback((next: Session) => {
    pending.current?.abort();
    pending.current = null;
    const id = next.mode === 'invite' ? (next.user?.id ?? null) : 'local';
    if (lastId.current !== id) {
      // The initial view already uses local mode, with personal requests paused.
      const needsReset = lastId.current !== undefined || next.mode === 'invite';
      lastId.current = id;
      if (needsReset) setGeneration((n) => n + 1);
    }
    setSession(next);
    setStatus('ready');
    setError('');
  }, []);

  const refresh = useCallback(() => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    getSession(controller.signal)
      .then((next) => {
        if (pending.current === controller) apply(next);
      })
      .catch((e: Error) => {
        if (controller.signal.aborted || pending.current !== controller) return;
        setStatus((s) => (s === 'ready' ? s : 'error'));
        setError(e.message);
      });
  }, [apply]);

  useEffect(() => {
    refresh();
    // 回到页面时复查会话，以发现其他标签页的登录、退出或切换账号。
    const onFocus = () => refresh();
    const onSessionChange = (event: Event) => {
      if ((event as CustomEvent<string>).detail === lastId.current) refresh();
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener(accountSessionEvent, onSessionChange);
    return () => {
      pending.current?.abort();
      pending.current = null;
      window.removeEventListener('focus', onFocus);
      window.removeEventListener(accountSessionEvent, onSessionChange);
    };
  }, [refresh]);

  const value = useMemo<AccountState>(() => {
    const mode = session?.mode ?? 'local';
    const user = session?.user ?? null;
    return {
      status,
      error,
      mode,
      user,
      accountId: mode === 'invite' ? (user?.id ?? null) : null,
      generation,
      canPersonal: status === 'ready' && (mode === 'local' || !!user),
      refresh,
      apply,
    };
  }, [session, status, error, generation, refresh, apply]);

  return <AccountContext.Provider value={value}>{children}</AccountContext.Provider>;
}

export function useAccount() {
  return useContext(AccountContext);
}

/** useRemote 的账号范围：切换账号时丢弃旧数据，未登录时不发个人请求。 */
export function usePersonalScope(): AccountScope {
  const account = useAccount();
  return {
    accountId: account.accountId,
    generation: account.generation,
    enabled: account.canPersonal,
  };
}
