import { describe, expect, it } from 'vitest';
import { followStep } from './follow';

describe('外框的高度跟着内容', () => {
  it('不越过目标，约 0.15 秒走完九成多，变矮也一样', () => {
    for (const [from, to] of [
      [40, 66],
      [300, 40],
    ] as const) {
      let h: number = from;
      let left = Math.abs(to - h);
      for (let t = 0; t < 150; t += 8) {
        h = followStep(h, to, 8);
        expect(Math.abs(to - h)).toBeLessThan(left);
        left = Math.abs(to - h);
      }
      expect(left).toBeLessThan(Math.abs(to - from) * 0.06);
    }
  });
  it('刷新率不同，同样的时间走到同一处', () => {
    const run = (dt: number) => {
      let h = 40;
      for (let t = 0; t < 96; t += dt) h = followStep(h, 66, dt);
      return h;
    };
    expect(run(16)).toBeCloseTo(run(8), 6);
  });
  it('隔了很久直接到位；没有时间过去就不动', () => {
    expect(followStep(40, 66, 1000)).toBe(66);
    expect(followStep(40, 66, 0)).toBe(40);
  });
});
