import { describe, expect, it } from 'vitest';
import type { TodaySummary } from '../model/types';
import { applyTodayPreset, presetNow } from './today-preset';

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
    title: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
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
describe('数据统计的数据档位', () => {
  it('「实际」原样返回，现在是几点照核心服务的时区', () => {
    expect(applyTodayPreset(base, 'actual')).toBe(base);
    expect(presetNow('actual')).toBeNull();
  });
});
