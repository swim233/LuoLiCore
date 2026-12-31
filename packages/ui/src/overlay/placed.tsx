import type { ComponentProps, CSSProperties } from 'react';

/* Base UI 用 transform: translate(x, y) 摆浮层（坐标已经取整到设备像素，150% 以上还写 will-change）。这里换成 left、top：
   停着的浮层里字的上级不留这两样，字才和页面上别处一样清晰。
   宽度跟着写死成「内容多宽就多宽，不超过容器」：left 不是 0 时浏览器算宽度会少掉左边那一截，原来是从 0 算的 */
const MOVE = /^translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)$/;
export function placedStyle(style: CSSProperties = {}): CSSProperties {
  const { transform, ...rest } = style;
  const box = { ...rest, willChange: undefined, width: 'max-content', maxWidth: '100%' };
  if (!transform) return box;
  const m = MOVE.exec(transform);
  /* 认不出的写法照原样留着：字虚一点，好过位置丢了 */
  return m ? { ...box, left: Number(m[1]), top: Number(m[2]) } : { ...box, transform };
}

/** 给各个 Positioner 的 render */
export const renderPlaced = ({ style, ...rest }: ComponentProps<'div'>) => (
  <div {...rest} style={placedStyle(style)} />
);

/** 浮层用 container 放在别的元素里时，给 Positioner 的行内样式。
    Base UI 在位置算好之前把 Positioner 写成 position: fixed，第一次就按窗口的坐标算，算好才变成 absolute，坐标却没变：
    浮层在那个元素里的第一帧是错的（差几百像素），聚焦又发生在这一帧，浏览器会把页面滚到错的位置。一开始就写成 absolute，第一次就对。
    没给 container（画在 <body> 下）时两种坐标相同，不加；container 是 ref 时看里面此刻有没有元素 */
export function positionerInContainer(
  container: unknown,
  positionMethod?: 'absolute' | 'fixed',
): CSSProperties | undefined {
  const target =
    typeof container === 'object' && container !== null && 'current' in container
      ? container.current
      : container;
  return target != null && positionMethod !== 'fixed' ? { position: 'absolute' } : undefined;
}
