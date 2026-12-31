import type { HTMLAttributes } from 'react';
import { cx } from './cx';

export type DotTone = 'accent' | 'warn' | 'danger' | 'ok';

export interface DotProps extends HTMLAttributes<HTMLSpanElement> {
  /** 色调：不写是灰；accent 是正在进行 */
  tone?: DotTone;
}

/* 状态点：7px 的圆点，只是装饰；意思要在旁边用文字写出来。样式见 controls/dot.css */
export function Dot({ tone, className, ...rest }: DotProps) {
  return <span className={cx('ll-dot', className)} data-tone={tone} aria-hidden="true" {...rest} />;
}
