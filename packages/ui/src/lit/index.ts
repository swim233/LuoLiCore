/* @luoli/ui/lit：光面（样式在 surfaces/lit.css，总样式 styles.css 里已经有）——光和抖动两层的组件、抖动贴图的启动函数、亮一下。
   入口加载时不碰 DOM（node 里能 import）；startLitGrain()、litFlash() 才碰。
   用法：窗口加类 ll-lit，在 --ll-lit-hue、--ll-lit-x、--ll-lit-y 等变量里写颜色和圆心，里面最前面放 <LitLayers />，要细线的话在内容后面放 <i class="ll-lit-line" />；
   项目启动时调一次 startLitGrain()；入场、亮一下的状态（data-lit-in、data-lit-flash）由项目加，亮一下可以用 litFlash()。 */
export { LitLayers } from './LitLayers';
export { litFlash } from './flash';
export { GRAIN_ALPHA_MAX, GRAIN_SIZE, grainCssSize, grainPixels, startLitGrain } from './grain';
