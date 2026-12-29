import { useState } from 'react';
import { Button } from '../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
} from '../components/ui/dialog';

export type Conflict = {
  kind: string;
  name: string;
  current: string;
  next: string;
  dailyPending?: boolean;
  dailyPaused?: boolean;
};
export const undecided = (n: number) => '?'.repeat(n);

/** 个人记录的冲突，每页 10 处。choices 每位是 ?、0（保留现有）或 1（使用备份）。 */
export function ConflictRows({
  rows,
  choices,
  set,
  busy,
}: {
  rows: Conflict[];
  choices: string;
  set: (choices: string) => void;
  busy: boolean;
}) {
  const [page, turn] = useState(0);
  if (!rows.length) return null;
  const pending = rows.filter((row) => row.dailyPending).length;
  const remaining = choices.split('?').length - 1;
  const batchChoice = rows.map((row) => (row.dailyPending ? '0' : '1')).join('');
  return (
    <>
      <strong>
        发现 {rows.length} 处冲突 · 还有 {remaining} 处待选择
      </strong>
      {pending > 0 && (
        <p>有 {pending} 项记录的日常同步尚未完成。可先保留这些记录，继续恢复其他内容。</p>
      )}
      {rows.length > 1 && (
        <div className="data-actions">
          <Button
            type="button"
            disabled={busy}
            variant="outline"
            onClick={() => set('0'.repeat(rows.length))}
          >
            全部保留现有
          </Button>
          {pending < rows.length && (
            <Button
              type="button"
              disabled={busy}
              variant="outline"
              onClick={() => set(batchChoice)}
            >
              {pending ? '保留待同步记录，其余使用备份' : '全部使用备份'}
            </Button>
          )}
        </div>
      )}
      {rows.slice(page * 10, page * 10 + 10).map((row, j) => {
        const i = page * 10 + j;
        return (
          <fieldset key={i} className="rs-conflict" disabled={busy}>
            <legend>
              {i + 1}. {row.name} · {row.kind}
            </legend>
            {row.dailyPaused ? (
              <p>
                这部番的已看同步已暂停。请先检查授权，在番剧详情的「章节」点「同步已看进度到
                Bangumi」，完成后再恢复这一项。
              </p>
            ) : (
              row.dailyPending && <p>这部番有待完成的日常同步，暂时只能保留现有记录。</p>
            )}
            {['保留现有', '使用备份'].map((text, k) => (
              <label key={text} className="rs-choice">
                <input
                  type="radio"
                  name={'restore' + i}
                  disabled={k === 1 && row.dailyPending}
                  checked={choices[i] === String(k)}
                  onChange={() => set(choices.slice(0, i) + k + choices.slice(i + 1))}
                />
                <span>
                  <b>{text}</b>　{k ? row.next : row.current}
                </span>
              </label>
            ))}
          </fieldset>
        );
      })}
      {rows.length > 10 && (
        <div className="data-actions rs-pages">
          <Button type="button" variant="outline" disabled={!page} onClick={() => turn(page - 1)}>
            上一页
          </Button>
          <span>
            {page + 1} / {Math.ceil(rows.length / 10)}
          </span>
          <Button
            type="button"
            variant="outline"
            disabled={(page + 1) * 10 >= rows.length}
            onClick={() => turn(page + 1)}
          >
            下一页
          </Button>
        </div>
      )}
    </>
  );
}

/** 确认按钮。会覆盖现有内容时，先用站内弹窗说明后果。 */
export function ConfirmRestore({
  overwrites,
  disabled,
  busy,
  onConfirm,
}: {
  overwrites: number;
  disabled: boolean;
  busy?: boolean;
  onConfirm: () => void;
}) {
  const [asking, ask] = useState(false);
  return (
    <>
      <Button
        type="button"
        disabled={disabled || busy}
        onClick={() => (overwrites ? ask(true) : onConfirm())}
      >
        {busy ? '正在恢复…' : overwrites ? `确认恢复并覆盖 ${overwrites} 项` : '确认恢复'}
      </Button>
      <Dialog open={asking} onOpenChange={ask}>
        <DialogPortal>
          <DialogOverlay className="dialog-overlay" />
          <DialogContent className="wl-dialog">
            <header className="wl-dialog-head">
              <DialogTitle className="drawer-title wl-dialog-title">覆盖现有内容？</DialogTitle>
            </header>
            <div className="wl-dialog-body">
              <DialogDescription>
                有 {overwrites} 项会换成备份里的内容，恢复后不能撤销。被覆盖的笔记会转为私密。
              </DialogDescription>
            </div>
            <footer className="wl-dialog-actions">
              <Button type="button" variant="ghost" onClick={() => ask(false)}>
                再看看
              </Button>
              <Button
                type="button"
                onClick={() => {
                  ask(false);
                  onConfirm();
                }}
              >
                覆盖并恢复
              </Button>
            </footer>
          </DialogContent>
        </DialogPortal>
      </Dialog>
    </>
  );
}
