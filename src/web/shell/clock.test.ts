import { describe, expect, it } from 'vitest';
import { settled, SPRING_VIEW, springStep } from '@luoli/ui/easing';
import type { Body } from '@luoli/ui/easing';
import { FrameClock, FrameMeter } from './clock';

/* 形变的时钟：喂给它一串 rAF 的时间戳（毫秒），看每一帧推进多少时间、画的进度怎么走。
   60 Hz 一拍 16.667 ms、144 Hz 一拍 6.944 ms，卡顿就是相邻两个时间戳隔得远 */
const HZ60 = 1000 / 60;
const HZ144 = 1000 / 144;
/** n 个等间隔的时间戳 */
const beats = (n: number, dt: number, t0 = 5000) =>
  Array.from({ length: n }, (_, i) => t0 + i * dt);
/** 先喂一串平常的帧，让这台机器的帧间隔有了数 */
function warm(dt: number) {
  const meter = new FrameMeter();
  for (let i = 0; i < 20; i++) meter.push(dt);
  return meter;
}
function run(times: number[], meter = new FrameMeter(), goalAt: (i: number) => number = () => 1) {
  const clock = new FrameClock(meter);
  const b: Body = { p: 0, v: 0 };
  return times.map((t, i) => {
    const step = clock.step(t);
    springStep(b, goalAt(i), step / 1000);
    return { step, p: b.p, v: b.v };
  });
}

describe('时钟：卡住时画面停住，卡完接着走', () => {
  it('144 Hz 下卡 150 ms：卡完那一步不超过约两拍（15.3 ms），之后接着按平常的帧走', () => {
    const t = [
      ...beats(40, HZ144),
      5000 + 39 * HZ144 + 150,
      ...beats(5, HZ144, 5000 + 39 * HZ144 + 150 + HZ144),
    ];
    const out = run(t, warm(HZ144));
    expect(out[40].step).toBeGreaterThanOrEqual(2 * HZ144);
    expect(out[40].step).toBeLessThanOrEqual(2.5 * HZ144);
    for (const f of out.slice(41)) expect(f.step).toBeCloseTo(HZ144, 6);
  });

  it('卡住的那一帧位置不跳：不是卡了多久走多久', () => {
    const t = [...beats(8, HZ60), 5000 + 7 * HZ60 + 400];
    const out = run(t);
    expect(out[8].step).toBeCloseTo(34, 6);
    expect(out[8].p - out[7].p).toBeLessThan(0.25);
  });

  it('第一帧画起点，第二帧最多走一个帧间隔', () => {
    const out = run([5000, 5080], warm(HZ144));
    expect(out[0].p).toBe(0);
    expect(out[1].step).toBeCloseTo(HZ144, 6);
  });
});

describe.each([
  ['60 Hz', HZ60],
  ['144 Hz', HZ144],
])('弹簧的收尾：%s', (_name, dt) => {
  const out = run(beats(120, dt), warm(dt));
  const at = (ok: (f: (typeof out)[number]) => boolean) => (out.findIndex(ok) - 1) * dt;

  it('离终点不到 1% 以后 0.1 秒之内停下，停在终点上，不冲过头', () => {
    const near = at((f) => Math.abs(1 - f.p) < 0.01);
    const stop = at((f) => settled(f, 1));
    expect(near).toBeLessThan(300);
    expect(stop - near).toBeLessThan(100);
    expect(stop).toBeLessThan(360);
    expect(Math.max(...out.map((f) => f.p))).toBe(1);
    expect(settled(out.at(-1)!, 1)).toBe(true);
  });

  it('走到 95% 以前和没有刹车的弹簧一样，刹车时速度接得上', () => {
    const { damping: z, stiffness: k } = SPRING_VIEW;
    const b = { p: 0, v: 0 };
    for (const f of out.slice(1)) {
      for (let i = 0; i < 4; i++) {
        b.v += (k * (1 - b.p) - 2 * z * Math.sqrt(k) * b.v) * (f.step / 4000);
        b.p += b.v * (f.step / 4000);
      }
      if (b.p > 0.95) break;
      expect(f.p).toBeCloseTo(b.p, 9);
    }
    /* 头 0.1 秒是起步，加速度本来就大；后面一帧比一帧慢，不会忽然停住 */
    const v = out.slice(Math.ceil(100 / dt)).map((f) => f.v);
    const slower = v.slice(1).map((x, i) => v[i] - x);
    expect(Math.min(...slower)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...slower)).toBeLessThan(0.05 * dt);
  });
});

describe('弹簧：半路掉头不跳，最后停在终点', () => {
  /* 45 是已经在刹车了 */
  it.each([10, 25, 45])('第 %i 帧掉头：位置接着走，速度没有突变，回到起点', (turn) => {
    const out = run(beats(400, HZ144), warm(HZ144), (i) => (i < turn ? 1 : 0));
    for (let i = 1; i < out.length; i++) {
      expect(Math.abs(out[i].p - out[i - 1].p)).toBeLessThan(0.06);
      expect(Math.abs(out[i].v - out[i - 1].v)).toBeLessThan(2.2);
    }
    expect(settled(out.at(-1)!, 0)).toBe(true);
  });
});
