import type { HTMLAttributes } from 'react';
import { cx } from './cx';

export type DotTone =
  | 'accent'
  | 'warn'
  | 'danger'
  | 'ok'
  /* 面板的状态表（src/web/model/status.ts）还在用的几个旧名：state、star 同 accent，warning 同 warn，quote、tool 同默认的灰 */
  | 'state'
  | 'star'
  | 'warning'
  | 'quote'
  | 'tool';

export interface DotProps extends HTMLAttributes<HTMLSpanElement> {
  /** 色调：不写是灰；accent 是正在进行 */
  tone?: DotTone;
}

/* 状态点：7px 的圆点，只是装饰；意思要在旁边用文字写出来。样式见 controls/dot.css */
export function Dot({ tone, className, ...rest }: DotProps) {
  return <span className={cx('ll-dot', className)} data-tone={tone} aria-hidden="true" {...rest} />;
}
