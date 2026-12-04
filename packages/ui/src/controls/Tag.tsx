import type { HTMLAttributes } from 'react';
import { cx } from './cx';

export interface TagProps extends HTMLAttributes<HTMLSpanElement> {
  /** outline（默认，一圈细线）或 soft（半透明底） */
  variant?: 'outline' | 'soft';
  /** 色调：默认、accent、star */
  tone?: 'accent' | 'star';
  /** sm（默认）或 md */
  size?: 'sm' | 'md';
}

/* 标签：一小条不能点的字（没有悬停、按下的样子）。点得开的小条要用按钮：不抢眼的小按钮用 Button 的 ghost（xs、sm），
   点开弹出框的用 PopoverButton，比如会话头部的「N 个任务」。样式见 controls/tag.css */
export function Tag({ variant, tone, size, className, ...rest }: TagProps) {
  return (
    <span
      className={cx('ll-tag', className)}
      data-variant={variant}
      data-tone={tone}
      data-size={size}
      {...rest}
    />
  );
}
