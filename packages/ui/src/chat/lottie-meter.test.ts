import { describe, expect, it } from 'vitest';
import { countingStringify, createMeter } from './lottie-meter';

function setup() {
  const meter = createMeter(10);
  const log = { reports: 0 };
  meter.onOver(() => log.reports++);
  return { meter, log };
}

describe('createMeter', () => {
  it('到上限为止，走完一圈重新数', () => {
    const { meter, log } = setup();
    for (let lap = 0; lap < 3; lap++) {
      meter.add(4);
      meter.add(6);
      meter.lap();
    }
    expect(log.reports).toBe(0);
    expect(meter.over).toBe(false);
  });
  it('超了抛错、只报一次，之后清零也不放行', () => {
    const { meter, log } = setup();
    meter.add(10);
    expect(() => meter.add(1)).toThrow();
    meter.lap();
    expect(() => meter.add(1)).toThrow();
    expect(() => meter.add(0)).toThrow();
    expect(log.reports).toBe(1);
    expect(meter.over).toBe(true);
  });
});

describe('countingStringify', () => {
  it('结果照旧，每 50 个字符记 1，不足的算 1；没有结果的不记', () => {
    const added: number[] = [];
    const stringify = countingStringify(
      (v: unknown): string | undefined => JSON.stringify(v),
      (n) => added.push(n),
    );
    expect(stringify('a')).toBe('"a"');
    stringify('a'.repeat(48));
    stringify('a'.repeat(49));
    expect(stringify(undefined)).toBeUndefined();
    expect(added).toEqual([1, 1, 2]);
  });
});
