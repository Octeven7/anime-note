import { useState } from 'react';
import { useAccount } from './components/Account';
import { Dropdown } from './components/Dropdown';
import { api } from './lib/api';
import { Button } from './components/ui/button';

export function SeriesFeedback({
  id,
  guide,
  branch,
  book,
  onRefresh,
}: {
  id: string;
  guide: string;
  branch: string;
  /** 有补番指南时按版本、方案和步骤提交；没有则沿用路线名称。 */
  book?: { version: number; planId: string; steps: { id: string; title: string }[] };
  onRefresh?: () => void;
}) {
  const { accountId, canPersonal } = useAccount();
  const [body, setBody] = useState(''),
    [stepId, setStepId] = useState(''),
    [busy, setBusy] = useState(false),
    [sent, setSent] = useState(false),
    [error, setError] = useState('');
  if (!canPersonal) return <a href="#/login">登录后反馈观看顺序</a>;
  if (sent) return <p role="status">已收到「{branch}」的建议，谢谢你！</p>;
  // 指南更新后原来选的步骤可能已不存在，退回整个方案。
  const step = book?.steps.some((s) => s.id === stepId) ? stepId : '';
  return (
    <details>
      <summary>反馈观看顺序</summary>
      <form
        className="sg-feedback"
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy || !body.trim()) return;
          setBusy(true);
          setError('');
          try {
            await api('/api/me/series-feedback', {
              method: 'POST',
              body: book
                ? {
                    id,
                    key: guide,
                    version: book.version,
                    planId: book.planId,
                    ...(step && { stepId: step }),
                    body,
                  }
                : { id, key: guide, branch, body },
              accountId,
            });
            setSent(true);
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {book && (
          <Dropdown
            label="反馈针对"
            prefix="针对"
            value={step}
            options={[
              { value: '', label: '整个方案' },
              ...book.steps.map((s) => ({ value: s.id, label: s.title })),
            ]}
            onChange={setStepId}
          />
        )}
        <label>
          对「{branch}」的建议
          <textarea
            rows={3}
            required
            value={body}
            maxLength={1500}
            onChange={(e) => setBody(e.target.value)}
            placeholder="哪里需要调整？可附推荐顺序和出处，只有管理员可见。"
          />
        </label>
        {error && (
          <p role="alert">
            {error}
            {onRefresh && error.includes('刷新') && (
              <button
                type="button"
                className="link-button"
                onClick={() => {
                  setError('');
                  onRefresh();
                }}
              >
                刷新指南
              </button>
            )}
          </p>
        )}
        <Button type="submit" disabled={busy || !body.trim()}>
          提交系列反馈
        </Button>
      </form>
    </details>
  );
}
