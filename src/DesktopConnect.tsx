import { useRef, useState, type ReactNode } from 'react';
import './desktop-connect.css';
import matcha from '../docs/brand/dango-family/svg/matcha.svg';
import momo from '../docs/brand/dango-family/svg/momo.svg';
import orange from '../docs/brand/dango-family/svg/orange.svg';
import soda from '../docs/brand/dango-family/svg/soda.svg';
import { useAccount } from './components/Account';
import { Button } from './components/ui/button';
import { api } from './lib/api';

const LENGTH = 6;

function Card({ art, title, children }: { art: string; title: string; children: ReactNode }) {
  return (
    <section className="connect-page">
      <div className="login-card connect-card">
        <div className="login-brand">
          <img src={art} alt="" width={112} height={95} />
          <h1 className="font-display">{title}</h1>
        </div>
        {children}
      </div>
    </section>
  );
}
/** 连接码失效或链接不完整：说明怎么重新开始。 */
function Restart({ title }: { title: string }) {
  return (
    <Card art={soda} title={title}>
      <p className="connect-lead">连接码 3 分钟内有效。回到团子陪看重新来一次就好：</p>
      <ol className="connect-steps">
        <li>打开电脑上的团子陪看</li>
        <li>再点一次「同步」，或在设置里点「连接主站」</li>
      </ol>
    </Card>
  );
}

/** 团子陪看客户端首次连接账号：核对账号，输入客户端上显示的 6 位数字。 */
export default function DesktopConnect({ query }: { query: string }) {
  const account = useAccount();
  const pair = new URLSearchParams(query).get('pair') || '';
  const [pin, setPin] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<'input' | 'done' | 'expired'>('input');
  const input = useRef<HTMLInputElement>(null);

  if (!/^[a-f0-9]{64}$/.test(pair)) return <Restart title="这个链接不完整" />;
  if (account.status === 'checking')
    return (
      <Card art={orange} title="连接团子陪看">
        <p className="connect-lead" role="status">
          正在检查登录状态…
        </p>
      </Card>
    );
  if (!account.canPersonal)
    return (
      <Card art={momo} title="先登录一下">
        <p className="connect-lead">登录后，团子陪看里的截图才知道要存到谁的手记里。</p>
        <a className="button button-primary" href={'#/login?desktopPair=' + pair}>
          登录并继续连接
        </a>
      </Card>
    );
  if (state === 'expired') return <Restart title="连接码过期了" />;
  if (state === 'done')
    return (
      <Card art={matcha} title="连上啦">
        <p className="connect-lead" role="status">
          回到团子陪看就行。刚才点了同步的话，会自动接着上传。
        </p>
        <p className="connect-note">这台电脑 30 天内不用再输连接码。这个页面可以关掉了。</p>
      </Card>
    );

  async function submit(code: string) {
    if (busy || code.length !== LENGTH) return;
    setBusy(true);
    setMessage('');
    try {
      await api('/api/me/desktop/approve', {
        method: 'POST',
        accountId: account.accountId,
        body: { pair, pin: code },
      });
      setState('done');
    } catch (err) {
      const text = (err as Error).message;
      if (/失效/.test(text)) return setState('expired');
      setPin('');
      setMessage(/不正确/.test(text) ? '数字对不上，看一眼客户端再输一次' : text);
      input.current?.focus();
    } finally {
      setBusy(false);
    }
  }
  const name = account.user?.displayName || '本机用户';
  return (
    <Card art={orange} title="连接团子陪看">
      <ol className="connect-steps">
        <li>
          确认存到这个账号
          <span className="connect-account">
            <i aria-hidden="true">{name.slice(0, 1)}</i>
            <strong>{name}</strong>
            {account.user?.username && <small>@{account.user.username}</small>}
          </span>
        </li>
        <li>
          找到团子陪看窗口里的 6 位数字
          <small>没看到？点一下任务栏上的团子图标</small>
        </li>
        <li>
          <label htmlFor="connect-code">填到这里</label>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submit(pin);
            }}
          >
            <span className={'connect-code' + (message ? ' is-wrong' : '')}>
              <input
                ref={input}
                id="connect-code"
                inputMode="numeric"
                autoComplete="off"
                autoFocus
                value={pin}
                aria-invalid={!!message}
                aria-describedby="connect-message"
                onChange={(e) => {
                  const next = e.target.value.replace(/\D/g, '').slice(0, LENGTH);
                  setPin(next);
                  setMessage('');
                  if (next.length === LENGTH) void submit(next);
                }}
              />
              {Array.from({ length: LENGTH }, (_, i) => (
                <b
                  key={i}
                  aria-hidden="true"
                  className={i === Math.min(pin.length, LENGTH - 1) ? 'is-next' : undefined}
                >
                  {pin[i]}
                </b>
              ))}
            </span>
            <p id="connect-message" className="connect-message" role="alert">
              {message}
            </p>
            <Button type="submit" disabled={busy || pin.length !== LENGTH}>
              {busy ? '正在连接…' : '连接这台电脑'}
            </Button>
          </form>
        </li>
      </ol>
      <p className="connect-note">
        连接后，这台电脑可以把截图和名场面描述上传成只有你能看到的草稿。30
        天有效，随时能在客户端设置里断开。
        <strong>别输入别人发给你的数字。</strong>
      </p>
    </Card>
  );
}
