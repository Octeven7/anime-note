import { useState, useEffect } from 'react';
import { api, useRemote } from './lib/api';
import { usePersonalScope } from './components/Account';
import { Button } from './components/ui/button';

export type Plan = {
  token: string;
  message: string;
  notes: number;
  inserted: Record<string, number>;
  sync: string[];
  conflicts: Array<{ kind: string; name: string; current: string; next: string }>;
};

export function RestoreReview({
  plan,
  busy,
  confirm,
}: {
  plan: Plan;
  busy: boolean;
  confirm: (choices: string) => void;
}) {
  const rows = plan.conflicts;
  const [choices, set] = useState(() => '?'.repeat(rows.length)),
    [page, turn] = useState(0);
  const remaining = choices.split('?').length - 1;
  const count = choices.split('1').length - 1;
  return (
    <div style={{ display: 'grid', gap: 12, minWidth: 0, width: '100%' }}>
      {rows.length > 0 && (
        <>
          <strong>
            发现 {rows.length} 处冲突 · 还有 {remaining} 处待选择
          </strong>
          {rows.length > 1 && (
            <div className="data-actions">
              <Button
                disabled={busy}
                variant="outline"
                onClick={() => set('0'.repeat(rows.length))}
              >
                全部保留现有
              </Button>
              <Button
                disabled={busy}
                variant="outline"
                onClick={() => set('1'.repeat(rows.length))}
              >
                全部使用备份
              </Button>
            </div>
          )}
          {rows.slice(page * 10, page * 10 + 10).map((row, j) => {
            const i = page * 10 + j;
            return (
              <fieldset
                key={i}
                disabled={busy}
                style={{
                  minWidth: 0,
                  overflowWrap: 'anywhere',
                  padding: 12,
                  borderRadius: 12,
                  border: '1px solid rgb(var(--muted)/.35)',
                }}
              >
                <legend>
                  {i + 1}. {row.name} · {row.kind}
                </legend>
                {['保留现有', '使用备份'].map((text, k) => (
                  <label key={text} style={{ display: 'block', padding: 6, cursor: 'pointer' }}>
                    <input
                      type="radio"
                      name={'restore' + i}
                      checked={choices[i] === String(k)}
                      onChange={() => set(choices.slice(0, i) + k + choices.slice(i + 1))}
                    />{' '}
                    <b>{text}</b>　{k ? row.next : row.current}
                  </label>
                ))}
              </fieldset>
            );
          })}
          {rows.length > 10 && (
            <div className="data-actions">
              <Button variant="outline" disabled={!page} onClick={() => turn(page - 1)}>
                上一页
              </Button>
              {page + 1} / {Math.ceil(rows.length / 10)}
              <Button
                variant="outline"
                disabled={(page + 1) * 10 >= rows.length}
                onClick={() => turn(page + 1)}
              >
                下一页
              </Button>
            </div>
          )}
        </>
      )}
      <p>
        {plan.sync.length
          ? '将按当前设置向 Bangumi 同步并核对' +
            plan.sync.join('、') +
            '。保留现有的冲突项不参与同步。'
          : '未开启 Bangumi 自动同步。'}
        不会上传笔记正文或总评文字。
      </p>
      <Button
        disabled={busy || remaining > 0}
        onClick={() => {
          if (!count || window.confirm('确认用备份覆盖 ' + count + ' 项？被覆盖的笔记将转为私密。'))
            confirm(choices);
        }}
      >
        {count ? '确认恢复并覆盖 ' + count + ' 项' : '确认恢复'}
      </Button>
    </div>
  );
}

type Report = {
  batch: string;
  total: number;
  pending: number;
  confirmed: number;
  errors: { name: string; result: string }[];
};
export function RestoreSync({ revision }: { revision: number }) {
  const scope = usePersonalScope();
  const [retrying, lock] = useState(false),
    [failure, show] = useState('');
  async function retry(batch: string) {
    lock(true);
    show('');
    try {
      await api('/api/me/backup/sync', {
        method: 'POST',
        accountId: scope.accountId,
        body: { batch },
      });
      reload();
    } catch (e) {
      show((e as Error).message);
    } finally {
      lock(false);
    }
  }
  const { data, error, reload } = useRemote<Report>(
    String(revision),
    (signal, ctx) => api('/api/me/backup/sync', { signal, accountId: ctx.accountId }),
    scope,
  );
  useEffect(() => {
    if (!data?.pending && !error) return;
    const timer = setInterval(reload, error ? 15000 : 4000);
    return () => clearInterval(timer);
  }, [data?.pending, error, reload]);
  if (error)
    return (
      <p>
        暂时无法核对备份同步结果。<button onClick={reload}>重试</button>
      </p>
    );
  if (!data?.total) return null;
  const failed = data.total - data.pending - data.confirmed;
  return (
    <div role="status">
      <strong>最近一次备份同步 · Bangumi</strong>
      <progress aria-label="备份同步核对进度" max={data.total} value={data.total - data.pending} />
      <p>
        已确认 {data.confirmed} / {data.total} 部 · 待核对 {data.pending} · 未确认 {failed}
      </p>
      {data.errors.map((x, i) => (
        <p key={i}>
          {x.name} · {x.result}
        </p>
      ))}
      {failed > 0 && (
        <>
          <p>站内数据已保存。请检查绑定与同步设置。{failed > 20 ? '仅列出前 20 条异常。' : ''}</p>
          <Button
            variant="outline"
            disabled={retrying || !!data.pending}
            onClick={() => void retry(data.batch)}
          >
            重试未确认项
          </Button>{' '}
          {failure}
        </>
      )}
    </div>
  );
}
