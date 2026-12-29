import { describe, expect, it } from 'vitest';
import {
  abbrCount,
  cacheRatio,
  failRatio,
  purposeRows,
  replyTimes,
  sharesOf,
  splitTokens,
} from './format';

describe('abbrCount：token 数的缩写（同 Telegram 回复尾部的写法）', () => {
  it('1000 以上写 k，四舍五入到一位小数，小数是 0 不写', () => {
    expect(abbrCount(1000)).toBe('1K');
    expect(abbrCount(4096)).toBe('4.1K');
    expect(abbrCount(5000)).toBe('5K');
    expect(abbrCount(203792)).toBe('203.8K');
    expect(abbrCount(12560)).toBe('12.6K');
  });
});

describe('sharesOf：占比', () => {
  it('一位小数，加起来正好 100', () => {
    expect(sharesOf([158_224, 44_490, 18_206])).toEqual([71.6, 20.1, 8.3]);
    for (const v of [[1, 1, 1], [1, 2, 4], [5, 3], [7], [0.1, 0.2, 0.7], [1, 1, 1, 1, 1, 1, 1]])
      expect(Math.round(sharesOf(v).reduce((a, b) => a + b, 0) * 10)).toBe(1000);
  });
});

describe('cacheRatio、failRatio', () => {
  it('命中缓存报得比输入多：最多算到输入，比例不超过 100%', () => {
    expect(cacheRatio(240, 200)).toBe(1);
    expect(cacheRatio(5, 0)).toBe(0);
  });
  it('缓存命中是命中 ÷ 输入，失败率是失败 ÷（回复 + 失败）；分母是 0 时是 0', () => {
    expect(cacheRatio(150, 200)).toBe(0.75);
    expect(cacheRatio(0, 0)).toBe(0);
    expect(failRatio(3, 52)).toBeCloseTo(3 / 55, 10);
    expect(failRatio(0, 0)).toBe(0);
    expect(failRatio(2, 0)).toBe(1);
  });
});

describe('replyTimes：耗时的合计除成平均', () => {
  it('平均四舍五入到整数毫秒，首段输出只除以记了的回复数，最长原样', () => {
    // 7001 ÷ 3 = 2333.67，901 ÷ 2 = 450.5
    expect(
      replyTimes({
        replies: 3,
        totalMs: 7001,
        maxMs: 4001,
        firstOutputReplies: 2,
        firstOutputTotalMs: 901,
      }),
    ).toEqual({ averageMs: 2334, maxMs: 4001, firstOutputAverageMs: 451 });
  });
});

describe('purposeRows：token 消耗分布', () => {
  it('回复、摘要、整理记忆、描述图片、合并往事、生成标题和摘要六行，占比是各自的输入加输出，加起来正好 100', () => {
    const rows = purposeRows({
      reply: { inputTokens: 150_201, outputTokens: 8_023 },
      summary: { inputTokens: 42_880, outputTokens: 1_610 },
      curate: { inputTokens: 17_548, outputTokens: 658 },
      caption: { inputTokens: 9_320, outputTokens: 1_184 },
      merge: { inputTokens: 6_300, outputTokens: 940 },
      title: { inputTokens: 2_310, outputTokens: 80 },
    });
    expect(rows.map((r) => r.label)).toEqual([
      '回复',
      '摘要',
      '整理记忆',
      '描述图片',
      '合并往事',
      '生成标题和摘要',
    ]);
    expect(rows.map((r) => [r.input, r.output])).toEqual([
      [150_201, 8_023],
      [42_880, 1_610],
      [17_548, 658],
      [9_320, 1_184],
      [6_300, 940],
      [2_310, 80],
    ]);
    expect(rows.map((r) => r.share)).toEqual([65.6, 18.5, 7.5, 4.4, 3, 1]);
    expect(Math.round(rows.reduce((n, r) => n + r.share, 0) * 10)).toBe(1000);
  });
});

describe('splitTokens：命中缓存、未命中、输出', () => {
  it('命中缓存报得比输入多：最多算到输入，未命中不小于 0', () => {
    expect(splitTokens({ inputTokens: 100, cacheReadTokens: 130, outputTokens: 0 })).toEqual({
      hit: 100,
      miss: 0,
      out: 0,
    });
  });
});
