import { describe, expect, it } from 'vitest';
import { bezierAt, EASE_MORPH } from '@luoli/ui/easing';
import { advance, capOf, FrameMeter, startSeg, velocityOf, warmMeter } from './clock';
import type { Clock } from './clock';

/* 形变的时钟：喂给它一串 rAF 的时间戳（毫秒），看它每一帧画的进度和推进的时间。
   下面的「帧」都是这样造的：60 Hz 一拍 16.667 ms、144 Hz 一拍 6.944 ms，卡顿就是相邻两个时间戳隔得远 */
const morph = (u: number) => bezierAt(EASE_MORPH, u);
const AUTO = { to: 1, dur: 0.5, ease: morph };
const HZ60 = 1000 / 60;
const HZ144 = 1000 / 144;
/** n 个等间隔的时间戳 */
const beats = (n: number, dt: number, t0 = 5000) =>
  Array.from({ length: n }, (_, i) => t0 + i * dt);

interface Frame {
  p: number;
  /** 这一帧时钟推进了多少毫秒 */
  step: number;
  ended: boolean;
}
function run(times: number[], o: { meter?: FrameMeter; uncapped?: boolean; freeze?: number } = {}) {
  const c: Clock = { p: 0 };
  const meter = o.meter ?? new FrameMeter();
  const out: Frame[] = [];
  for (const t of times) {
    const before = c.seg?.e ?? 0;
    advance(c, t, { auto: AUTO, meter, uncapped: o.uncapped, freeze: o.freeze });
    out.push({ p: c.p, step: ((c.seg?.e ?? 0) - before) * 1000, ended: !!c.ended });
  }
  return { c, out, meter };
}
/** 先喂一串平常的帧，让这台机器的帧间隔有了数 */
function warm(dt: number) {
  const meter = new FrameMeter();
  for (let i = 0; i < 20; i++) meter.push(dt);
  return meter;
}

describe('时钟：按画出来的帧走', () => {
  it('第一帧画起点（进度 0、没有推进），第二帧才开始走', () => {
    const { out } = run(beats(4, HZ60));
    expect(out[0]).toMatchObject({ p: 0, step: 0 });
    expect(out[1].p).toBeGreaterThan(0);
    expect(out[1].p).toBeLessThan(out[2].p);
  });

  it('平常的帧一帧不截：144 Hz 每帧推进的就是帧间隔，头一个（第一帧到第二帧）也是', () => {
    const { out } = run(beats(60, HZ144));
    for (const f of out.slice(1)) expect(f.step).toBeCloseTo(HZ144, 9);
  });

  it('平常的帧一帧不截：60 Hz', () => {
    const { out } = run(beats(30, HZ60));
    for (const f of out.slice(1)) expect(f.step).toBeCloseTo(HZ60, 9);
  });

  it('不卡的时候走完名义时长：144 Hz、60 Hz 都是 500 ms，差不超过一帧；最后一帧正好是终点', () => {
    for (const dt of [HZ144, HZ60]) {
      const { out } = run(beats(120, dt));
      const last = out.findIndex((f) => f.ended);
      expect(last).toBeGreaterThan(0);
      expect(out[last].p).toBe(1);
      expect(last * dt).toBeGreaterThanOrEqual(500);
      expect(last * dt).toBeLessThan(500 + dt + 1e-6);
    }
  });

  it('走到终点的那一帧进度正好是终点，在它之前的帧都没有标记走完、进度不超过终点', () => {
    const { out } = run(beats(120, HZ60));
    const last = out.findIndex((f) => f.ended);
    expect(Math.max(...out.map((f) => f.p))).toBe(1);
    expect(out.slice(0, last).every((f) => !f.ended)).toBe(true);
  });
});

describe('时钟：卡住时画面停住，卡完接着走', () => {
  it('60 Hz 下掉一帧（间隔 33.3 ms）不被截', () => {
    const t = [
      ...beats(10, HZ60),
      5000 + 9 * HZ60 + 2 * HZ60,
      ...beats(5, HZ60, 5000 + 11 * HZ60 + HZ60),
    ];
    const { out } = run(t);
    expect(out[10].step).toBeCloseTo(2 * HZ60, 6);
  });

  it('60 Hz 下卡 150 ms：只推进 34 ms，之后接着按平常的帧走', () => {
    const t = [
      ...beats(10, HZ60),
      5000 + 9 * HZ60 + 150,
      ...beats(5, HZ60, 5000 + 9 * HZ60 + 150 + HZ60),
    ];
    const { out } = run(t);
    expect(out[10].step).toBeCloseTo(34, 6);
    for (const f of out.slice(11)) expect(f.step).toBeCloseTo(HZ60, 6);
  });

  it('144 Hz 下卡 150 ms：卡完那一步不超过约两拍（15.3 ms），之后接着按平常的帧走', () => {
    const t = [
      ...beats(40, HZ144),
      5000 + 39 * HZ144 + 150,
      ...beats(5, HZ144, 5000 + 39 * HZ144 + 150 + HZ144),
    ];
    const { out } = run(t, { meter: warm(HZ144) });
    const stall = out[40].step;
    expect(stall).toBeGreaterThanOrEqual(2 * HZ144);
    expect(stall).toBeLessThanOrEqual(2.5 * HZ144);
    for (const f of out.slice(41)) expect(f.step).toBeCloseTo(HZ144, 6);
  });

  it('144 Hz 下掉一两帧（间隔 13.9 ms）不被截', () => {
    const t = [
      ...beats(40, HZ144),
      5000 + 39 * HZ144 + 2 * HZ144,
      ...beats(3, HZ144, 5000 + 41 * HZ144 + HZ144),
    ];
    const { out } = run(t, { meter: warm(HZ144) });
    expect(out[40].step).toBeCloseTo(2 * HZ144, 6);
  });

  it('卡住的那一帧位置不跳：进度的推进量等于曲线在这一步时间里走的，不是卡了多久走多久', () => {
    const t = [
      ...beats(8, HZ60),
      5000 + 7 * HZ60 + 400,
      ...beats(4, HZ60, 5000 + 7 * HZ60 + 400 + HZ60),
    ];
    const { out } = run(t);
    const jump = out[8].p - out[7].p;
    const uncapped = run(t, { uncapped: true }).out;
    expect(uncapped[8].p - uncapped[7].p).toBeGreaterThan(3 * jump);
    expect(jump).toBeLessThan(0.2);
  });

  it('上限随刷新率：144 Hz 约 15 ms，60 Hz 是 34 ms，再高也不低于 8 ms，再低也不超过 34 ms', () => {
    expect(capOf(HZ144)).toBeCloseTo(2.2 * HZ144, 9);
    expect(capOf(HZ60)).toBe(34);
    expect(capOf(1000 / 240)).toBeCloseTo((2.2 * 1000) / 240, 9);
    expect(capOf(2)).toBe(8);
    expect(capOf(1000 / 30)).toBe(34);
  });

  it('?clock=time（uncapped）：一帧不设上限，按走过的时间推进', () => {
    const t = [...beats(8, HZ60), 5000 + 7 * HZ60 + 150];
    const { out } = run(t, { uncapped: true });
    expect(out[8].step).toBeCloseTo(150, 6);
  });
});

describe('时钟：第一帧到第二帧', () => {
  it('间隔里是点击处理和画第一帧的成本，只算一个帧间隔（还没有数时按 60 Hz）', () => {
    const { out } = run([5000, 5066.7, 5083.4, 5100.1]);
    expect(out[1].step).toBeCloseTo(HZ60, 6);
    expect(out[2].step).toBeCloseTo(16.7, 6);
  });

  it('机器的帧间隔有数了就按它：144 Hz 下只算 6.9 ms', () => {
    const { out } = run([5000, 5066.7, 5073.6, 5080.6], { meter: warm(HZ144) });
    expect(out[1].step).toBeCloseTo(HZ144, 6);
  });

  it('第一步比后面的步小、之后一步比一步大（从静止走出头一小步）', () => {
    const { out } = run(beats(8, HZ60));
    const d = out.map((f, i) => (i ? f.p - out[i - 1].p : 0)).slice(1);
    for (let i = 1; i < d.length; i++) expect(d[i]).toBeGreaterThan(d[i - 1]);
  });
});

describe('帧间隔的估计', () => {
  it('没有样本或样本太少时是 60 Hz', () => {
    const m = new FrameMeter();
    expect(m.interval()).toBeCloseTo(HZ60, 9);
    for (let i = 0; i < 5; i++) m.push(HZ144);
    expect(m.interval()).toBeCloseTo(HZ60, 9);
    m.push(HZ144);
    expect(m.interval()).toBeCloseTo(HZ144, 9);
  });

  it('头几帧的长帧、偶尔掉的帧不带偏它：取中位数', () => {
    const m = new FrameMeter();
    for (const dt of [
      66.7,
      33.4,
      50,
      ...Array(20).fill(HZ144),
      20.8,
      27.8,
      ...Array(20).fill(HZ144),
    ])
      m.push(dt);
    expect(m.interval()).toBeCloseTo(HZ144, 9);
  });

  it('卡顿、页面藏起来后回来的大间隔（100 ms 以上）不算样本', () => {
    const m = new FrameMeter();
    for (let i = 0; i < 10; i++) m.push(HZ60);
    for (let i = 0; i < 100; i++) m.push(250);
    expect(m.interval()).toBeCloseTo(HZ60, 9);
  });

  it('换了显示器（刷新率变了）：新的帧多了以后估计跟着变', () => {
    const m = new FrameMeter();
    for (let i = 0; i < 60; i++) m.push(HZ60);
    for (let i = 0; i < 60; i++) m.push(HZ144);
    expect(m.interval()).toBeCloseTo(HZ144, 9);
  });

  it('跟着形变里画出来的帧学：第一次形变里头几帧是长帧，平常的帧多起来以后上限就按它定', () => {
    const meter = new FrameMeter();
    /* 头三个间隔是点击处理和第一帧的成本，之后是 144 Hz 的平常帧，中间掉过一帧 */
    const t = [5000, 5066.7, 5083.4, 5116.7, ...beats(30, HZ144, 5116.7 + HZ144)];
    run(t, { meter });
    expect(meter.interval()).toBeCloseTo(HZ144, 6);
    const m = run([...beats(10, HZ144), 5000 + 9 * HZ144 + 200], { meter });
    expect(m.out[10].step).toBeLessThanOrEqual(2.5 * HZ144);
  });
});

describe('时钟：反向、冻住', () => {
  it('反向另起一段：从最后画出来的进度出发，下一帧就接着走，不重复画同一个位置', () => {
    const { c, meter } = run(beats(14, HZ60));
    const p0 = c.p;
    expect(p0).toBeGreaterThan(0.3);
    startSeg(c, 0, 0.3, morph);
    advance(c, c.lastTs! + HZ60, { meter });
    expect(c.p).not.toBe(p0);
    expect(c.p).toBeLessThan(p0);
    expect(c.ended).toBe(false);
  });

  it('反向时给反向用的速度是曲线在最后画出来的那一帧的斜率（每秒走多少），和前后两帧的差分对得上', () => {
    const { c } = run(beats(14, HZ60));
    const v = velocityOf(c);
    const before = c.p;
    const e = c.seg!.e;
    const at = (x: number) => c.seg!.from + (c.seg!.to - c.seg!.from) * c.seg!.ease(x / c.seg!.dur);
    expect(before).toBeCloseTo(at(e), 9);
    expect(v).toBeCloseTo((at(e + 0.001) - at(e - 0.001)) / 0.002, 3);
    expect(v).toBeGreaterThan(0);
  });

  it('走到终点（标记 ended）以后速度是 0，反向从终点静止起步', () => {
    const { c } = run(beats(120, HZ60));
    expect(c.ended).toBe(true);
    expect(velocityOf(c)).toBe(0);
  });

  it('反向以后卡住：新一段每帧也最多推进上限，卡完接着从停住的地方退回', () => {
    const { c, meter } = run(beats(14, HZ60));
    const p0 = c.p;
    startSeg(c, 0, 0.3, morph);
    advance(c, c.lastTs! + 150, { meter });
    expect((c.seg!.e * 1000) | 0).toBeLessThanOrEqual(34);
    expect(c.p).toBeLessThan(p0);
    expect(c.p).toBeGreaterThan(0);
    expect(c.ended).toBe(false);
  });

  it('冻住（?freeze）：进度停在冻的值，不走、不结束', () => {
    const { out } = run(beats(120, HZ60), { freeze: 0.4 });
    expect(out.every((f) => f.p === 0.4 && !f.ended)).toBe(true);
  });
});

describe('帧间隔的预先攒样本（页面载入后的一小段空 rAF）', () => {
  /** 假的 rAF：回调排进队列，一个时间戳放行一个 */
  function fakeRaf() {
    const q: ((ts: number) => void)[] = [];
    return {
      raf: (cb: (ts: number) => void) => void q.push(cb),
      frame: (ts: number) => q.shift()?.(ts),
      pending: () => q.length,
    };
  }

  it('攒完以后第一次形变就用对的上限：形变刚开始就卡 150 ms，144 Hz 下卡完那一步约两拍，不是 34 ms', () => {
    const f = fakeRaf();
    const meter = new FrameMeter();
    warmMeter(meter, f.raf);
    for (const t of beats(60, HZ144)) f.frame(t);
    expect(meter.interval()).toBeCloseTo(HZ144, 6);
    /* 第 3 个间隔就卡住：形变自己还没攒到样本 */
    const t = [...beats(3, HZ144), 5000 + 2 * HZ144 + 150];
    expect(run(t, { meter }).out[3].step).toBeLessThanOrEqual(2.5 * HZ144);
    /* 没预先攒的对照：还按 60 Hz 的上限，卡完那一步是 34 ms */
    expect(run(t).out[3].step).toBeCloseTo(34, 6);
  });

  it('攒够就停：之后不再排帧', () => {
    const f = fakeRaf();
    warmMeter(new FrameMeter(), f.raf, 30, 6);
    let frames = 0;
    while (f.pending() && frames < 1000) f.frame(5000 + frames++ * HZ60);
    expect(frames).toBe(36);
    expect(f.pending()).toBe(0);
  });

  it('开头页面在挂载时的长帧不带偏：前几帧跳过', () => {
    const f = fakeRaf();
    const meter = new FrameMeter();
    warmMeter(meter, f.raf, 30, 6);
    const ts = [5000, 5080, 5130, 5170, 5200, 5230];
    let t = 5230;
    for (let i = 0; i < 30; i++) ts.push((t += HZ144));
    for (const x of ts) f.frame(x);
    expect(meter.interval()).toBeCloseTo(HZ144, 6);
  });

  it('页面藏起来又回来的那一个大间隔不算样本', () => {
    const f = fakeRaf();
    const meter = new FrameMeter();
    warmMeter(meter, f.raf, 20, 2);
    let t = 5000;
    const ts = [t, (t += HZ60), (t += HZ60)];
    for (let i = 0; i < 9; i++) ts.push((t += HZ60));
    ts.push((t += 30_000));
    for (let i = 0; i < 9; i++) ts.push((t += HZ60));
    for (const x of ts) f.frame(x);
    expect(meter.interval()).toBeCloseTo(HZ60, 6);
  });
});
