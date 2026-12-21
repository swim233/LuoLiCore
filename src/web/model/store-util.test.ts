import { describe, expect, it } from 'vitest';
import { ApiError } from './api';
import { messageOf, reachText, secondsText, without } from './store-util';

describe('without', () => {
  it('去掉指定的键，别的键留着，原对象不动；没有这个键时内容不变', () => {
    const o: Record<string, number> = { a: 1, b: 2 };
    expect(without(o, 'a')).toEqual({ b: 2 });
    expect(o).toEqual({ a: 1, b: 2 });
    expect(without(o, 'c')).toEqual({ a: 1, b: 2 });
  });
});

describe('messageOf', () => {
  it('Error 取它的说明，别的转成字', () => {
    expect(messageOf(new Error('断了'))).toBe('断了');
    expect(messageOf('文字')).toBe('文字');
    expect(messageOf(404)).toBe('404');
  });
});

describe('reachText', () => {
  it('连接中断、核心服务回 400、不是 ApiError 的：写「核心服务未响应」', () => {
    expect(reachText(new ApiError('与核心服务的连接中断', 0))).toBe('核心服务未响应');
    expect(reachText(new ApiError('有项不合规', 400))).toBe('核心服务未响应');
    expect(reachText(new Error('x'))).toBe('核心服务未响应');
  });

  it('核心服务自己报的（503 正在退出等）：用它的说明', () => {
    expect(reachText(new ApiError('核心服务正在退出', 503))).toBe('核心服务正在退出');
  });
});

describe('secondsText', () => {
  it('毫秒换成秒，保留一位小数；负数当 0', () => {
    expect(secondsText(412)).toBe('0.4');
    expect(secondsText(812)).toBe('0.8');
    expect(secondsText(1250)).toBe('1.3');
    expect(secondsText(2049)).toBe('2.0');
    expect(secondsText(12_340)).toBe('12.3');
    expect(secondsText(-5)).toBe('0.0');
  });
});
