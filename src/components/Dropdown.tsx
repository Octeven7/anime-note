import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Check, ChevronDown } from 'lucide-react';

export interface DropdownOption<V extends string | null> {
  value: V;
  label: string;
  /** 选项前的彩色圆点，传入现有的颜色类名，例如 status-doing。 */
  dot?: string;
  /** 危险操作（如取消收藏）：放在末尾，用虚线隔开并标红。 */
  danger?: boolean;
}

/**
 * 页面风格的下拉菜单，用来代替原生 select：原生下拉由系统绘制，
 * 方角和系统字体与页面的贴纸风格不一致。
 */
export function Dropdown<V extends string | null>({
  value,
  options,
  onChange,
  label,
  disabled,
  variant = 'field',
  align = 'left',
  triggerClassName = '',
  prefix,
}: {
  value: V;
  options: DropdownOption<V>[];
  onChange: (value: V) => void;
  /** 无障碍名称，例如「追番状态」。 */
  label: string;
  disabled?: boolean;
  /** pill：圆形贴纸按钮；field：与输入框同高的控件。 */
  variant?: 'pill' | 'field';
  align?: 'left' | 'right';
  triggerClassName?: string;
  /** 显示在按钮内、当前值之前的小标签，例如「时区」。 */
  prefix?: string;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const items = useRef<(HTMLButtonElement | null)[]>([]);
  const current = options.find((o) => o.value === value)?.label ?? String(value ?? '');

  useEffect(() => {
    if (!open) return;
    // 打开时把焦点放到当前选中的项上，长列表也会滚动到它
    items.current[
      Math.max(
        0,
        options.findIndex((o) => o.value === value),
      )
    ]?.focus();
    const close = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  function choose(next: V) {
    setOpen(false);
    trigger.current?.focus();
    if (next !== value) onChange(next);
  }
  function onMenuKey(e: KeyboardEvent) {
    const index = items.current.findIndex((el) => el === document.activeElement);
    const move = (to: number) => {
      e.preventDefault();
      items.current[(to + options.length) % options.length]?.focus();
    };
    if (e.key === 'ArrowDown') move(index + 1);
    else if (e.key === 'ArrowUp') move(index - 1);
    else if (e.key === 'Home') move(0);
    else if (e.key === 'End') move(options.length - 1);
    else if (e.key === 'Escape' || e.key === 'Tab') {
      if (e.key === 'Escape') e.preventDefault();
      setOpen(false);
      trigger.current?.focus();
    }
  }

  return (
    <div className="dropdown" ref={root}>
      <button
        ref={trigger}
        type="button"
        className={`dropdown-trigger dropdown-${variant} ${triggerClassName}`.trim()}
        aria-label={`${label}：${current}`}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        {prefix && <span className="dropdown-prefix">{prefix}</span>}
        {current}
        <ChevronDown size={15} strokeWidth={2.6} aria-hidden="true" />
      </button>
      {open && (
        <div
          className={`dropdown-popover drop-in align-${align}`}
          role="menu"
          aria-label={label}
          onKeyDown={onMenuKey}
        >
          {options.map((o, i) => (
            <button
              key={String(o.value)}
              ref={(el) => {
                items.current[i] = el;
              }}
              type="button"
              role="menuitemradio"
              aria-checked={o.value === value}
              className={`dropdown-option${o.danger ? ' is-danger' : ''}`}
              onClick={() => choose(o.value)}
            >
              {o.dot && <span className={`dropdown-dot ${o.dot}`} aria-hidden="true" />}
              {o.label}
              {o.value === value && <Check size={15} strokeWidth={3} aria-hidden="true" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** 详情页「我的进度」的追番状态菜单，末尾带「取消收藏」。 */
export function StatusMenu({
  value,
  options,
  disabled,
  onChange,
}: {
  value: string;
  options: [string, string][];
  disabled?: boolean;
  onChange: (value: string | null) => void;
}) {
  return (
    <Dropdown<string | null>
      label="追番状态"
      variant="pill"
      align="right"
      triggerClassName={`status-${value}`}
      value={value}
      disabled={disabled}
      onChange={onChange}
      options={[
        ...options.map(([v, text]) => ({ value: v, label: text, dot: `status-${v}` })),
        { value: null, label: '取消收藏', danger: true },
      ]}
    />
  );
}
