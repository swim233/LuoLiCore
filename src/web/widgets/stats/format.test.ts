import { describe, expect, it } from 'vitest';
import {
  abbrCount,
  cacheRatio,
  failRatio,
  fmtDuration,
  purposeRows,
  replyTimes,
  sharesOf,
  splitTokens,
  unitParts,
} from './format';

describe('abbrCount：token 数的缩写（同 Telegram 回复尾部的写法）', () => {
  it('不到 1000 原样', () => {
    expect(abbrCount(0)).toBe('0');
    expect(abbrCount(135)).toBe('135');
    expect(abbrCount(999)).toBe('999');
  });
  it('1000 以上写 k，四舍五入到一位小数，小数是 0 不写', () => {
    expect(abbrCount(1000)).toBe('1K');
    expect(abbrCount(4096)).toBe('4.1K');
    expect(abbrCount(5000)).toBe('5K');
    expect(abbrCount(203792)).toBe('203.8K');
    expect(abbrCount(12560)).toBe('12.6K');
  });
  it('进位：四舍五入后到了 1000K 的写 M', () => {
    expect(abbrCount(999949)).toBe('999.9K');
    expect(abbrCount(999950)).toBe('1M');
    expect(abbrCount(1_000_000)).toBe('1M');
    expect(abbrCount(1_234_567)).toBe('1.2M');
    expect(abbrCount(12_500_000)).toBe('12.5M');
  });
  it('负数、小数、不是数的不出错', () => {
    expect(abbrCount(-5)).toBe('0');
    expect(abbrCount(1499.4)).toBe('1.5K');
    expect(abbrCount(Number.NaN)).toBe('0');
  });
});

describe('fmtDuration：耗时的写法', () => {
  it('不到 60 秒写一位小数的秒', () => {
    expect(fmtDuration(4200)).toBe('4.2 秒');
    expect(fmtDuration(18_600)).toBe('18.6 秒');
    expect(fmtDuration(1300)).toBe('1.3 秒');
    expect(fmtDuration(0)).toBe('0.0 秒');
    expect(fmtDuration(59_940)).toBe('59.9 秒');
  });
  it('一分钟以上写「x 分 y 秒」；四舍五入后够一分钟的也写分', () => {
    expect(fmtDuration(60_000)).toBe('1 分 0 秒');
    expect(fmtDuration(65_400)).toBe('1 分 5 秒');
    expect(fmtDuration(59_960)).toBe('1 分 0 秒');
    expect(fmtDuration(3_725_000)).toBe('62 分 5 秒');
  });
  it('不是有限的数、负数当 0', () => {
    expect(fmtDuration(NaN)).toBe('0.0 秒');
    expect(fmtDuration(-5)).toBe('0.0 秒');
  });
});

describe('sharesOf：占比', () => {
  it('一位小数，加起来正好 100', () => {
    expect(sharesOf([158_224, 44_490, 18_206])).toEqual([71.6, 20.1, 8.3]);
    for (const v of [[1, 1, 1], [1, 2, 4], [5, 3], [7], [0.1, 0.2, 0.7], [1, 1, 1, 1, 1, 1, 1]])
      expect(Math.round(sharesOf(v).reduce((a, b) => a + b, 0) * 10)).toBe(1000);
  });
  it('平分不够整时，多出的零点几依次给排在前面的', () => {
    expect(sharesOf([1, 1, 1])).toEqual([33.4, 33.3, 33.3]);
  });
  it('总数是 0 时全是 0；负数、不是数的当 0', () => {
    expect(sharesOf([0, 0, 0])).toEqual([0, 0, 0]);
    expect(sharesOf([-5, NaN, 10])).toEqual([0, 0, 100]);
  });
});

describe('cacheRatio、failRatio', () => {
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
  it('首段输出一个都没记时没有那一项；没有回复时整个没有', () => {
    const none = { firstOutputReplies: 0, firstOutputTotalMs: 0 };
    const one = replyTimes({ replies: 1, totalMs: 800, maxMs: 800, ...none });
    expect(one).toEqual({ averageMs: 800, maxMs: 800 });
    expect('firstOutputAverageMs' in one!).toBe(false);
    expect(replyTimes(undefined)).toBeUndefined();
    expect(replyTimes({ replies: 0, totalMs: 0, maxMs: 0, ...none })).toBeUndefined();
  });
});

describe('purposeRows：token 消耗分布', () => {
  it('回复、摘要、整理记忆、描述图片、合并记忆五行，占比是各自的输入加输出，加起来正好 100', () => {
    const rows = purposeRows({
      reply: { inputTokens: 150_201, outputTokens: 8_023 },
      summary: { inputTokens: 42_880, outputTokens: 1_610 },
      curate: { inputTokens: 17_548, outputTokens: 658 },
      caption: { inputTokens: 9_320, outputTokens: 1_184 },
      merge: { inputTokens: 6_300, outputTokens: 940 },
    });
    expect(rows.map((r) => r.label)).toEqual(['回复', '摘要', '整理记忆', '描述图片', '合并记忆']);
    expect(rows.map((r) => [r.input, r.output])).toEqual([
      [150_201, 8_023],
      [42_880, 1_610],
      [17_548, 658],
      [9_320, 1_184],
      [6_300, 940],
    ]);
    expect(rows.map((r) => r.share)).toEqual([66.3, 18.7, 7.6, 4.4, 3]);
    expect(Math.round(rows.reduce((n, r) => n + r.share, 0) * 10)).toBe(1000);
  });
  it('今天没有调用（或没给）：五行都是 0，占比都是 0', () => {
    for (const by of [undefined, {}, { reply: { inputTokens: 0, outputTokens: 0 } }]) {
      const rows = purposeRows(by);
      expect(rows).toHaveLength(5);
      expect(rows.every((r) => r.input === 0 && r.output === 0 && r.share === 0)).toBe(true);
    }
  });
  it('只有一种用途有调用：它是 100', () => {
    const rows = purposeRows({ summary: { inputTokens: 5, outputTokens: 1 } });
    expect(rows.map((r) => r.share)).toEqual([0, 100, 0, 0, 0]);
  });
  it('worker 的并在「回复」那一行里：仍是五行，加起来等于总数，占比照合并以后的算', () => {
    const rows = purposeRows({
      reply: { inputTokens: 80, cacheReadTokens: 50, outputTokens: 20 },
      worker: { inputTokens: 250, cacheReadTokens: 200, outputTokens: 50 },
      summary: { inputTokens: 90, outputTokens: 10 },
    });
    expect(rows.map((r) => [r.label, r.input, r.output])).toEqual([
      ['回复', 330, 70],
      ['摘要', 90, 10],
      ['整理记忆', 0, 0],
      ['描述图片', 0, 0],
      ['合并记忆', 0, 0],
    ]);
    expect(rows[0]).toMatchObject({ hit: 250, miss: 80, out: 70, share: 80 });
  });
  it('旧的核心服务没给描述图片、合并记忆：这两行按 0 算，别的三种照旧', () => {
    const rows = purposeRows({
      reply: { inputTokens: 90, outputTokens: 10 },
      summary: { inputTokens: 40, outputTokens: 10 },
      curate: { inputTokens: 40, outputTokens: 10 },
    });
    expect(rows.map((r) => [r.label, r.input + r.output])).toEqual([
      ['回复', 100],
      ['摘要', 50],
      ['整理记忆', 50],
      ['描述图片', 0],
      ['合并记忆', 0],
    ]);
    expect(rows.map((r) => r.share)).toEqual([50, 25, 25, 0, 0]);
  });
});

describe('splitTokens：命中缓存、未命中、输出', () => {
  it('未命中是输入减命中缓存', () => {
    expect(splitTokens({ inputTokens: 100, cacheReadTokens: 60, outputTokens: 7 })).toEqual({
      hit: 60,
      miss: 40,
      out: 7,
    });
  });
  it('命中缓存报得比输入多：最多算到输入，未命中不小于 0', () => {
    expect(splitTokens({ inputTokens: 100, cacheReadTokens: 130, outputTokens: 0 })).toEqual({
      hit: 100,
      miss: 0,
      out: 0,
    });
  });
  it('没给、负数当 0', () => {
    expect(splitTokens(undefined)).toEqual({ hit: 0, miss: 0, out: 0 });
    expect(splitTokens({ inputTokens: -1, outputTokens: Number.NaN })).toEqual({
      hit: 0,
      miss: 0,
      out: 0,
    });
  });
  it('消耗分布的每一行也分这三段', () => {
    const [reply] = purposeRows({
      reply: { inputTokens: 100, cacheReadTokens: 130, outputTokens: 5 },
    });
    expect([reply.hit, reply.miss, reply.out, reply.input]).toEqual([100, 0, 5, 100]);
  });
});

describe('unitParts：数和单位分开', () => {
  const parts = (s: string) => unitParts(s).map((p) => (p.unit ? `<${p.text}>` : p.text));
  it('K、M、%、秒是单位；千位的逗号、小数点不是', () => {
    expect(parts('231.9K')).toEqual(['231.9', '<K>']);
    expect(parts('1.2M')).toEqual(['1.2', '<M>']);
    expect(parts('69.4%')).toEqual(['69.4', '<%>']);
    expect(parts('3.2 秒')).toEqual(['3.2', '<秒>']);
    expect(parts('1,234')).toEqual(['1,234']);
  });
  it('「1 分 5 秒」里两个单位都是', () => {
    expect(parts('1 分 5 秒')).toEqual(['1', '<分>', '5', '<秒>']);
  });
  it('空串没有段', () => {
    expect(parts('')).toEqual([]);
  });
});
