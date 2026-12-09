import type { CSSProperties, HTMLAttributes, ReactNode, Ref } from 'react';
import { cx } from '../controls/cx';
import { Count } from '../controls/Title';
import { Title } from '../controls/Title';
import { LitLayers } from '../lit/LitLayers';

export interface WindowProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  /** 标题栏左边的名字（前面一个部件色的点） */
  title: ReactNode;
  /** 名字后面的计数（最淡） */
  count?: ReactNode;
  /** 部件色（任何 CSS 颜色，也可以是 var(…)）：标题前的点和窗口的光、亮边都用它 */
  hue?: string;
  /** 标题栏右边放动作的地方（一个「还原」的图标钮写 edge="end"，图形对在离窗口右边 24 的线上） */
  actions?: ReactNode;
  /** 外框（光面的底、光和抖动、亮边）由外面画：窗口自己只管里面的排法（标题栏、栏）。
      面板里的窗口要从卡片形变过来，外框由面板的外壳画，用这一种；平常（展示页）不写 */
  bare?: boolean;
  /** 窗口里的栏：左栏、主栏、右栏（Col） */
  children?: ReactNode;
}

/* 窗口：光面的框（surfaces/lit.css），里面从上到下是标题栏、栏。只管窗口里面的排法，不管窗口怎么从卡片变出来（形变、入场是用的地方的事）。
   光和抖动、盖在上面的亮边都在里面了；入场、亮一下这些状态（data-lit-in 等）由用的地方加在窗口上。
   bare：只画里面的排法（标题栏加栏），不画光面的外框：一个 <div>，高度占满外面给它的地方，外面的光面（要在里面放光和抖动 <LitLayers />、亮边 .ll-lit-line）由用的地方画。
   样式见 layout/window.css */
export function Window({
  title,
  count,
  hue,
  actions,
  bare,
  className,
  style,
  children,
  ...rest
}: WindowProps) {
  const inner = (
    <>
      <header className="ll-win-head">
        <h2 className="ll-win-title">
          <Title level="card" as="span" hue={hue}>
            {title}
          </Title>
          {count != null && <Count>{count}</Count>}
        </h2>
        {actions != null && <div className="ll-win-actions">{actions}</div>}
      </header>
      <div className="ll-win-body">{children}</div>
    </>
  );
  if (bare)
    return (
      <div className={cx('ll-win', className)} data-bare="" style={style} {...rest}>
        {inner}
      </div>
    );
  return (
    <section
      className={cx('ll-lit ll-win', className)}
      style={hue != null ? ({ '--ll-lit-hue': hue, ...style } as CSSProperties) : style}
      {...rest}
    >
      <LitLayers />
      {inner}
      <i className="ll-lit-line" aria-hidden="true" />
    </section>
  );
}

export interface ColProps extends HTMLAttributes<HTMLElement> {
  /** 哪一栏：left 左栏（宽 300，暗一档的底，右边一道细线）、main 主栏（占满剩下的）、right 右栏（宽 400，左边一道细线） */
  side: 'left' | 'main' | 'right';
  /** 栏自己的元素 */
  ref?: Ref<HTMLElement>;
}

/* 一栏：左栏、右栏都可以没有（窗口里放不放这一栏就行，主栏自己占满剩下的）。栏里依次是栏头（ColHead）和滚动区（ColScroll），各栏自己滚、互不带动 */
export function Col({ side, className, ...rest }: ColProps) {
  const Tag = side === 'main' ? 'section' : 'aside';
  return <Tag className={cx('ll-col', className)} data-side={side} {...rest} />;
}

/* 栏头：三栏的第一行都是 56 高、内容竖直居中，左右离栏边 24。只放短标题和一两个钮（会折行的标题放到栏头下面）。
   主栏的栏头盖在滚动的内容上面（内容从它下面滚过去，上边缘淡出），所以主栏的滚动区要写 underHead */
export function ColHead({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cx('ll-col-head', className)} {...rest} />;
}

/* 栏头里的一行：大小字挨着时对基线（页面标题加标签加计数）；标签自己竖直居中 */
export function HeadLine({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cx('ll-head-line', className)} {...rest} />;
}

export interface ColScrollProps extends HTMLAttributes<HTMLDivElement> {
  /** 内容从主栏的栏头下面滚过去：上面空出栏头的高度再加 8 */
  underHead?: boolean;
  /** 滚动区自己（要读、写 scrollTop 的地方用） */
  ref?: Ref<HTMLDivElement>;
}

/* 栏里的滚动区：给滚动条预留位置，出不出滚动条内容的右边缘都不动；左右的内边距是 24，右边把预留的滚动条宽度算进去，
   内容右边到栏边仍是 24。里面的行（RowList）底往外多出 10，字对在这条线上。
   上下的内边距默认 8、16，要别的值写 --ll-scroll-pt、--ll-scroll-pb */
export function ColScroll({ underHead, className, ...rest }: ColScrollProps) {
  return (
    <div
      className={cx('ll-col-scroll', className)}
      data-under-head={underHead ? '' : undefined}
      {...rest}
    />
  );
}
