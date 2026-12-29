import { describe, expect, it } from 'vitest';
import { personStats } from './detail-rules';

describe('资料卡里的字', () => {
  const NOW = new Date(2026, 11, 18, 20, 0).getTime();
  const at = (y: number, mo: number, d: number, h: number, mi: number) =>
    new Date(y, mo - 1, d, h, mi).toISOString();

  it('人的统计：说过话三行（数字带千分位）、没说过话一句', () => {
    expect(
      personStats(
        { messages: 1284, firstAt: at(2025, 11, 2, 20, 13), lastAt: at(2026, 12, 18, 19, 24) },
        NOW,
      ),
    ).toEqual(['此会话中 1,284 条消息', '首次发言 2025-11-02 20:13', '最近发言 今天 19:24']);
    expect(personStats({ messages: 0 }, NOW)).toEqual(['在此会话中尚未发言']);
    expect(personStats({ messages: 3, lastAt: at(2026, 12, 18, 9, 0) }, NOW)).toEqual([
      '此会话中 3 条消息',
      '最近发言 今天 09:00',
    ]);
  });
});
