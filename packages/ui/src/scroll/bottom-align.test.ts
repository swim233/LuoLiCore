import { describe, expect, it } from 'vitest';
import { decayPush } from './bottom-align';

describe('贴底排：位移逐帧缩小', () => {
  it('一个时间常数后剩 1/e，越来越小，最后停在 0', () => {
    expect(decayPush(100, 40)).toBeCloseTo(100 / Math.E, 5);
    let res = 79;
    let frames = 0;
    while (res > 0 && frames < 200) {
      const next = decayPush(res, 16.7);
      expect(next).toBeLessThan(res);
      res = next;
      frames++;
    }
    expect(res).toBe(0);
    expect(frames).toBeLessThan(30);
  });
});
