import { describe, expect, it } from 'vitest';
import type { StatsDay, StatsHistory, TodaySummary } from '../../model/types';
import { axisLabels, binEvery, binUnit, rangeBins, sinceText } from './bins';
import { rangeSpan } from './range';
import { zero } from './useStats';

const tok = (inputTokens: number) => ({ inputTokens, cacheReadTokens: 0, outputTokens: 0 });
function day(date: string, replies: number, hours = false): StatsDay {
  const h = Array.from({ length: 24 }, (_, i) => (i === 7 ? replies : 0));
  return {
    date,
    replies,
    failedReplies: 0,
    tokensByPurpose: {
      reply: tok(replies * 100),
      summary: tok(1),
      curate: tok(0),
      caption: tok(0),
      merge: tok(0),
      worker: tok(0),
      title: tok(0),
    },
    conversations: [],
    ...(hours ? { hours: { replies: h, tokens: h.map((n) => tok(n * 100)) } } : {}),
  };
}
const history: StatsHistory = {
  date: '2026-12-22',
  timeZone: 'UTC',
  callsBeforeToday: 0,
  firstDate: '2026-11-01',
  conversations: [],
  days: [day('2026-11-01', 1), day('2026-12-16', 2, true), day('2026-12-21', 5, true)],
};
const slots = Array.from({ length: 288 }, () => 0);
slots[15 * 12 + 1] = 4;
const today: TodaySummary = {
  ...zero(),
  date: '2026-12-22',
  replies: 4,
  inputTokens: 400,
  slots,
};
const span = (r: Parameters<typeof rangeSpan>[0], first = history.firstDate) =>
  rangeSpan(r, today.date, first);
const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);

describe('binUnit', () => {
  it('按一天占的宽降到周、月', () => {
    expect(binUnit('d7', span('d7'), 400)).toBe('hours');
    expect(binUnit('d30', span('d30'), 370)).toBe('day');
    expect(binUnit('d90', span('d90'), 370)).toBe('week');
    expect(binUnit('d90', span('d90'), 1300)).toBe('day');
    expect(binUnit('all', span('all', '2024-01-01'), 370)).toBe('month');
  });
  it('全部不到 11 天时按几小时一根', () => {
    expect(binUnit('all', span('all', '2026-12-13'), 370)).toBe('hours');
    expect(binUnit('all', span('all', '2026-12-12'), 370)).toBe('day');
  });
  it('一根代表多久的说法', () => {
    expect(binEvery('hours', 'reply')).toBe('每 3 小时一根');
    expect(binEvery('hours', 'token')).toBe('每 6 小时一根');
    expect(binEvery('day', 'reply')).toBe('每天一根');
    expect(binEvery('month', 'token')).toBe('每月一根');
  });
});

describe('rangeBins', () => {
  it('7 天：回复 3 小时一根', () => {
    const b = rangeBins(history, today, span('d7'), 'hours', 'reply', 15);
    expect(b.list).toHaveLength(56);
    expect(sum(b.list.map((x) => x.replies))).toBe(11);
    expect(b.now).toBe(53);
    expect(b.list[53].replies).toBe(4);
    expect(b.list[54].future).toBe(true);
    expect(b.seps).toEqual([8, 16, 24, 32, 40, 48]);
    expect(b.texts[2]).toBe('12-16 06:00–09:00');
    expect(b.marks.map((m) => m.text)).toEqual([
      '12-16',
      '12-17',
      '12-18',
      '12-19',
      '12-20',
      '12-21',
      '今天',
    ]);
  });
  it('7 天：token 6 小时一根', () => {
    const b = rangeBins(history, today, span('d7'), 'hours', 'token', 15);
    expect(b.list).toHaveLength(28);
    expect(b.list[1].tokens.inputTokens).toBe(200);
  });
  it('每天一根：各根加起来等于总数，有记录以前留空', () => {
    const b = rangeBins(history, today, span('d90'), 'day', 'reply', 15);
    expect(b.list).toHaveLength(90);
    expect(sum(b.list.map((x) => x.replies))).toBe(12);
    expect(b.first).toBe(38);
    expect(b.list[37].has).toBe(false);
    expect(b.now).toBe(89);
    expect(b.texts[89]).toBe('12-22 周二');
    expect(sum(b.list.map((x) => x.tokens.inputTokens))).toBe(803 + 400);
  });
  it('按周：周一开头，头一周只算范围里的日子', () => {
    const b = rangeBins(history, today, span('all'), 'week', 'reply', 15);
    expect(b.texts[0]).toBe('11-01');
    expect(b.texts[1]).toBe('11-02–11-08');
    expect(b.texts.at(-1)).toBe('12-21–12-22');
    expect(b.marks.at(-1)).toMatchObject({ text: '本周', now: true });
    expect(b.list.at(-1)!.replies).toBe(9);
    expect(sum(b.list.map((x) => x.replies))).toBe(12);
  });
  it('按月', () => {
    const b = rangeBins(history, today, span('all'), 'month', 'reply', 15);
    expect(b.texts).toEqual(['11 月', '12 月']);
    expect(b.list.map((x) => x.replies)).toEqual([1, 11]);
    expect(b.marks.map((m) => m.text)).toEqual(['11 月', '本月']);
  });
  it('跨年写上年份', () => {
    const t = { ...today, date: '2027-01-02' };
    const b = rangeBins(history, t, rangeSpan('d30', t.date, history.firstDate), 'day', 'reply', 1);
    expect(b.texts.at(-1)).toBe('2027-01-02 周六');
    expect(sinceText(rangeSpan('d90', t.date, '2026-11-01'))).toBe('2026 年 11 月 1 日起有记录');
  });
});

describe('axisLabels', () => {
  it('从最后一个往回隔够宽才写，不重叠、不出图', () => {
    const b = rangeBins(history, today, span('d30'), 'day', 'reply', 15);
    const left = 30,
      width = 400,
      cell = (width - left) / b.list.length;
    const labels = axisLabels(b.marks, left, cell, width, 44);
    expect(labels.at(-1)).toMatchObject({ text: '今天', now: true });
    for (let i = 1; i < labels.length; i++)
      expect(labels[i].x - labels[i - 1].x).toBeGreaterThanOrEqual(36);
    for (const l of labels) expect(l.x).toBeLessThanOrEqual(width);
  });
});
