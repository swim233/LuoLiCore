/* 形变的时钟（纯函数、没有 DOM，由 morph.ts 每帧调用，行为见 clock.test.ts）。
   每一帧走多久按 rAF 给的时间算，不用回调里的 performance.now()：主线程一忙回调就晚，按晚了的时间算，位移会忽大忽小。
   - 一帧最多走 capOf(帧间隔)：卡住时画面停住，卡完从停住的地方接着走，不跳过一截。帧间隔是这台机器上量到的（FrameMeter）；
   - 第一帧画起点，第二帧最多走一个帧间隔：这中间是点击处理和画第一帧的成本，不是形变走过的时间。
   位置由 easing.ts 的 springStep 推着走。 */
import { clamp } from '@luoli/ui/util';

/** 样本不够时当作 60 Hz */
export const DEFAULT_INTERVAL = 1000 / 60;
/** 一帧最多推进的时间，是帧间隔的这么多倍：多一点是为了 60 Hz 掉一帧（正好 2 倍，量出来的间隔有几十微秒的抖）不被截 */
const CAP_FACTOR = 2.2;
/** 上限夹在这个范围里（毫秒）：再高的刷新率也留 8 ms，不让正常的帧被截；再低的刷新率也不超过 34 ms，卡完那一步不太大 */
const CAP_MIN = 8;
const CAP_MAX = 34;
/** 记几个帧间隔、至少几个才信 */
const METER_SIZE = 60;
const METER_MIN = 6;
/** 比这个长的间隔是卡顿、页面被藏起来之类，不算帧间隔的样本 */
const SAMPLE_MAX = 100;

/** 这台机器上帧和帧之间的间隔：记着最近画出来的帧的间隔，取中位数（头几帧的长帧、偶尔掉的帧不带偏它）。跨形变留着 */
export class FrameMeter {
  private buf: number[] = [];
  push(dt: number) {
    if (!(dt > 1 && dt < SAMPLE_MAX)) return;
    this.buf.push(dt);
    if (this.buf.length > METER_SIZE) this.buf.shift();
  }
  /** 样本还不够时是 60 Hz 的值 */
  interval(): number {
    if (this.buf.length < METER_MIN) return DEFAULT_INTERVAL;
    const s = [...this.buf].sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
}
/** 页面载入后先用一小段空的 rAF 攒帧间隔的样本，第一次形变就用对的上限（不然头几帧按 60 Hz 的上限走，144 Hz 的屏上偏大一倍多）。
    头几帧是页面在挂载，间隔不准，跳过（skip 帧）；攒够 count 个就停，不再排帧 */
export function warmMeter(
  meter: FrameMeter,
  raf: (cb: (ts: number) => void) => void,
  count = 30,
  skip = 6,
) {
  let n = 0;
  let last: number | undefined;
  const step = (ts: number) => {
    if (last !== undefined && n >= skip) meter.push(ts - last);
    last = ts;
    if (++n < skip + count) raf(step);
  };
  raf(step);
}
/** 一帧最多推进多少毫秒 */
const capOf = (interval: number) => clamp(CAP_FACTOR * interval, CAP_MIN, CAP_MAX);

/** 一段形变的时钟：每帧问一次这一帧走多少毫秒 */
export class FrameClock {
  private last: number | undefined;
  private first = false;
  constructor(private meter: FrameMeter) {}
  /** 从静止开始：下一帧画起点 */
  start() {
    this.last = undefined;
  }
  step(now: number): number {
    if (this.last === undefined) {
      this.last = now;
      this.first = true;
      return 0;
    }
    const raw = Math.max(0, now - this.last);
    this.last = now;
    const interval = this.meter.interval();
    if (this.first) {
      this.first = false;
      return Math.min(raw, clamp(interval, 4, CAP_MAX));
    }
    this.meter.push(raw);
    return Math.min(raw, capOf(interval));
  }
}
