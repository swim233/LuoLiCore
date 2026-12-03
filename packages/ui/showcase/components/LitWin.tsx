import { useState } from 'react';
import type { CSSProperties, HTMLAttributes, ReactNode, Ref } from 'react';
import { LitLayers } from '../../src/lit';
import { FALLBACK_HUE } from '../lib/stage-lit';

/* 展示页里的一扇光面窗口：库的 .ll-lit 加两层（LitLayers）加盖在上面的细线（.ll-lit-line）。
   「在窗口里」「星尘」页舞台里的窗口、窗格和长列表的窗口、「全部状态」里的窗口、首页的几处都用它，不各抄一遍。
   - 颜色、圆心、光的大小（scale）、亮度（bright）走属性，写在窗口上的 --ll-lit-*；
   - hover：鼠标（触屏的点按不算）移进来入场（data-lit-in：光涨开、细线换成这种颜色），移出退场，关动画时直接到位（库的 still.css）；
   - 圆角、底、外阴影用光面的（圆角 26）；窗口要有高度和版面由用的地方的类写（类名排在后面，不在层里，盖得过库的）。 */
export function LitWin({
  hue = FALLBACK_HUE,
  x = '0%',
  y = '0%',
  scale,
  bright,
  hover = true,
  className = '',
  style,
  children,
  ref,
  ...rest
}: {
  hue?: string;
  x?: string;
  y?: string;
  scale?: number;
  bright?: number;
  hover?: boolean;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
  ref?: Ref<HTMLDivElement>;
} & Omit<HTMLAttributes<HTMLDivElement>, 'className' | 'style' | 'children'>) {
  const [entered, setEntered] = useState(false);
  return (
    <div
      {...rest}
      ref={ref}
      className={`ll-lit sc-litwin ${className}`}
      style={
        {
          '--ll-lit-hue': hue,
          '--ll-lit-x': x,
          '--ll-lit-y': y,
          '--ll-lit-scale': scale,
          '--ll-lit-bright': bright,
          ...style,
        } as CSSProperties
      }
      data-lit-in={hover && entered ? '' : undefined}
      onPointerEnter={(e) => {
        if (hover && e.pointerType === 'mouse') setEntered(true);
      }}
      onPointerLeave={(e) => {
        if (hover && e.pointerType === 'mouse') setEntered(false);
      }}
    >
      <LitLayers />
      {children}
      <i className="ll-lit-line" aria-hidden="true" />
    </div>
  );
}

/** 标题前面那颗部件色的点（取窗口上的 --ll-lit-hue） */
export function LitDot() {
  return <i className="sc-lit-dot" aria-hidden="true" />;
}
