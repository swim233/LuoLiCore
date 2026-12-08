import type { ButtonHTMLAttributes, Ref } from 'react';
import { cx } from './cx';

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** 图标按钮没有文字，一定要有名字（读屏和键盘用户靠它） */
  'aria-label': string;
  /** 大小：sm 22、md 28（默认）、lg 32 */
  size?: 'sm' | 'md' | 'lg';
  /** 让图标的图形对在栏的线上：钮往外挪，start 对左边的线、end 对右边的线（栏里最左、最右的图标钮用） */
  edge?: 'start' | 'end';
  /** 按下保持的状态（写成 aria-pressed） */
  pressed?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

/* 图标按钮：方的、透明底，里面放一个图标（@luoli/ui/icons）。样式见 controls/icon-button.css */
export function IconButton({
  size,
  edge,
  pressed,
  className,
  type = 'button',
  ...rest
}: IconButtonProps) {
  return (
    <button
      type={type}
      className={cx('ll-icon-btn', className)}
      data-size={size}
      data-edge={edge}
      aria-pressed={pressed}
      {...rest}
    />
  );
}
