import { Children } from 'react';
import type { HTMLAttributes, ReactNode } from 'react';
import { cx } from './cx';

export interface EmptyProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  /** 标题（可没有） */
  title?: ReactNode;
  /** 没有外边距和内边距 */
  flat?: boolean;
  /** 说明下面的按钮（比如 <Button size="sm">重试</Button>）：单独一行，居中。只放一个 */
  action?: ReactNode;
}

/* 空状态：居中的一块，标题、说明、可带一个按钮。children 是说明（直接写文字或写成块都行），action 在说明下面单独一行。
   有标题、没有说明（children 是 null、undefined、布尔值或空字符串）、有按钮时，根上写 data-bare：样式靠它给按钮留 12 像素的间距
   （相邻兄弟选择器看不见夹在中间的文字，没法在样式里分辨有没有行内的说明）。样式见 controls/empty.css */
export function Empty({ title, flat, action, className, children, ...rest }: EmptyProps) {
  const bare = title != null && action != null && !Children.toArray(children).some((c) => c !== '');
  return (
    <div
      className={cx('ll-empty', className)}
      data-flat={flat ? '' : undefined}
      data-bare={bare ? '' : undefined}
      {...rest}
    >
      {title != null && <b className="ll-empty-title">{title}</b>}
      {children}
      {action}
    </div>
  );
}
