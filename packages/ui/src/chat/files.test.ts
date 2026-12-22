import { describe, expect, it } from 'vitest';
import { albumRows, fitBox } from './file-rules';

describe('相册的排法', () => {
  it('每行几格按张数定，一行 6 份宽、每格占的份数要能整除', () => {
    expect(albumRows(1)).toEqual([1]);
    expect(albumRows(2)).toEqual([2]);
    expect(albumRows(3)).toEqual([1, 2]);
    expect(albumRows(5)).toEqual([2, 3]);
    expect(albumRows(7)).toEqual([1, 3, 3]);
    expect(albumRows(10)).toEqual([1, 3, 3, 3]);
    for (let n = 1; n <= 10; n++) {
      const rows = albumRows(n);
      expect(rows.reduce((a, b) => a + b, 0)).toBe(n);
      for (const k of rows) expect(6 % k).toBe(0);
    }
  });
});

describe('放进方框里', () => {
  it('宽高已知时按原来的比例，只缩小不放大', () => {
    expect(fitBox(640, 360, 300, [16, 9])).toEqual({ width: 300, height: 169 });
    expect(fitBox(100, 50, 300, [16, 9])).toEqual({ width: 100, height: 50 });
    expect(fitBox(720, 1280, 300, [16, 9])).toEqual({ width: 169, height: 300 });
  });
  it('宽高不知道时按默认的比例放到刚好填满方框', () => {
    expect(fitBox(undefined, undefined, 300, [16, 9])).toEqual({ width: 300, height: 169 });
    expect(fitBox(0, 0, 160, [4, 3])).toEqual({ width: 160, height: 120 });
    expect(fitBox(640, undefined, 300, [9, 16])).toEqual({ width: 169, height: 300 });
  });
});
