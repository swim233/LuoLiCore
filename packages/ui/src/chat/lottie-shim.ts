/* worker 里没有 DOM：播放库（canvas 版）在加载和开播时只碰下面这几样，垫上空壳。
   必须排在播放库前面引入。
   另外包住两样记数（lottie-meter.ts）：Float32Array，播放库的点、矩阵、曲线都要新建它，每建一个记一份；
   JSON.stringify，播放库整组复制数据经过它，照字符数记。 */
import { countingStringify, meter } from './lottie-meter';

const element = () => ({ style: {}, setAttribute() {}, appendChild() {} });

JSON.stringify = countingStringify(JSON.stringify.bind(JSON), (n) => meter.add(n));

Object.assign(self, {
  Float32Array: new Proxy(Float32Array, {
    construct(target, args) {
      meter.add(1);
      return Reflect.construct(target, args);
    },
  }),
  window: self,
  document: {
    createElement: (tag: string) =>
      tag === 'canvas' ? Object.assign(new OffscreenCanvas(1, 1), element()) : element(),
    createElementNS: element,
    getElementsByTagName: () => [],
    getElementsByClassName: () => [],
    body: element(),
    addEventListener() {},
    readyState: 'complete',
  },
});
