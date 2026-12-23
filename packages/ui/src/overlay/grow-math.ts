import type { CSSProperties } from 'react';

/* 「长开」里不碰 DOM 的算法（grow.tsx 用；node 里能直接测）。 */

/* 头要补的位置差（头相对钮差多少，--ll-grow-dx、--ll-grow-dy）怎么取。
   版面用的单位是「1/64 个设备像素」（物理像素，不是 css 像素：缩放 125% 时一个单位是 0.0125 css 像素），位置都是这个单位的整数倍；头的位置 = 弹出框自己的位置
   （Base UI 取整到设备像素）+ 头自己的 left、top。所以：把钮和头的字的位置都换成这个单位的整数，补的差就取它们的差（整数个单位），头的字就正好落在钮的字的位置上。
   补的差若是任意小数，版面又按零的方向舍到格子里，会差零点几个单位，字就差一点点；字形是按格子画的（横向 1/4 设备像素一格，竖向一设备像素一格），
   钮的字正好落在两格的分界上时（缩放 125%、钮的 x 是 42.5，字的起点在 53.125 个设备像素上，是 1/4 格的分界），差的那一点点把头的字推到另一格，
   交接那一帧字就抖 1/4 个设备像素（实测 125% 缩放下一个周期 256 个位置里有 9 个会抖）；
   弹出框自己不写 will-change: transform（Base UI 只在缩放 150% 以上自己写）：试过在 100% 到 150% 之间让它成一层，页面级的弹出框用不着（字按格子取整以后，
   125%、110%、90% 下扫过一整个周期的位置，交接那一帧没有一个抖），放在别的元素里（container）、那个元素又落在小数设备像素上时反而会抖：弹出框成了一层，
   这一层的原点取整到整数设备像素，里面的头的字就和那个元素那一层里钮的字差了零点几个设备像素（实测交接那一帧整行字差 1 个设备像素）。
   长度写成 css 时多加（负数多减）四分之一个单位：版面把长度换成整数时往零的方向舍，不加的话浮点误差会把它舍到隔壁一格。 */
export function luCss(n: number, dpr: number): number {
  return (n + (n >= 0 ? 0.25 : -0.25)) / (64 * dpr);
}
export function offsetCss(trig: number, head: number, dpr: number): number {
  return luCss(Math.round(trig * dpr * 64) - Math.round(head * dpr * 64), dpr);
}
/** 整宽的头（headWide）在版面里不动，长开的起点（钮那么大的一块）该贴着它的哪一角：横向照对齐方式，纵向照朝向（往上开时贴下边）。
    头和钮都是 getBoundingClientRect 量的，返回那一块的左上角 */
export function wideStart(
  head: { left: number; right: number; top: number; bottom: number },
  trig: { width: number; height: number },
  align: string | undefined,
  side: string | undefined,
): { left: number; top: number } {
  const left =
    align === 'end'
      ? head.right - trig.width
      : align === 'center'
        ? (head.left + head.right - trig.width) / 2
        : head.left;
  return { left, top: side === 'top' ? head.bottom - trig.height : head.top };
}
/** 浮层用 container 放在别的元素里时，给 Positioner 的行内样式（Menu、Popover、Select 的内容用；没放在别的元素里、container 是 ref 而里面还没有元素、或自己给了 positionMethod: 'fixed' 时不加）。
    Base UI 在位置算好之前把 Positioner 写成 position: fixed、第一次算位置时也就按 fixed 算：floating-ui 对 fixed 的元素认窗口为定位的参照，
    算出来的是按页面起点的坐标；算好以后 Positioner 变成 absolute，坐标却没变，浮层在那个元素里的第一帧就是错的（实测差几百像素），
    聚焦又发生在这一帧，浏览器把页面带着滚到错的位置。一开始就写成 absolute，第一次就按那个元素算，位置一次到位。
    没给 container（Base UI 默认画在 <body> 下）时 fixed 和 absolute 算出来的坐标相同，所以不加，照 Base UI 的做法；显式把 document.body 这个元素传给 container 是会加的。 */
export function positionerInContainer(
  container: unknown,
  positionMethod?: 'absolute' | 'fixed',
): CSSProperties | undefined {
  /* container 也可以是 ref（{ current }）：要看里面此刻有没有元素 */
  const target =
    typeof container === 'object' && container !== null && 'current' in container
      ? container.current
      : container;
  return target != null && positionMethod !== 'fixed' ? { position: 'absolute' } : undefined;
}
