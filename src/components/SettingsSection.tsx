import type { ReactNode } from 'react';

/** 设置页的一段：左边是标题和一句说明，右边是内容。手机上改为上下排列。 */
export function SettingsSection({
  id,
  title,
  hint,
  action,
  className = '',
  children,
}: {
  id?: string;
  title: string;
  hint?: ReactNode;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section id={id} className={`set-section ${className}`}>
      <div className="set-head">
        <h2>{title}</h2>
        {hint && <p className="side-sub">{hint}</p>}
        {action}
      </div>
      <div className="set-body">{children}</div>
    </section>
  );
}

/** 一行设置：左边名称和说明，右边操作。 */
export function SettingsRow({
  title,
  hint,
  titleId,
  children,
}: {
  title: ReactNode;
  hint?: ReactNode;
  titleId?: string;
  children?: ReactNode;
}) {
  return (
    <div className="set-row">
      <span className="pref-text">
        <strong id={titleId}>{title}</strong>
        {hint && <span className="side-sub">{hint}</span>}
      </span>
      {children && <span className="set-actions">{children}</span>}
    </div>
  );
}

export function SwitchRow({
  id,
  title,
  hint,
  checked,
  disabled,
  onChange,
}: {
  id: string;
  title: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <SettingsRow title={title} hint={hint} titleId={id}>
      <button
        type="button"
        role="switch"
        className="switch"
        aria-checked={checked}
        aria-labelledby={id}
        disabled={disabled}
        onClick={() => onChange(!checked)}
      >
        <span className="switch-thumb" />
      </button>
    </SettingsRow>
  );
}
