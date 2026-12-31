import type { HTMLAttributes } from 'react';
import { cx } from './cx';

export interface SpinnerProps extends HTMLAttributes<HTMLSpanElement> {
  /** 色调：不写跟着文字；accent、dim */
  tone?: 'accent' | 'dim';
}

/* 正在进行：三个点轮流亮。动画关掉时停着不动。样式见 controls/spin.css */
export function Spinner({ tone, className, ...rest }: SpinnerProps) {
  return (
    <span className={cx('ll-spin', className)} data-tone={tone} aria-hidden="true" {...rest}>
      <i />
      <i />
      <i />
    </span>
  );
}
