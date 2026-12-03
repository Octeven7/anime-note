import { useState, type FormEvent } from 'react';
import { useAccount, usePersonalScope } from './components/Account';
import { Button } from './components/ui/button';
import { ErrorNotice } from './components/common';
import { api, formatDate, useRemote } from './lib/api';

const path = '/api/me/admin/invites';
const labels = { active: '可使用', expired: '已过期', used: '已使用', revoked: '已撤销' };
type Invite = { id: string; createdAt: string; expiresAt: string; status: keyof typeof labels };
type InvitePage = { items: Invite[]; page: number; hasNext: boolean };
type IssuedInvite = { id: string; code: string; expiresAt: string };

export function AdminInvites() {
  const account = useAccount();
  const scope = usePersonalScope();
  const allowed = account.mode === 'invite' && account.user?.role === 'admin';
  const [page, setPage] = useState(1);
  const [days, setDays] = useState('7');
  const [issued, setIssued] = useState<IssuedInvite | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [revokeId, setRevokeId] = useState<string | null>(null);
  const invites = useRemote<InvitePage>(
    String(page),
    (signal, ctx) => api(`${path}?page=${page}`, { signal, accountId: ctx.accountId }),
    { ...scope, enabled: scope.enabled && allowed },
  );
  const inviteText = issued
    ? `邀请你试用团子手记。打开 ${window.location.origin}/#/login，选择「用邀请码注册」。\n邀请码：${issued.code}\n有效至 ${formatDate(issued.expiresAt)}，可使用一次。`
    : '';

  async function mutate(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await work();
      invites.reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function issue(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void mutate(async () => {
      const result = await api<IssuedInvite>(path, {
        method: 'POST',
        accountId: account.accountId,
        body: { days: Number(days) },
      });
      setIssued(result);
      setPage(1);
    });
  }

  function revoke(id: string) {
    void mutate(async () => {
      await api(`${path}/${id}`, { method: 'DELETE', accountId: account.accountId, body: {} });
      if (issued?.id === id) setIssued(null);
      setRevokeId(null);
      setNotice('邀请码已撤销。');
    });
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(inviteText);
      setNotice('已复制邀请文案，可以私发给受邀者。');
    } catch {
      setNotice('自动复制失败，可以选中下方文案手动复制。');
    }
  }

  if (!allowed)
    return (
      <section className="data-page">
        <h1 className="page-title font-display">邀请码管理</h1>
        <p>{account.status === 'checking' ? '正在检查会话…' : '请用邀请制站点的管理员账号登录。'}</p>
      </section>
    );
  return (
    <section className="data-page">
      <h1 className="page-title font-display">邀请码管理</h1>
      <a className="link-button" href="#/settings">
        返回数据页
      </a>
      <section className="card data-section">
        <h2 className="section-heading">签发邀请码</h2>
        <form className="bangumi-import-form" onSubmit={issue}>
          <label className="login-field">
            有效天数
            <input
              type="number"
              min={1}
              max={365}
              step={1}
              value={days}
              required
              disabled={busy}
              onChange={(e) => setDays(e.target.value)}
            />
          </label>
          <Button type="submit" disabled={busy}>
            签发一个邀请码
          </Button>
        </form>
        {issued && (
          <div className="backup-status">
            <div>
              <p>新邀请码仅在本次签发后显示。复制后请私发给受邀者。</p>
              <label className="login-field">
                可转发的邀请文案
                <textarea rows={4} value={inviteText} readOnly onFocus={(e) => e.target.select()} />
              </label>
              <div className="data-actions">
                <Button type="button" variant="outline" onClick={() => void copy()}>
                  复制邀请文案
                </Button>
                <Button type="button" variant="ghost" onClick={() => setIssued(null)}>
                  收起文案
                </Button>
              </div>
            </div>
          </div>
        )}
        {notice && <p role="status">{notice}</p>}
        {error && <ErrorNotice message={error} />}
      </section>
      <section className="card data-section">
        <h2 className="section-heading">已签发的邀请码</h2>
        {invites.error && <ErrorNotice message={invites.error} retry={invites.reload} />}
        {!invites.data && invites.loading && <p role="status">正在读取邀请码…</p>}
        {invites.data && !invites.data.items.length && <p>当前页没有邀请码。</p>}
        {invites.data?.items.map((item) => (
          <div className="bangumi-import-row" key={item.id}>
            <div className="side-row">
              <strong>{labels[item.status]}</strong>
              <span className="side-sub">
                签发于 {formatDate(item.createdAt)} · 有效至 {formatDate(item.expiresAt)}
              </span>
            </div>
            {item.status === 'active' &&
              (revokeId === item.id ? (
                <div className="data-actions">
                  <span>撤销后，这个邀请码将立即失效。</span>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => revoke(item.id)}
                  >
                    确认撤销
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => setRevokeId(null)}
                  >
                    取消
                  </Button>
                </div>
              ) : (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setRevokeId(item.id)}
                >
                  撤销该邀请码
                </Button>
              ))}
          </div>
        ))}
        {(page > 1 || invites.data?.hasNext) && (
          <div className="data-actions">
            <Button
              type="button"
              variant="outline"
              disabled={page === 1 || invites.loading}
              onClick={() => setPage(page - 1)}
            >
              上一页
            </Button>
            <span>第 {page} 页</span>
            <Button
              type="button"
              variant="outline"
              disabled={!invites.data?.hasNext || invites.loading}
              onClick={() => setPage(page + 1)}
            >
              下一页
            </Button>
          </div>
        )}
      </section>
    </section>
  );
}
