/* 形变进度的时钟（纯函数、没有 DOM，由 morph.tsx 每帧调用，行为见 clock.test.ts）。
   形变走到哪了（p）按画出来的帧走：每一帧用 rAF 给这一帧的时间，和上一帧的时间相减，累加成形变走过的时间，再套曲线。
   不用回调里的 performance.now()：主线程一忙，回调晚了，按「晚了的时间」算，下一帧又准时，位移就忽大忽小。
   - 一帧最多走 capOf(帧间隔)：卡住（主线程忙、掉了好几帧）时画面停住，卡完从停住的地方接着走，不跳过一截。
     帧间隔是这台机器上量到的（FrameMeter），上限是它的两倍多一点：60 Hz 掉一帧不被截，144 Hz 卡完那一步最多约两拍；
   - 第一帧画起点（p = 起点），时钟从这一帧起算，下一帧才开始走：头两帧不重复、不跳。第一帧到第二帧的间隔里是点击处理和画第一帧的成本，
     不是形变走过的时间，只算一个帧间隔，第二帧从静止走出头一小步；
   - 走到终点的那一帧 p 正好是终点，标记 ended：这一帧照常画出来，交接放在下一帧，由调用的人做；
   - 反向、改道另起一段（startSeg）：从最后画出来的进度出发，时钟接着上一帧的时间算，不空一帧。 */

/** 进度走的一段：从 from 走到 to，时长 dur 秒，曲线 ease（0–1 到 0–1），已走了 e 秒 */
export interface Seg {
  from: number;
  to: number;
  dur: number;
  ease: (u: number) => number;
  e: number;
}
export interface Clock {
  /** 最后画出来的一帧的进度（反向的冲出可能略出 0~1，写样式的人夹住） */
  p: number;
  seg?: Seg;
  /** 上一帧的时间（毫秒） */
  lastTs?: number;
  /** 已经起算（有过一段） */
  started?: boolean;
  /** 刚起算，下一帧是第一步 */
  first?: boolean;
  /** 走到终点了：终点那一帧已经算出来，下一帧才交接 */
  ended?: boolean;
  /** 现在这一段要走去的那端 */
  pTarget?: number;
}

/** 样本不够时当作 60 Hz */
export const DEFAULT_INTERVAL = 1000 / 60;
/** 一帧最多推进的时间，是帧间隔的这么多倍：多一点是为了 60 Hz 掉一帧（正好 2 倍，量出来的间隔有几十微秒的抖）不被截 */
export const CAP_FACTOR = 2.2;
/** 上限夹在这个范围里（毫秒）：再高的刷新率也留 8 ms，不让正常的帧被截；再低的刷新率也不超过 34 ms，卡完那一步不太大 */
export const CAP_MIN = 8;
export const CAP_MAX = 34;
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
/** 页面载入后先用一小段空的 rAF 攒帧间隔的样本，第一次形变就用对的上限（不然第一次形变的头几帧按 60 Hz 的上限走，144 Hz 的屏上偏大一倍多）。
    头几帧是页面在挂载，间隔不准，跳过（skip 帧）；之后每帧记一个间隔，攒够 count 个就停，不再排帧。raf 由调用的人给（测试里是假的） */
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
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
/** 一帧最多推进多少毫秒 */
export const capOf = (interval: number) => clamp(CAP_FACTOR * interval, CAP_MIN, CAP_MAX);
/** 第一帧到第二帧之间最多算多少毫秒：一个帧间隔 */
export const firstStepOf = (interval: number) => clamp(interval, 4, CAP_MAX);

/** 从最后画出来的进度出发，另起一段走向 to */
export function startSeg(c: Clock, to: number, dur: number, ease: (u: number) => number) {
  c.seg = { from: clamp(c.p, 0, 1), to, dur, ease, e: 0 };
  c.pTarget = to;
  c.started = true;
  c.first = false;
  c.ended = false;
}

/** 最后画出来的那一帧，进度每秒走多少：这一段的曲线在那一刻的斜率。时钟是连续的，用不着拿两帧的间距除以间隔去估；冻住（freeze）时是 0 */
export function velocityOf(c: Clock, frozen = false): number {
  const s = c.seg;
  if (!s || c.ended || s.dur <= 0 || frozen) return 0;
  const u = s.e / s.dur;
  if (u >= 1) return 0;
  const h = 1e-3;
  const a = Math.max(0, u - h);
  const b = Math.min(1, u + h);
  return ((s.to - s.from) * (s.ease(b) - s.ease(a))) / ((b - a) * s.dur);
}

export interface AdvanceOpts {
  /** 还没起算时，这一帧就起算的第一段（给了就自动起算；不给就等外面 startSeg） */
  auto?: { to: number; dur: number; ease: (u: number) => number };
  /** 冻住（?freeze）：大于等于 0 时进度停在这个值，时钟不走 */
  freeze?: number;
  /** 一帧不设上限（?clock=time，留给对比） */
  uncapped?: boolean;
  meter: FrameMeter;
}
/** 这一帧（时间 now，毫秒）时钟往前走一步，得到这一帧要画的进度 c.p；走到终点就标记 c.ended */
export function advance(c: Clock, now: number, o: AdvanceOpts) {
  const hadLast = c.lastTs !== undefined;
  const raw = Math.max(0, now - (c.lastTs ?? now));
  c.lastTs = now;
  const fz = o.freeze ?? -1;
  if (fz >= 0) {
    c.p = fz;
    return;
  }
  const interval = o.meter.interval();
  let dt = o.uncapped ? raw : Math.min(raw, capOf(interval));
  if (o.auto && !c.started) {
    startSeg(c, o.auto.to, o.auto.dur, o.auto.ease);
    c.first = true;
    dt = 0;
  } else if (c.first) {
    c.first = false;
    dt = Math.min(dt, firstStepOf(interval));
  } else if (hadLast) o.meter.push(raw);
  const s = c.seg;
  if (!s) return;
  s.e += dt / 1000;
  const u = s.dur > 0 ? Math.min(1, s.e / s.dur) : 1;
  if (u >= 1) {
    c.p = s.to;
    c.ended = true;
  } else c.p = s.from + (s.to - s.from) * s.ease(u);
}
