import { useState } from 'react';
import { ConfirmRestore, ConflictRows, undecided, type Conflict } from './backup/ConflictRows';

export type Plan = {
  token: string;
  message: string;
  notes: number;
  inserted: Record<string, number>;
  sync: string[];
  localOnly?: boolean;
  conflicts: Conflict[];
};
/** 恢复只写站内。之后的日常勾选仍按用户的同步设置进行。 */
export const localOnlyText =
  '本次恢复只写入团子手记，不向 Bangumi 同步。日常同步设置保持不变。开启已看同步后，再勾选某一话时，之前已看的同类章节也会一起同步。';

/** 旧版备份（不含片单）的核对与确认。 */
export function RestoreReview({
  plan,
  busy,
  confirm,
}: {
  plan: Plan;
  busy: boolean;
  confirm: (choices: string) => void;
}) {
  const safe = plan.localOnly === true && plan.sync.length === 0;
  const [choices, set] = useState(() => undecided(plan.conflicts.length));
  return (
    <div className="rs-review">
      <ConflictRows rows={plan.conflicts} choices={choices} set={set} busy={busy} />
      <p>{safe ? localOnlyText : '当前服务暂不支持仅站内恢复，请更新服务后重新预检。'}</p>
      <ConfirmRestore
        overwrites={choices.split('1').length - 1}
        disabled={!safe || busy || choices.includes('?')}
        onConfirm={() => confirm(choices)}
      />
    </div>
  );
}
