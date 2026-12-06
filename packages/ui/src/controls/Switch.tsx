import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react';
import { cx } from './cx';

export interface SwitchProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  'onChange' | 'role' | 'children'
> {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** 轨道旁边的文字；没有文字时要自己给 aria-label */
  label?: ReactNode;
  /** 外面套一层按钮的底（顶栏的动画开关那样）；size 选 md（默认）或 lg */
  boxed?: boolean;
  size?: 'md' | 'lg';
  ref?: Ref<HTMLButtonElement>;
}

/* 开关：role="switch" 的按钮，里面是轨道和可选的文字。样式见 controls/switch.css。
   暂时不能拨又不想丢焦点时（正在保存）用 aria-disabled，不用原生的 disabled：原生 disabled 的按钮带着焦点时 Chrome 把焦点交给 body，
   存完也不会还回来。aria-disabled 为真时点击、空格不拨（仍可聚焦），样子同 disabled；读屏上可另加 aria-busy 说正在保存 */
export function Switch({
  checked,
  onChange,
  label,
  boxed,
  size,
  className,
  type = 'button',
  onClick,
  'aria-disabled': ariaDisabled,
  ...rest
}: SwitchProps) {
  const inert = ariaDisabled === true || ariaDisabled === 'true';
  return (
    <button
      type={type}
      role="switch"
      aria-checked={checked}
      aria-disabled={ariaDisabled}
      className={cx('ll-switch', className)}
      data-boxed={boxed ? '' : undefined}
      data-size={boxed ? size : undefined}
      onClick={(e) => {
        onClick?.(e);
        if (!e.defaultPrevented && !inert) onChange(!checked);
      }}
      {...rest}
    >
      <span className="ll-switch-track" aria-hidden="true" />
      {label != null && <span className="ll-switch-label">{label}</span>}
    </button>
  );
}
