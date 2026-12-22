import { Children } from 'react';
import type { HTMLAttributes, ReactNode } from 'react';
import { cx } from './cx';

export interface EmptyProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  /** 一句话（13、第二档）：读取失败写出了什么事，空的写现状（这里还没有什么） */
  title?: ReactNode;
  /** 没有外边距和内边距 */
  flat?: boolean;
  /** 下面的按钮（读取失败的「重试」：<Button size="sm">重试</Button>）：单独一行，居中。放一个；要放两个时是主要的一个加一个
      不抢眼的（ghost，如「重新加载」「复制错误信息」），自己用一个横排的盒子包起来 */
  action?: ReactNode;
}

/* 空状态、读取失败：居中的一块，竖着排——title 一句话，children 是下一步那句（12、第三档；没有 title 时 children 自己是那一句话），action 是按钮。
   读取失败：title 加 action；空的：title 加 children。样式见 controls/empty.css */
export function Empty({ title, flat, action, className, children, ...rest }: EmptyProps) {
  const hasChildren = Children.toArray(children).some((c) => c !== '');
  return (
    <div className={cx('ll-empty', className)} data-flat={flat ? '' : undefined} {...rest}>
      {title != null && <b className="ll-empty-title">{title}</b>}
      {hasChildren && (
        <div className={title != null ? 'll-empty-next' : 'll-empty-main'}>{children}</div>
      )}
      {action}
    </div>
  );
}
