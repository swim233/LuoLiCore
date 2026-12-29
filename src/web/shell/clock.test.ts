import { describe, expect, it } from 'vitest';
import { bezierAt, EASE_MORPH } from '@luoli/ui/easing';
import { advance, FrameMeter } from './clock';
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
function run(times: number[], o: { meter?: FrameMeter; freeze?: number } = {}) {
  const c: Clock = { p: 0 };
  const meter = o.meter ?? new FrameMeter();
  const out: Frame[] = [];
  for (const t of times) {
    const before = c.seg?.e ?? 0;
    advance(c, t, { auto: AUTO, meter, freeze: o.freeze });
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

describe('时钟：卡住时画面停住，卡完接着走', () => {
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

  it('卡住的那一帧位置不跳：进度的推进量等于曲线在这一步时间里走的，不是卡了多久走多久', () => {
    const t = [
      ...beats(8, HZ60),
      5000 + 7 * HZ60 + 400,
      ...beats(4, HZ60, 5000 + 7 * HZ60 + 400 + HZ60),
    ];
    const { out } = run(t);
    const jump = out[8].p - out[7].p;
    expect(out[8].step).toBeCloseTo(34, 6);
    expect(jump).toBeLessThan(0.2);
  });
});
