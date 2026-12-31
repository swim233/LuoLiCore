import type { CSSProperties, HTMLAttributes } from 'react';
import { cx } from './cx';

export interface TagProps extends HTMLAttributes<HTMLSpanElement> {
  /** 色调：不写是灰的；accent、warn、ok、danger；part 的颜色由 hue 给 */
  tone?: 'accent' | 'warn' | 'ok' | 'danger' | 'part';
  /** 自己的颜色（任何 CSS 颜色，也可以是 var(…)），比如会话种类的 --ll-kind-*；写了就是 part 色调 */
  hue?: string;
  /** sm（默认）或 md */
  size?: 'sm' | 'md';
}

/* 标签：一小条不能点的字（没有悬停、按下的样子）。点得开的小条要用按钮：不抢眼的小按钮用 Button 的 ghost（xs、sm），
   点开弹出框的用 PopoverButton，比如会话头部的「N 个任务」。样式见 controls/tag.css */
export function Tag({ tone, hue, size, className, style, ...rest }: TagProps) {
  return (
    <span
      className={cx('ll-tag', className)}
      data-tone={hue != null ? 'part' : tone}
      data-size={size}
      style={hue != null ? ({ '--ll-tag-c': hue, ...style } as CSSProperties) : style}
      {...rest}
    />
  );
}

export type CodeProps = HTMLAttributes<HTMLSpanElement>;

/* 代码标签：等宽、凹下去的面加细线，放工具名、参数名。样式见 controls/tag.css */
export function Code({ className, ...rest }: CodeProps) {
  return <span className={cx('ll-code', className)} {...rest} />;
}
