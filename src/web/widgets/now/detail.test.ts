import { describe, expect, it } from 'vitest';
import { paramRows, paramsValue } from './detail';

describe('paramsValue', () => {
  it('JSON 字符串解析成对象；截断了解析不了的原样', () => {
    expect(paramsValue('{"url":"a"}')).toEqual({ url: 'a' });
    expect(paramsValue('{"url":"aaa…')).toBe('{"url":"aaa…');
  });
  it('没有参数时是 undefined', () => {
    for (const v of [undefined, null, '', '{}', {}, [], '[]'])
      expect(paramsValue(v)).toBeUndefined();
  });
});

describe('paramRows', () => {
  it('对象一个键一行：字符串原样，别的写成紧凑的 JSON', () => {
    expect(paramRows({ q: '双子座\n流星雨', n: 3, on: false, o: { a: [1, 2] }, z: null })).toEqual([
      ['q', '双子座\n流星雨'],
      ['n', '3'],
      ['on', 'false'],
      ['o', '{"a":[1,2]}'],
      ['z', 'null'],
    ]);
  });
  it('不是对象的给整段', () => {
    expect(paramRows('{"url":"aaa…')).toBe('{"url":"aaa…');
    expect(paramRows([1, 2])).toBe('[1,2]');
    expect(paramRows(5)).toBe('5');
  });
});
