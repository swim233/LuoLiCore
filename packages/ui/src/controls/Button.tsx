import type { ButtonHTMLAttributes, Ref } from 'react';
import { cx } from './cx';

export type ButtonVariant = 'soft' | 'primary' | 'danger' | 'glass' | 'ghost' | 'link';
export type ButtonSize = 'xs' | 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** 样子：soft（默认）、primary、danger、glass、ghost、link */
  variant?: ButtonVariant;
  /** danger：红字，给不抢眼的危险操作（soft、ghost、link 用） */
  tone?: 'danger';
  /** 尺寸：xs、sm、md（默认）、lg */
  size?: ButtonSize;
  /** 按下保持的状态（写成 aria-pressed） */
  pressed?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

/* 按钮：渲染成 <button type="button" class="ll-btn">，样子和尺寸写成 data- 属性（不写就是 soft、md），其余属性原样传给 <button>。
   六种样子各用在哪：soft（默认）大多数按钮用；primary 给页面上主要的那一个动作；danger 给确认框里真的要做危险的事的那一个；
   glass 给浮在内容上的（如「到底部」的钮，它的悬停说明是「回到最新」）；ghost 给不抢眼的（没有底，悬停才亮）；link 给一行字末尾的「撤销」「前往设置」这种。
   暂时不能点又不想丢焦点时（正在保存）用 aria-disabled，不用原生的 disabled：原生 disabled 的按钮带着焦点时 Chrome 把焦点交给 body，
   存完也不会还回来。aria-disabled 为真时点击、回车、空格都不触发 onClick（仍可聚焦），样子同 disabled。
   样式见 controls/button.css；只靠样式也能用：<button class="ll-btn" data-variant="primary">。 */
export function Button({
  variant,
  tone,
  size,
  pressed,
  className,
  type = 'button',
  onClick,
  ...rest
}: ButtonProps) {
  const inert = rest['aria-disabled'] === true || rest['aria-disabled'] === 'true';
  return (
    <button
      type={type}
      className={cx('ll-btn', className)}
      data-variant={variant}
      data-tone={tone}
      data-size={size}
      aria-pressed={pressed}
      onClick={
        inert
          ? (e) => {
              // 不触发 onClick；也挡掉表单里的提交
              e.preventDefault();
            }
          : onClick
      }
      {...rest}
    />
  );
}
