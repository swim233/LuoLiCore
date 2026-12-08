import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode } from 'react';
import { cx } from './cx';

/** 一行里放什么（两种根共用） */
export interface RowContent {
  /** 左边的图标位（会话的圆形图标） */
  lead?: ReactNode;
  /** 标题 */
  title: ReactNode;
  /** 标题下面的次要文字 */
  sub?: ReactNode;
  /** 右边的一列（竖着排、靠右）：小字用 <span className="ll-row-meta">，也可以放按钮、徽标 */
  side?: ReactNode;
  /** 两行的（默认，高 56：标题加下面一行）或一行的（高 36，只有标题：设置左栏的行、菜单的项） */
  lines?: 1 | 2;
  /** 能折行（顶对齐，任务的行）；不写是一行一行截断（会话的行） */
  wrap?: boolean;
  /** 选中（写成 aria-current）；不写就不带这个属性 */
  selected?: boolean;
  /** 主区、右列后面接的东西（要占满整行的加 className="ll-row-full"） */
  children?: ReactNode;
}
export type RowProps = RowContent &
  Omit<HTMLAttributes<HTMLDivElement>, 'title' | 'children'> & {
    /** 行尾的操作（22 高的图标钮，size="sm"；最靠右的那个写 edge="end"，图形才对在栏的线上）：平时就在，不靠悬停才出现。行里有按钮，所以只有 <div> 的 Row 有这一项，整行是按钮的 RowButton 没有 */
    actions?: ReactNode;
  };
export type RowButtonProps = RowContent &
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'title' | 'children'>;

function parts({ lead, title, sub, side, children }: RowContent, actions?: ReactNode) {
  return (
    <>
      {lead != null && <span className="ll-row-lead">{lead}</span>}
      <span className="ll-row-main">
        <span className="ll-row-title">{title}</span>
        {sub != null && <span className="ll-row-sub">{sub}</span>}
      </span>
      {side != null && <span className="ll-row-side">{side}</span>}
      {actions != null && <span className="ll-row-acts">{actions}</span>}
      {children}
    </>
  );
}

/* 列表行：根是 <div>（行里另有按钮，比如任务的行）。整行能点的用 RowButton。样式见 controls/row.css */
export function Row({
  lead,
  title,
  sub,
  side,
  lines,
  wrap,
  selected,
  actions,
  className,
  children,
  ...rest
}: RowProps) {
  return (
    <div
      className={cx('ll-row', className)}
      data-lines={lines === 1 ? 1 : undefined}
      data-wrap={wrap ? '' : undefined}
      aria-current={selected}
      {...rest}
    >
      {parts({ lead, title, sub, side, children }, actions)}
    </div>
  );
}

/* 整行能点的列表行：根是 <button type="button">（会话的行） */
export function RowButton({
  lead,
  title,
  sub,
  side,
  lines,
  wrap,
  selected,
  className,
  children,
  type = 'button',
  ...rest
}: RowButtonProps) {
  return (
    <button
      type={type}
      className={cx('ll-row', className)}
      data-lines={lines === 1 ? 1 : undefined}
      data-wrap={wrap ? '' : undefined}
      aria-current={selected}
      {...rest}
    >
      {parts({ lead, title, sub, side, children })}
    </button>
  );
}

/* 行的列表：行的字对在栏的线上、底往外多出 10（--ll-row-bleed），用的地方不用自己算。行之间隔 2 */
export function RowList({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cx('ll-row-list', className)} {...rest} />;
}
