import { useState } from 'react';
import type { CSSProperties, HTMLAttributes } from 'react';
import { cx } from './cx';

export interface AvatarProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'children'> {
  /** 名字（群名、人名）：没有图、或图加载失败时，用它的第一个字 */
  name: string;
  /** 图的地址：有图时图铺满圆，外面一圈细线 */
  src?: string;
  /** 颜色（任何 CSS 颜色，也可以是 var(…)）：首字和圈的颜色；怎么来由用的地方定，不写是 --ll-who-0 */
  color?: string;
  /** 直径：22、28、34（默认）、80（资料卡的头部） */
  size?: 22 | 28 | 34 | 80;
  /** 不用名字的第一个字，写这几个字（比如命令行会话的 >_） */
  mark?: string;
}

/** 名字的第一个字（按字符算，不拆开代理对）；没有名字时是空串 */
export const firstChar = (name: string): string => Array.from(name.trim())[0] ?? '';

/** 图的状态：loading 还没有结果、ok 加载好了、fail 没有地址或加载失败。res 是「哪个地址得到了什么结果」：
    地址换了（和 res 里的不一样）就是又在加载，不用 effect 去重置——图加载得快，load 事件先于 effect 到时，effect 会把已经设好的 ok 又改回去 */
export type AvatarRes = { src: string; ok: boolean } | null;
export const avatarStatus = (src: string | undefined, res: AvatarRes): 'loading' | 'ok' | 'fail' =>
  !src ? 'fail' : res?.src !== src ? 'loading' : res.ok ? 'ok' : 'fail';

/** 字母、数字、符号用等宽字体，汉字用界面字体 */
export const isMono = (text: string): boolean => /^[\x21-\x7e]+$/.test(text);

/* 头像：圆的。有图时图铺满、外面一圈 .16 的线；没图或图加载失败时是名字的第一个字，加用的地方给的颜色（16% 的底、50% 的圈）。
   图还没加载完时先显示首字，加载完再换成图；挂上时图已经加载完（缓存里的、data: 地址的，load 事件在挂上之前就发过了）的，挂上就读 complete，第一次渲染之后就换成图。样式见 controls/avatar.css */
export function Avatar({ name, src, color, size, mark, className, style, ...rest }: AvatarProps) {
  const [res, setRes] = useState<AvatarRes>(null);
  const state = avatarStatus(src, res);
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
          ref={(el) => {
            if (el && el.complete && res?.src !== src) setRes({ src, ok: el.naturalWidth > 0 });
          }}
          onLoad={() => setRes({ src, ok: true })}
          onError={() => setRes({ src, ok: false })}
        />
      )}
    </span>
  );
}
