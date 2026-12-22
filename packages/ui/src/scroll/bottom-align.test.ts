import { describe, expect, it } from 'vitest';
import { decayPush, leadOf } from './bottom-align';

describe('贴底排：内容上面空出多少', () => {
  it('内容比内容框矮：空出差的那一段，向下取整', () => {
    expect(leadOf(500, 200)).toBe(300);
    expect(leadOf(500.6, 200)).toBe(300);
    expect(leadOf(500, 199.4)).toBe(300);
  });
  it('内容刚好排满、比内容框高：不空', () => {
    expect(leadOf(500, 500)).toBe(0);
    expect(leadOf(500, 1200)).toBe(0);
  });
});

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
  it('负的位移（输入框变矮得比新条目长出的还多，内容往下沉）一样缩小，符号不变，最后停在 0', () => {
    expect(decayPush(-100, 40)).toBeCloseTo(-100 / Math.E, 5);
    let res = -21;
    let frames = 0;
    while (res !== 0 && frames < 200) {
      const next = decayPush(res, 16.7);
      expect(next).toBeGreaterThan(res - 1e-9);
      expect(next).toBeLessThanOrEqual(0);
      res = next;
      frames++;
    }
    expect(res).toBe(0);
  });
  it('两帧之间隔得太久（标签页在后台）：直接到位', () => {
    expect(decayPush(300, 251)).toBe(0);
    expect(decayPush(300, 250)).toBeGreaterThan(0);
  });
});
