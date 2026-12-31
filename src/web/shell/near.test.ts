import { describe, expect, it } from 'vitest';
import { bendOf, gapsOf, nearest } from './near';

const box = (left: number, top: number, width = 100, height = 20) => ({ left, top, width, height });

describe('飞着的字离一段不飞的字最近多远', () => {
  const still = box(200, 100);
  const pass = (a: ReturnType<typeof box>, b: ReturnType<typeof box>) =>
    nearest(gapsOf(still, a), gapsOf(still, b));

  it('一直在远处的，是两头里近的那头', () => {
    expect(pass(box(200, 300), box(200, 150))).toBe(30);
  });
  it('两头都不挨着、路上从它身上过去的，是负的', () => {
    expect(pass(box(200, 0), box(200, 200))).toBeLessThan(0);
    expect(pass(box(0, 0), box(400, 200))).toBeLessThan(0);
  });
  it('斜着从旁边过去的，比两头都近，但碰不着', () => {
    const least = pass(box(-100, 90), box(200, 60));
    expect(least).toBeGreaterThan(0);
    expect(least).toBeLessThan(20);
  });
});

describe('一组字往右绕开标题', () => {
  const title = { a: box(0, 0, 80), b: box(0, 0, 80) };

  it('碰不着的不绕', () => {
    expect(bendOf(title, [{ a: box(300, 0), b: box(300, 60) }])).toBe(0);
  });
  it('绕的量够让取样的每一处都离开 10 像素，走到两头是零', () => {
    const path = { a: box(120, 0), b: box(0, 60) };
    const bend = bendOf(title, [path]);
    expect(bend).toBeGreaterThan(0);
    for (const k of [0.1, 0.2, 0.3]) {
      const left = 120 - 120 * k + bend * k * (1 - k);
      expect(left).toBeGreaterThanOrEqual(80 + 10 - 1e-6);
    }
  });
});
