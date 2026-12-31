import type { HTMLAttributes, ReactNode, Ref } from 'react';
import { cx } from './cx';
import { SlideMark } from './SlideMark';

export interface SegProps<T extends string> extends Omit<
  HTMLAttributes<HTMLDivElement>,
  'onChange' | 'role'
> {
  /** 当前项的值 */
  value: T;
  /** [值, 按钮文字, 悬停说明] */
  items: readonly (readonly [T, ReactNode, string?])[];
  onPick: (value: T) => void;
  /** 整排按钮不能点（样式在 seg.css） */
  disabled?: boolean;
  /** 不写是高 32；sm 高 28 */
  size?: 'sm';
  /** 给读屏用的名字（直接写文字），或者用 labelledBy 指到页面上的一个标题 */
  label?: string;
  labelledBy?: string;
  ref?: Ref<HTMLDivElement>;
}

/* 分段选择：一排互斥的按钮（aria-pressed 表示当前项）。样式见 controls/seg.css */
export function Seg<T extends string>({
  value,
  items,
  onPick,
  disabled,
  label,
  labelledBy,
  size,
  className,
  ...rest
}: SegProps<T>) {
  return (
    <div
      role="group"
      aria-label={label}
      aria-labelledby={labelledBy}
      className={cx('ll-seg', className)}
      data-size={size}
      {...rest}
    >
      <SlideMark />
      {items.map(([v, text, title]) => (
        <button
          key={v}
          type="button"
          data-v={v}
          title={title}
          aria-pressed={value === v}
          disabled={disabled}
          onClick={() => onPick(v)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}
