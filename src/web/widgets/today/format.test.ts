import { describe, expect, it } from 'vitest';
import {
  abbrCount,
  cacheRatio,
  dateLine,
  failRateLine,
  failRatio,
  fmtDuration,
  heroScale,
  pctText,
  purposeRows,
  sharesOf,
} from './format';

describe('abbrCount：token 数的缩写（同 Telegram 回复尾部的写法）', () => {
  it('不到 1000 原样', () => {
    expect(abbrCount(0)).toBe('0');
    expect(abbrCount(135)).toBe('135');
    expect(abbrCount(999)).toBe('999');
  });
  it('1000 以上写 k，四舍五入到一位小数，小数是 0 不写', () => {
    expect(abbrCount(1000)).toBe('1k');
    expect(abbrCount(4096)).toBe('4.1k');
    expect(abbrCount(5000)).toBe('5k');
    expect(abbrCount(203792)).toBe('203.8k');
    expect(abbrCount(12560)).toBe('12.6k');
  });
  it('进位：四舍五入后到了 1000k 的写 M', () => {
    expect(abbrCount(999949)).toBe('999.9k');
    expect(abbrCount(999950)).toBe('1M');
    expect(abbrCount(1_000_000)).toBe('1M');
    expect(abbrCount(1_234_567)).toBe('1.2M');
    expect(abbrCount(12_500_000)).toBe('12.5M');
  });
  it('负数、小数、不是数的不出错', () => {
    expect(abbrCount(-5)).toBe('0');
    expect(abbrCount(1499.4)).toBe('1.5k');
    expect(abbrCount(Number.NaN)).toBe('0');
  });
});

describe('heroScale：回复数的大字按位数缩一点', () => {
  it('4 位以内不缩', () => {
    for (const n of [0, 7, 52, 999, 1000, 1234, 9999]) expect(heroScale(n)).toBe(1);
  });
  it('5 位起缩（逗号也占宽度）', () => {
    expect(heroScale(12345)).toBe(0.82);
    expect(heroScale(99999)).toBe(0.82);
    expect(heroScale(123456)).toBe(0.69);
    expect(heroScale(1234567)).toBe(0.56);
  });
  it('位数越多越小、有下限；不是有限的数、负数当 0', () => {
    expect(heroScale(10 ** 12)).toBe(0.4);
    expect(heroScale(12345)).toBeGreaterThan(heroScale(123456));
    expect(heroScale(NaN)).toBe(1);
    expect(heroScale(-50000)).toBe(1);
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

describe('pctText', () => {
  it('一位小数的百分数', () => {
    expect(pctText(0.0545)).toBe('5.5%');
    expect(pctText(0.753)).toBe('75.3%');
    expect(pctText(0)).toBe('0.0%');
    expect(pctText(NaN)).toBe('0.0%');
  });
});

describe('dateLine：栏头里的日期', () => {
  it('月日、星期、服务器的时区', () => {
    expect(dateLine('2026-12-08', 'Asia/Singapore')).toBe(
      '12 月 8 日 · 周二 · 服务器时区 Asia/Singapore',
    );
    expect(dateLine('2026-12-06', 'UTC')).toBe('12 月 6 日 · 周日 · 服务器时区 UTC');
  });
  it('没有时区时不写后一段；认不出日期是空串', () => {
    expect(dateLine('2026-12-08', '')).toBe('12 月 8 日 · 周二');
    expect(dateLine('', 'UTC')).toBe('');
    expect(dateLine('12-08', 'UTC')).toBe('');
  });
});

describe('cacheRatio、failRatio', () => {
  it('缓存命中是命中 ÷ 输入，失败率是失败 ÷（回复 + 失败）；分母是 0 时是 0', () => {
    expect(cacheRatio(150, 200)).toBe(0.75);
    expect(cacheRatio(0, 0)).toBe(0);
    expect(failRatio(3, 52)).toBeCloseTo(3 / 55, 10);
    expect(pctText(failRatio(3, 52))).toBe('5.5%');
    expect(failRatio(0, 0)).toBe(0);
    expect(failRatio(2, 0)).toBe(1);
  });
});

describe('failRateLine：失败格下面那一句', () => {
  it('有回复或有失败时写失败率，一位小数', () => {
    expect(failRateLine(3, 50)).toBe('失败率 5.7%');
    expect(failRateLine(0, 12)).toBe('失败率 0.0%');
    expect(failRateLine(2, 0)).toBe('失败率 100.0%');
  });
  it('今天没有回复也没有失败（0 ÷ 0）：不写', () => {
    expect(failRateLine(0, 0)).toBeNull();
  });
});

describe('purposeRows：token 按用途', () => {
  it('回复、摘要、整理记忆三行，占比是各自的输入加输出，加起来正好 100', () => {
    const rows = purposeRows({
      reply: { inputTokens: 150_201, outputTokens: 8_023 },
      summary: { inputTokens: 42_880, outputTokens: 1_610 },
      curate: { inputTokens: 17_548, outputTokens: 658 },
    });
    expect(rows.map((r) => r.label)).toEqual(['回复', '摘要', '整理记忆']);
    expect(rows.map((r) => [r.input, r.output])).toEqual([
      [150_201, 8_023],
      [42_880, 1_610],
      [17_548, 658],
    ]);
    expect(rows.map((r) => r.share)).toEqual([71.6, 20.1, 8.3]);
    expect(Math.round(rows.reduce((n, r) => n + r.share, 0) * 10)).toBe(1000);
  });
  it('今天没有调用（或没给）：三行都是 0，占比都是 0', () => {
    for (const by of [undefined, {}, { reply: { inputTokens: 0, outputTokens: 0 } }]) {
      const rows = purposeRows(by);
      expect(rows).toHaveLength(3);
      expect(rows.every((r) => r.input === 0 && r.output === 0 && r.share === 0)).toBe(true);
    }
  });
  it('只有一种用途有调用：它是 100', () => {
    const rows = purposeRows({ summary: { inputTokens: 5, outputTokens: 1 } });
    expect(rows.map((r) => r.share)).toEqual([0, 100, 0]);
  });
});
