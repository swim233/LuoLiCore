import type { HTMLAttributes } from 'react';
import { cx } from './cx';

export interface ChevronProps extends HTMLAttributes<HTMLSpanElement> {
  /** 方向；不写时朝右，父元素 aria-expanded='true' 时转向下 */
  dir?: 'right' | 'down' | 'left' | 'up';
  /** 放在行首（start）或行尾（end）：往外挪一点，让图形（不是 12 的盒）的边对在线上 */
  edge?: 'start' | 'end';
}

/* 小箭头：12 的盒里一个 V 形，颜色跟着文字。样式见 controls/chev.css */
export function Chevron({ dir, edge, className, ...rest }: ChevronProps) {
  return (
    <span
      className={cx('ll-chev', className)}
      data-dir={dir}
      data-edge={edge}
      aria-hidden="true"
      {...rest}
    />
  );
}
