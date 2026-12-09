/* 光面的抖动贴图（surfaces/lit.css 的 .ll-lit-grain）：256 像素见方的白噪点，一个像素一颗，透明度在 0～3（/255）之间乱取，
   用来打散暗处光的色阶。贴图照屏幕的像素一比一铺：显示的大小是 256 ÷ devicePixelRatio 个 CSS 像素，不缩放、不做平滑（样式里 image-rendering: pixelated）。
   startLitGrain() 在主线程用 canvas 画一次（点用固定的种子，每次画出来一样），写成 :root 的 --ll-lit-grain（data: 地址，不请求外部地址）和 --ll-lit-grain-size，
   写在 <head> 里一个 <style id="ll-lit-grain"> 里，和 sky-stars.ts 一样不写 <html> 的行内样式。DPR 变了（浏览器缩放、换屏幕）只重算显示的大小，不重画。
   tokens.css 里这两个变量默认是 none、256px，没有调用时窗口只是没有抖动。
   加载这个模块时不碰 DOM（纯计算和函数）；调 startLitGrain() 才碰。 */
/** 贴图的边长（设备像素） */
export const GRAIN_SIZE = 256;
/** 每个像素透明度的上限（/255） */
export const GRAIN_ALPHA_MAX = 3;

/** 贴图显示的边长（CSS 像素）：DPR 是 1.25 时 204.8，让一个贴图像素正好落在一个屏幕像素上。DPR 不是正的有限数时当作 1 */
export function grainCssSize(dpr: number): number {
  const d = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  return GRAIN_SIZE / d;
}

/** 噪点的像素（RGBA，GRAIN_SIZE × GRAIN_SIZE）：颜色都是白，透明度 round(0～3) 乱取；固定的种子，每次一样 */
export function grainPixels(seed = 11): Uint8ClampedArray {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const px = new Uint8ClampedArray(GRAIN_SIZE * GRAIN_SIZE * 4);
  for (let i = 0; i < px.length; i += 4) {
    px[i] = px[i + 1] = px[i + 2] = 255;
    px[i + 3] = Math.round(rnd() * GRAIN_ALPHA_MAX);
  }
  return px;
}

let style: HTMLStyleElement | null = null;
let url = '';
let dprNow = 0;
function write() {
  const dpr = window.devicePixelRatio || 1;
  if (dpr === dprNow) return;
  dprNow = dpr;
  if (!style) {
    style = document.createElement('style');
    style.id = 'll-lit-grain';
    document.head.append(style);
  }
  style.textContent = `:root{--ll-lit-grain:${url};--ll-lit-grain-size:${grainCssSize(dpr).toFixed(3)}px}`;
  /* 盯着现在这个 DPR：一变就重算大小，再盯新的 */
  window
    .matchMedia(`(resolution: ${dpr}dppx)`)
    .addEventListener('change', () => queueMicrotask(write), { once: true });
}

/** 画噪点贴图（只画一次）、写进 --ll-lit-grain 和 --ll-lit-grain-size；DPR 变了自动重算显示的大小。启动时调一次（同步，约一两毫秒） */
export function startLitGrain() {
  if (!url) {
    const c = document.createElement('canvas');
    c.width = c.height = GRAIN_SIZE;
    const g = c.getContext('2d');
    if (!g) return;
    const img = g.createImageData(GRAIN_SIZE, GRAIN_SIZE);
    img.data.set(grainPixels());
    g.putImageData(img, 0, 0);
    url = `url(${c.toDataURL('image/png')})`;
  }
  write();
}
