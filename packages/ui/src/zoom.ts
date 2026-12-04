/* 放在 CSS zoom 里的元素：量出来的像素和写回去的像素差一个缩放的倍数（纯函数，不碰 DOM，node 里能 import；库里自己用，没有单独的入口）。
   getBoundingClientRect、鼠标事件的 clientX/clientY、滚轮事件的 deltaY（像素）是视口里的像素；
   元素的 offsetWidth、clientHeight、scrollTop、ResizeObserver 的 borderBoxSize、getComputedStyle 里的长度，和写进 style 的 px，是元素自己的 css 像素。
   元素自己和所有祖先的 zoom 连乘起来是 currentCSSZoom（不含浏览器的缩放）：视口像素 = css 像素 × 它。
   没有 zoom 时是 1，除以 1 数一点不变。面板不用 zoom，所以面板里没有任何变化；用到的是放大的展示页舞台和以后放进缩放里的项目。 */

/** currentCSSZoom 换成除数：没有 zoom 是 1，浏览器不认 currentCSSZoom（undefined）、给了不是正数时也当成 1 */
export function zoomFactor(currentCSSZoom: number | undefined): number {
  return currentCSSZoom !== undefined && Number.isFinite(currentCSSZoom) && currentCSSZoom > 0
    ? currentCSSZoom
    : 1;
}
/** 元素此刻实际的缩放（currentCSSZoom 经过 zoomFactor） */
export function zoomOf(el: { readonly currentCSSZoom?: number }): number {
  return zoomFactor(el.currentCSSZoom);
}
/** 视口里量出来的像素，换成祖先有 zoom 的元素里的 css 像素：除以那个元素此刻的缩放（缩放是 1 时数不变） */
export function toLocalPx(viewportPx: number, zoom: number): number {
  return viewportPx / zoom;
}
