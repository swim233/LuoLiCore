/// <reference lib="webworker" />
/* 一张动态贴纸在这里取、解、播。贴纸是别人发来的内容，播放库对它不设防：写得刻意的几百字节就能让它算上几十秒，
   放在 worker 里只卡住自己，页面那头看它长时间不应答就结束掉（lottie-watchdog.ts）。 */
// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="./lottie-web.d.ts" />
import './lottie-shim';
import type { AnimationItem } from 'lottie-web';
import lottie from 'lottie-web/build/player/lottie_light_canvas.min.js';
import { gunzipLimited, parseLottie } from './lottie-data';
import { meter } from './lottie-meter';
import type { FromLottie, ToLottie } from './lottie-msg';
import { slowFrames } from './lottie-watchdog';

const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (m: FromLottie) => scope.postMessage(m);
const fail = () => post({ type: 'fail' });

let anim: AnimationItem | null = null;
let want = false;
let loaded = false;
const apply = () => {
  if (!loaded) return;
  if (want) anim?.play();
  else anim?.pause();
};

/** 量每一帧用了多久：从开画到下一次能画。只量 renderFrame 不够，真正的光栅化在它返回以后才做 */
function timeFrames(item: AnimationItem) {
  const slow = slowFrames();
  const { renderer } = item as unknown as { renderer: { renderFrame(...args: unknown[]): void } };
  const render = renderer.renderFrame;
  renderer.renderFrame = function (this: typeof renderer, ...args) {
    const start = performance.now();
    // 超过一次以后不再画
    if (meter.over) return;
    render.apply(this, args);
    scope.requestAnimationFrame(() => {
      if (!slow(performance.now() - start)) return;
      item.pause();
      post({ type: 'slow' });
    });
  };
}

/** 画进给定的画布、不要容器、不自己开播：类型声明里没有这种用法 */
function load(data: object, context: OffscreenCanvasRenderingContext2D) {
  const params = {
    renderer: 'canvas',
    loop: true,
    autoplay: false,
    animationData: data,
    // 画布已经是设备像素大小
    rendererSettings: { context, clearCanvas: true, dpr: 1 },
  };
  return lottie.loadAnimation(params as unknown as Parameters<typeof lottie.loadAnimation>[0]);
}

/** 图形和样式两两配的对象建的时候就占内存（重复器复制出来的也经过这里），在建它的方法上记数。
    方法在播放库里面，拿一个只有一层的小动画建出图层来取；取不到就整个不播，不能悄悄少一道防线 */
async function countShapeElements() {
  const context = new OffscreenCanvas(1, 1).getContext('2d')!;
  const layer = { ty: 4, ip: 0, op: 2, st: 0, ks: {}, shapes: [] };
  const probe = load({ v: '5', w: 9, h: 9, fr: 30, ip: 0, op: 2, layers: [layer] }, context);
  await new Promise((resolve) => probe.addEventListener('DOMLoaded', resolve));
  const { renderer } = probe as unknown as { renderer: { elements: object[] } };
  type Make = (this: { stylesList: unknown[] }, ...args: unknown[]) => unknown;
  const proto = Object.getPrototypeOf(renderer.elements[0]) as { createShapeElement?: Make };
  const make = proto.createShapeElement;
  if (!make) throw new Error('lottie has no createShapeElement');
  proto.createShapeElement = function (...args) {
    meter.add(this.stylesList.length);
    return make.apply(this, args);
  };
  probe.destroy();
  // 清掉小动画和 parseLottie 记的；真正那张在这之后才加载，加载时的复制照记
  meter.lap();
}

async function open(src: string, canvas: OffscreenCanvas) {
  const res = await fetch(src);
  if (!res.ok || !res.body) throw new Error('lottie fetch failed');
  const text = await gunzipLimited(res.body);
  post({ type: 'fetched' });
  const data = parseLottie(text);
  const context = canvas.getContext('2d');
  if (!data || !context) throw new Error('lottie rejected');
  await countShapeElements();
  // 抛错之前先报：抛出去以后播放库不一定让它传出来
  meter.onOver(() => post({ type: 'over' }));
  anim = load(data, context);
  anim.addEventListener('loopComplete', () => meter.lap());
  anim.addEventListener('error', fail);
  timeFrames(anim);
  // 按动画自己的帧率画，不按屏幕的刷新率补中间帧
  anim.setSubframe(false);
  anim.addEventListener('DOMLoaded', () => {
    anim?.goToAndStop(0, true);
    // 等这一帧送到页面的画布上再报好，换上的时候才不会闪一下空白
    scope.requestAnimationFrame(() =>
      scope.requestAnimationFrame(() => {
        loaded = true;
        post({ type: 'ready' });
        apply();
      }),
    );
  });
}

scope.onmessage = ({ data: m }: MessageEvent<ToLottie>) => {
  if (m.type === 'ping') post({ type: 'pong', id: m.id });
  else if (m.type === 'play') {
    want = m.on;
    apply();
  } else open(m.src, m.canvas).catch(fail);
};
post({ type: 'alive' });
