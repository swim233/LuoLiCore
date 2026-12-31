import { describe, expect, it } from 'vitest';
import type { StatsDay, StatsHistory, TodaySummary } from '../../model/types';
import { binUnit, cutsOf, markLeft, perHour, pickMarks, rangeBins, todayBins } from './bins';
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
const span = (r: Parameters<typeof rangeSpan>[0]) => rangeSpan(r, today.date, history.firstDate);
const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);

describe('rangeBins', () => {
  it('7 天：回复 3 小时一根', () => {
    const b = rangeBins(history, today, span('d7'), 'hours', 'reply', 15);
    expect(b.list).toHaveLength(56);
    expect(sum(b.list.map((x) => x.replies))).toBe(11);
    expect(b.now).toBe(53);
    expect(b.list[53].replies).toBe(4);
    expect(b.list[54].future).toBe(true);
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
    expect(b.marks.at(-1)).toMatchObject({ text: '本周' });
    expect(b.list.at(-1)!.replies).toBe(9);
    expect(sum(b.list.map((x) => x.replies))).toBe(12);
  });
  it('按月', () => {
    const b = rangeBins(history, today, span('all'), 'month', 'reply', 15);
    expect(b.texts).toEqual(['11 月', '12 月']);
    expect(b.list.map((x) => x.replies)).toEqual([1, 11]);
    expect(b.marks.map((m) => m.text)).toEqual(['11 月', '本月']);
  });
});

describe('todayBins', () => {
  const at = (pairs: Record<number, number>) => ({
    ...zero(),
    slots: Array.from({ length: 288 }, (_, i) => pairs[i] ?? 0),
    tokenHours: Array.from({ length: 24 }, (_, h) => tok(h === 9 ? 500 : 0)),
  });
  it('回复半小时一根，5 分钟的段落在自己的那一根里', () => {
    const b = todayBins(at({ 0: 1, 5: 2, 6: 3, 287: 4 }), 'reply', 2, 14, 30);
    expect(b.list).toHaveLength(48);
    expect(b.list.map((x) => x.replies).filter(Boolean)).toEqual([3, 3, 4]);
    expect(b.now).toBe(29);
    expect(b.list.map((x) => x.future).indexOf(true)).toBe(30);
    expect(b.texts[29]).toBe('14:30–15:00');
    expect(b.texts[47]).toBe('23:30–24:00');
  });
  it('每 20 分钟一根：14:20 落在 14:20–14:40 那一根', () => {
    const b = todayBins(at({ 3: 1, 4: 2, 7: 5, 8: 9 }), 'reply', 3, 14, 20);
    expect(b.list).toHaveLength(72);
    expect(b.list.slice(0, 3).map((x) => x.replies)).toEqual([1, 7, 9]);
    expect(b.texts[b.now]).toBe('14:20–14:40');
  });
  it('token 一小时一根', () => {
    const b = todayBins(at({}), 'token', 1, 9, 59);
    expect(b.list).toHaveLength(24);
    expect(b.now).toBe(9);
    expect(b.list[9].tokens.inputTokens).toBe(500);
  });
  it('服务少给几项时按 0 算', () => {
    const b = todayBins({ ...zero(), slots: [2], tokenHours: [] }, 'reply', 3, 0, 0);
    expect(sum(b.list.map((x) => x.replies))).toBe(2);
  });
});

describe('两种分法一起切', () => {
  it('半小时一根和 20 分钟一根：每小时切成四截，中间那根由两边各出一截', () => {
    const cuts = cutsOf([0, 30, 60], [0, 20, 40, 60]);
    expect(cuts.map((c) => [c.i, c.j])).toEqual([
      [0, 0],
      [0, 1],
      [1, 1],
      [1, 2],
    ]);
    expect(cuts[1].a[0]).toBeCloseTo(2 / 3);
    expect(cuts[1].b).toEqual([0, 0.5]);
    expect(cuts[2].b).toEqual([0.5, 1]);
  });
  it('按周和每天：头一周、今天这一周不满七天，也一天一截，不多不少', () => {
    const week = rangeBins(history, today, span('d30'), 'week', 'reply', 15);
    const days = rangeBins(history, today, span('d30'), 'day', 'reply', 15);
    const cuts = cutsOf(week.edges, days.edges);
    expect(cuts.map((c) => c.j)).toEqual(days.list.map((_, j) => j));
    expect(cuts.every((c) => c.b[0] === 0 && c.b[1] === 1)).toBe(true);
    const sums = week.list.map((_, i) =>
      sum(cuts.filter((c) => c.i === i).map((c) => days.list[c.j].replies)),
    );
    expect(sums).toEqual(week.list.map((b) => b.replies));
  });
});

describe('时间轴上写哪几个', () => {
  const days = (n: number) => Array.from({ length: n }, (_, i) => ({ at: i, text: '12-01' }));
  it('一定写最后一个，往回隔同样多个写一个；最后一个往里收了也不漏', () => {
    expect(pickMarks(days(30), 30, 300, 60, () => 30)).toEqual([1, 8, 15, 22, 29]);
  });
  it('放得下就全写；字很宽时隔得更开，不重叠', () => {
    expect(pickMarks(days(30), 30, 600, 60, () => 20)).toEqual([
      2, 5, 8, 11, 14, 17, 20, 23, 26, 29,
    ]);
    expect(pickMarks(days(7), 7, 700, 60, () => 30)).toHaveLength(7);
    expect(pickMarks(days(7), 7, 700, 60, () => 120)).toEqual([0, 2, 4, 6]);
  });
  it('两头的字不伸出图', () => {
    expect(markLeft({ at: 0, text: '00:00', mid: true }, 24, 240, 30)).toBe(0);
    expect(markLeft({ at: 24, text: '24:00', mid: true }, 24, 240, 30)).toBe(210);
    expect(markLeft({ at: 12, text: '12:00', mid: true }, 24, 240, 30)).toBe(105);
  });
});

describe('一根代表多久', () => {
  it('今天：整页的回复固定每小时 3 根，卡片按宽度 2 到 4 根，token 都是 1 根', () => {
    expect([200, 800, 1400].map((w) => perHour('reply', true, w))).toEqual([3, 3, 3]);
    expect([268, 354, 389, 513, 514].map((w) => perHour('reply', false, w))).toEqual([
      2, 2, 3, 3, 4,
    ]);
    expect([perHour('token', false, 900), perHour('token', true, 900)]).toEqual([1, 1]);
  });
  it('更长的：7 天按几小时，再长每天一根，一根不到 5.2 宽时按周、按月', () => {
    const days = (n: number) => ({ from: 1, to: n, first: 1 });
    expect(binUnit('d7', days(7), 300)).toBe('hours');
    expect(binUnit('all', days(10), 300)).toBe('hours');
    expect(binUnit('all', days(11), 300)).toBe('day');
    expect(binUnit('d90', days(90), 468)).toBe('day');
    expect(binUnit('d90', days(90), 467)).toBe('week');
    expect(binUnit('all', days(900), 467)).toBe('month');
  });
});
