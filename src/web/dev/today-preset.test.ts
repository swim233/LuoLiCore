import { describe, expect, it } from 'vitest';
import type { TodaySummary } from '../model/types';
import { applyTodayPreset, presetNow, splitHour } from './today-preset';
import type { TodayPreset } from './today-preset';

const base: TodaySummary = {
  date: '2026-11-28',
  timeZone: 'Asia/Shanghai',
  since: '2026-11-27T16:00:00.000Z',
  replies: 43,
  failedReplies: 2,
  inputTokens: 200_000,
  cacheReadTokens: 150_000,
  outputTokens: 10_000,
  tokensByPurpose: {
    reply: { inputTokens: 150_000, cacheReadTokens: 120_000, outputTokens: 8_000 },
    summary: { inputTokens: 40_000, cacheReadTokens: 30_000, outputTokens: 1_500 },
    curate: { inputTokens: 10_000, cacheReadTokens: 0, outputTokens: 500 },
    caption: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
    merge: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
    worker: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
  },
  replyTiming: {
    replies: 43,
    totalMs: 180_600,
    maxMs: 18_600,
    firstOutputReplies: 40,
    firstOutputTotalMs: 52_000,
  },
  conversations: [
    {
      id: 'c1',
      title: '读书会',
      replies: 43,
      inputTokens: 190_000,
      cacheReadTokens: 150_000,
      outputTokens: 9_500,
    },
    {
      id: 'c2',
      title: '只有 token',
      replies: 0,
      inputTokens: 10_000,
      cacheReadTokens: 0,
      outputTokens: 500,
    },
  ],
  slots: Array.from({ length: 288 }, (_, i) => (i === 0 ? 43 : 0)),
  tokenHours: Array.from({ length: 24 }, (_, h) =>
    h === 0
      ? { inputTokens: 200_000, cacheReadTokens: 150_000, outputTokens: 10_000 }
      : { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
  ),
  callsBeforeToday: 120,
};
const PRESETS: TodayPreset[] = ['sample', 'h0', 'h23'];
/** 每小时的回复数：每个钟点的 12 段加起来 */
const hoursOf = (t: TodaySummary) =>
  Array.from({ length: 24 }, (_, h) =>
    t.slots.slice(h * 12, h * 12 + 12).reduce((a, b) => a + b, 0),
  );

describe('数据统计的数据档位', () => {
  it('「实际」原样返回，现在是几点照核心服务的时区', () => {
    expect(applyTodayPreset(base, 'actual')).toBe(base);
    expect(presetNow('actual')).toBeNull();
  });
  it('别的档位：288 项每 5 分钟的回复数，都是非负整数，加起来等于回复数，别的项照原样', () => {
    for (const p of PRESETS) {
      const t = applyTodayPreset(base, p);
      expect(t.slots).toHaveLength(288);
      expect(t.slots.every((v) => Number.isInteger(v) && v >= 0)).toBe(true);
      expect(t.replies).toBe(t.slots.reduce((a, b) => a + b, 0));
      const changed = {
        slots: 0,
        tokenHours: 0,
        replies: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        tokensByPurpose: 0,
        conversations: 0,
      };
      expect({ ...t, ...changed }).toEqual({ ...base, ...changed });
      // 各会话的回复数照原样，只有 token 跟着总数重分
      expect(t.conversations.map((c) => [c.id, c.title, c.replies])).toEqual(
        base.conversations.map((c) => [c.id, c.title, c.replies]),
      );
    }
  });
  it('示例是 demo 里的那一天：现在 19 点，合计 51', () => {
    const t = applyTodayPreset(base, 'sample');
    expect(t.replies).toBe(51);
    expect(presetNow('sample')).toEqual({ hour: 19, minute: 40 });
    expect(
      hoursOf(t)
        .slice(20)
        .every((v) => v === 0),
    ).toBe(true);
  });
  it('无回复：新的一天刚开始，数全是 0（token 按用途也是），没有耗时、没有各会话，现在几点照实际', () => {
    const t = applyTodayPreset(base, 'none');
    expect(t.replies).toBe(0);
    expect(t.failedReplies).toBe(0);
    expect([t.inputTokens, t.cacheReadTokens, t.outputTokens]).toEqual([0, 0, 0]);
    expect(Object.values(t.tokensByPurpose).every((v) => !v.inputTokens && !v.outputTokens)).toBe(
      true,
    );
    expect(t.replyTiming).toBeUndefined();
    expect(t.conversations).toEqual([]);
    expect(presetNow('none')).toBeNull();
    expect(t.slots).toHaveLength(288);
    expect(t.slots.every((v) => v === 0)).toBe(true);
    expect(t.tokenHours).toHaveLength(24);
    expect(t.tokenHours.every((v) => !v.inputTokens && !v.cacheReadTokens && !v.outputTokens)).toBe(
      true,
    );
  });
  it('0 点：现在是 0 点，这一小时 3 次', () => {
    const t = applyTodayPreset(base, 'h0');
    expect(presetNow('h0')).toEqual({ hour: 0, minute: 40 });
    expect(hoursOf(t)[0]).toBe(3);
    expect(t.replies).toBe(3);
  });
  it('23 点：现在是 23 点，最多的在 21、22 点', () => {
    const t = applyTodayPreset(base, 'h23');
    expect(presetNow('h23')).toEqual({ hour: 23, minute: 40 });
    const hours = hoursOf(t);
    expect([21, 22]).toContain(hours.indexOf(Math.max(...hours)));
    expect(hours[23]).toBeGreaterThan(0);
  });
  it('每小时的 token、总数、按用途的六项、各会话的四处对得上，命中缓存不比输入多，各档位都是', () => {
    for (const p of PRESETS) {
      const t = applyTodayPreset(base, p);
      expect(t.tokenHours).toHaveLength(24);
      for (const key of ['inputTokens', 'cacheReadTokens', 'outputTokens'] as const) {
        expect(t.tokenHours.every((v) => Number.isInteger(v[key]) && v[key] >= 0)).toBe(true);
        expect(t.tokenHours.reduce((a, v) => a + v[key], 0)).toBe(t[key]);
        const purposes = Object.values(t.tokensByPurpose);
        expect(purposes.every((v) => Number.isInteger(v[key]) && v[key] >= 0)).toBe(true);
        expect(purposes.reduce((a, v) => a + v[key], 0)).toBe(t[key]);
        expect(t.conversations.every((v) => Number.isInteger(v[key]) && v[key] >= 0)).toBe(true);
        expect(t.conversations.reduce((a, v) => a + v[key], 0)).toBe(t[key]);
      }
      for (const v of [...t.tokenHours, ...Object.values(t.tokensByPurpose), ...t.conversations])
        expect(v.cacheReadTokens).toBeLessThanOrEqual(v.inputTokens);
    }
  });
  it('有回复的小时都有 token，现在之后的没有；示例和 23 点里还有没有回复但有 token 的小时', () => {
    for (const p of PRESETS) {
      const { hour } = presetNow(p)!;
      const t = applyTodayPreset(base, p);
      const hours = hoursOf(t);
      t.tokenHours.forEach((v, h) => {
        if (hours[h] > 0) expect(v.inputTokens).toBeGreaterThan(0);
        if (h > hour) expect(v.inputTokens + v.outputTokens).toBe(0);
      });
      const quiet = t.tokenHours.filter((v, h) => v.inputTokens > 0 && hours[h] === 0);
      expect(quiet.length > 0).toBe(p !== 'h0');
    }
  });
  it('「现在」那一小时只分到现在的分钟为止：40 分落在第 8 段，后面的段是 0', () => {
    for (const p of PRESETS) {
      const now = presetNow(p)!;
      const t = applyTodayPreset(base, p);
      const rest = t.slots.slice(now.hour * 12 + 9, now.hour * 12 + 12);
      expect(rest).toEqual([0, 0, 0]);
      // 现在之后的钟点没有数
      expect(t.slots.slice((now.hour + 1) * 12).every((v) => v === 0)).toBe(true);
    }
  });
  it('分得不是每段一样，且是确定的：同样的档位每次分出一样的', () => {
    const a = applyTodayPreset(base, 'sample').slots;
    expect(applyTodayPreset(base, 'sample').slots).toEqual(a);
    const hour = a.slice(15 * 12, 15 * 12 + 12);
    expect(new Set(hour).size).toBeGreaterThan(1);
  });
  it('返回的是新数组：改它不会动档位的数据', () => {
    const a = applyTodayPreset(base, 'sample');
    a.slots[0] = 99;
    a.tokenHours[1].inputTokens = 99;
    const again = applyTodayPreset(base, 'sample');
    expect(again.slots[0]).toBe(0);
    expect(again.tokenHours[1].inputTokens).toBe(0);
  });
});

describe('splitHour：把一小时的回复分到 5 分钟段里', () => {
  it('合计正好是 n，长度是段数，都是非负整数', () => {
    for (const n of [0, 1, 2, 5, 9, 23]) {
      for (const count of [1, 9, 12]) {
        for (const hour of [0, 7, 19]) {
          const s = splitHour(n, count, hour);
          expect(s).toHaveLength(count);
          expect(s.reduce((a, b) => a + b, 0)).toBe(n);
          expect(s.every((v) => Number.isInteger(v) && v >= 0)).toBe(true);
        }
      }
    }
  });
  it('确定的：同样的输入同样的输出；不同的钟点分法不同', () => {
    expect(splitHour(6, 12, 8)).toEqual(splitHour(6, 12, 8));
    expect(splitHour(6, 12, 8)).not.toEqual(splitHour(6, 12, 9));
  });
  it('一段也没有（count 是 0）时没有东西可分', () => {
    expect(splitHour(5, 0, 3)).toEqual([]);
  });
});
