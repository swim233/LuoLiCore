import { describe, expect, it } from 'vitest';
import type { TodaySummary } from '../model/types';
import { applyTodayPreset, presetHour } from './today-preset';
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
  conversations: [{ id: 'c1', title: '读书会', replies: 43 }],
  hours: Array.from({ length: 24 }, (_, h) => (h === 0 ? 43 : 0)),
};
const PRESETS: TodayPreset[] = ['sample', 'none', 'h0', 'h23'];

describe('今日概况的数据档位', () => {
  it('「实际」原样返回，现在是几点照服务器的时区', () => {
    expect(applyTodayPreset(base, 'actual')).toBe(base);
    expect(presetHour('actual')).toBeNull();
  });
  it('别的档位：24 项每小时的回复数，回复数等于各小时之和，别的项照原样', () => {
    for (const p of PRESETS) {
      const t = applyTodayPreset(base, p);
      expect(t.hours).toHaveLength(24);
      expect(t.replies).toBe(t.hours.reduce((a, b) => a + b, 0));
      expect({ ...t, hours: 0, replies: 0 }).toEqual({ ...base, hours: 0, replies: 0 });
    }
  });
  it('示例是 demo 里的那一天：现在 19 点，合计 51', () => {
    const t = applyTodayPreset(base, 'sample');
    expect(t.replies).toBe(51);
    expect(presetHour('sample')).toBe(19);
    expect(t.hours.slice(20).every((v) => v === 0)).toBe(true);
  });
  it('无回复：一次都没有，现在几点照实际', () => {
    expect(applyTodayPreset(base, 'none').replies).toBe(0);
    expect(presetHour('none')).toBeNull();
  });
  it('0 点：现在是 0 点，这一小时 3 次', () => {
    const t = applyTodayPreset(base, 'h0');
    expect(presetHour('h0')).toBe(0);
    expect(t.hours[0]).toBe(3);
    expect(t.replies).toBe(3);
  });
  it('23 点：现在是 23 点，最多的在 21、22 点', () => {
    const t = applyTodayPreset(base, 'h23');
    expect(presetHour('h23')).toBe(23);
    const max = Math.max(...t.hours);
    expect([21, 22]).toContain(t.hours.indexOf(max));
    expect(t.hours.slice(0, 23).every((v) => v <= max)).toBe(true);
    expect(t.hours[23]).toBeGreaterThan(0);
  });
  it('返回的是新数组：改它不会动档位的数据', () => {
    const a = applyTodayPreset(base, 'sample');
    a.hours[0] = 99;
    expect(applyTodayPreset(base, 'sample').hours[0]).toBe(0);
  });
});
