import type { CSSProperties, HTMLAttributes, ReactNode } from 'react';
import { cx } from '../controls/cx';

export interface KvProps extends HTMLAttributes<HTMLDListElement> {
  /** 名称一列的宽（任何 CSS 长度）；不写是 88 */
  labelWidth?: string | number;
}

/* 名称和值：详情里成组出现的「名称 — 值」。名称 12 最淡、定宽（值的左边缘对齐），值 13 第一档、能换行，行距 6，名称和值对基线。样式见 layout/kv.css */
export function Kv({ labelWidth, className, style, ...rest }: KvProps) {
  return (
    <dl
      className={cx('ll-kv', className)}
      style={
        labelWidth !== undefined
          ? ({
              '--ll-kv-w': typeof labelWidth === 'number' ? `${labelWidth}px` : labelWidth,
              ...style,
            } as CSSProperties)
          : style
      }
      {...rest}
    />
  );
}

export interface KvItemProps {
  /** 名称 */
  label: ReactNode;
  /** 值用等宽字（12）：编号、环境变量、地址 */
  mono?: boolean;
  /** 值 */
  children?: ReactNode;
}

/* 一对名称和值（<dt>、<dd> 直接排在 Kv 的网格里） */
export function KvItem({ label, mono, children }: KvItemProps) {
  return (
    <>
      <dt>{label}</dt>
      <dd data-mono={mono ? '' : undefined}>{children}</dd>
    </>
  );
}
