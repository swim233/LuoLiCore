import type { ButtonHTMLAttributes, Ref } from 'react';
import { cx } from './cx';

export type ButtonVariant = 'soft' | 'primary' | 'danger' | 'glass' | 'ghost';
export type ButtonSize = 'xs' | 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** 样子：soft（默认）、primary、danger、glass、ghost */
  variant?: ButtonVariant;
  /** 尺寸：xs、sm、md（默认）、lg */
  size?: ButtonSize;
  /** 按下保持的状态（写成 aria-pressed） */
  pressed?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

/* 按钮：渲染成 <button type="button" class="ll-btn">，样子和尺寸写成 data- 属性（不写就是 soft、md），其余属性原样传给 <button>。
   五种样子各用在哪：soft（默认）大多数按钮用；primary 给页面上主要的那一个动作；danger 给危险的动作，两步确认等待时也是它；
   glass 给浮在内容上的（带毛玻璃，如「回到最新」）；ghost 给不抢眼的、像链接的（没有底，悬停才亮）。
   样式见 controls/button.css；只靠样式也能用：<button class="ll-btn" data-variant="primary">。 */
export function Button({
  variant,
  size,
  pressed,
  className,
  type = 'button',
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={cx('ll-btn', className)}
      data-variant={variant}
      data-size={size}
      aria-pressed={pressed}
      {...rest}
    />
  );
}
