import { useEffect, useState } from 'react';
import type { CSSProperties, HTMLAttributes } from 'react';
import { cx } from './cx';

export interface AvatarProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'children'> {
  /** 名字（群名、人名）：没有图、或图加载失败时，用它的第一个字 */
  name: string;
  /** 图的地址：有图时图铺满圆，外面一圈细线 */
  src?: string;
  /** 颜色（任何 CSS 颜色，也可以是 var(…)）：首字和圈的颜色；怎么来由用的地方定，不写是 --ll-who-0 */
  color?: string;
  /** 直径：22、28、34（默认） */
  size?: 22 | 28 | 34;
  /** 不用名字的第一个字，写这几个字（比如命令行会话的 >_） */
  mark?: string;
}

/** 名字的第一个字（按字符算，不拆开代理对）；没有名字时是空串 */
export const firstChar = (name: string): string => Array.from(name.trim())[0] ?? '';

/** 字母、数字、符号用等宽字体，汉字用界面字体 */
export const isMono = (text: string): boolean => /^[\x21-\x7e]+$/.test(text);

/* 头像：圆的。有图时图铺满、外面一圈 .16 的线；没图或图加载失败时是名字的第一个字，加用的地方给的颜色（16% 的底、50% 的圈）。
   图还没加载完时先显示首字，加载完再换成图。样式见 controls/avatar.css */
export function Avatar({ name, src, color, size, mark, className, style, ...rest }: AvatarProps) {
  const [state, setState] = useState<'loading' | 'ok' | 'fail'>(src ? 'loading' : 'fail');
  useEffect(() => setState(src ? 'loading' : 'fail'), [src]);
  const text = mark ?? firstChar(name);
  const img = src && state !== 'fail';
  return (
    <span
      className={cx('ll-avatar', className)}
      data-size={size}
      data-img={state === 'ok' ? '' : undefined}
      style={color != null ? ({ '--ll-av-c': color, ...style } as CSSProperties) : style}
      {...rest}
    >
      <span className="ll-avatar-text" data-mono={isMono(text) ? '' : undefined} aria-hidden="true">
        {text}
      </span>
      {img && (
        <img
          className="ll-avatar-img"
          src={src}
          alt=""
          onLoad={() => setState('ok')}
          onError={() => setState('fail')}
        />
      )}
    </span>
  );
}
