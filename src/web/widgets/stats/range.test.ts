import { describe, expect, it } from 'vitest';
import type { StatsDay, StatsHistory, TodaySummary } from '../../model/types';
import {
  averageCount,
  averageDays,
  dayNumber,
  emptyText,
  isRangeKey,
  mergeRange,
  rangeLine,
  rangeSpan,
  rankOf,
  rankLabel,
  matchedBasis,
} from './range';
import type { StatsView } from './range';
import { purposeRows } from './format';
import { zero } from './useStats';

const tok = (inputTokens: number, cacheReadTokens: number, outputTokens: number) => ({
  inputTokens,
  cacheReadTokens,
  outputTokens,
});
const none = () => tok(0, 0, 0);
function day(date: string, replies: number, extra: Partial<StatsDay> = {}): StatsDay {
  return {
    date,
    replies,
    failedReplies: 0,
    tokensByPurpose: {
      reply: tok(replies * 100, replies * 50, replies * 10),
      summary: none(),
      curate: none(),
      caption: none(),
      merge: none(),
      worker: none(),
      title: none(),
    },
    conversations: [],
    ...extra,
  };
}
const history: StatsHistory = {
  date: '2026-12-22',
  timeZone: 'Asia/Singapore',
  callsBeforeToday: 9,
  firstDate: '2026-11-01',
  conversations: [{ id: 'a', title: '旧名' }, { id: 'b' }],
  days: [
    day('2026-11-01', 1, { conversations: [[1, 1, 100, 50, 10]] }),
    day('2026-12-15', 2),
    day('2026-12-16', 3, {
      failedReplies: 1,
      conversations: [[0, 3, 300, 150, 30]],
      replyTiming: {
        replies: 3,
        totalMs: 9000,
        maxMs: 8000,
        firstOutputReplies: 2,
        firstOutputTotalMs: 800,
      },
    }),
  ],
};
const today: TodaySummary = {
  ...zero(),
  date: '2026-12-22',
  replies: 4,
  failedReplies: 2,
  ...tok(400, 200, 40),
  tokensByPurpose: {
    reply: tok(400, 200, 40),
    summary: none(),
    curate: none(),
    caption: none(),
    merge: none(),
    worker: none(),
    title: none(),
  },
  replyTiming: {
    replies: 4,
    totalMs: 4000,
    maxMs: 2000,
    firstOutputReplies: 1,
    firstOutputTotalMs: 100,
  },
  conversations: [
    { id: 'b', title: '乙', replies: 3, ...tok(300, 150, 30) },
    { id: 'a', title: '新名', replies: 1, ...tok(100, 50, 10) },
  ],
};
const span = (r: Parameters<typeof rangeSpan>[0]) => rangeSpan(r, '2026-12-22', history.firstDate);

describe('rangeSpan', () => {
  it('7、30、90 天含今天往回数', () => {
    expect(span('d7').from).toBe(dayNumber('2026-12-16'));
    expect(span('d30').from).toBe(dayNumber('2026-11-23'));
    expect(span('d90').from).toBe(dayNumber('2026-09-24'));
    expect(span('d90').first).toBe(dayNumber('2026-11-01'));
  });
  it('全部从有记录的第一天起；没有历史时只有今天', () => {
    expect(span('all').from).toBe(dayNumber('2026-11-01'));
    expect(rangeSpan('all', '2026-12-22').from).toBe(dayNumber('2026-12-22'));
  });
});

describe('mergeRange', () => {
  it('过去各天加今天', () => {
    const v = mergeRange(history, today, span('d7'));
    expect(v.replies).toBe(7);
    expect(v.failedReplies).toBe(3);
    expect(v.inputTokens).toBe(700);
    expect(v.tokensByPurpose.reply).toEqual(tok(700, 350, 70));
    expect(v.replyTiming).toEqual({
      replies: 7,
      totalMs: 13000,
      maxMs: 8000,
      firstOutputReplies: 3,
      firstOutputTotalMs: 900,
    });
    expect(v.conversations).toEqual([
      { id: 'a', title: '新名', replies: 4, ...tok(400, 200, 40) },
      { id: 'b', title: '乙', replies: 3, ...tok(300, 150, 30) },
    ]);
  });
  it('过去和今天的 worker 都合进来：各用途加起来等于总数，不进回复数和耗时；消耗分布里并进「回复」那一行', () => {
    const past = day('2026-12-20', 0, { conversations: [[0, 0, 5000, 4000, 300]] });
    past.tokensByPurpose.worker = tok(5000, 4000, 300);
    const now = structuredClone(today);
    now.tokensByPurpose.worker = tok(70, 0, 8);
    now.conversations[1] = { ...now.conversations[1], ...tok(170, 50, 18) };
    const v = mergeRange({ ...history, days: [past] }, now, span('d7'));
    expect(v.tokensByPurpose.worker).toEqual(tok(5070, 4000, 308));
    expect(v).toMatchObject({ replies: 4, failedReplies: 2, ...tok(5470, 4200, 348) });
    expect(v.replyTiming).toEqual(today.replyTiming);
    const rows = purposeRows(v.tokensByPurpose);
    expect(rows.map((r) => r.input + r.output)).toEqual([5818, 0, 0, 0, 0]);
    /* 算在派它的会话下：各会话加起来等于总数 */
    expect(v.conversations.reduce((a, c) => a + c.inputTokens + c.outputTokens, 0)).toBe(5818);
    expect(v.conversations.find((c) => c.id === 'a')).toMatchObject(tok(5170, 4050, 318));
  });
  it('范围越长收进越多的天', () => {
    expect(mergeRange(history, today, span('d30')).replies).toBe(9);
    const all = mergeRange(history, today, span('all'));
    expect(all.replies).toBe(10);
    expect(all.conversations.map((c) => [c.id, c.replies])).toEqual([
      ['b', 4],
      ['a', 4],
    ]);
  });
  it('只有 token、没有回复的会话也合进来，排在后面', () => {
    const quiet = {
      ...history,
      days: [day('2026-12-20', 0, { conversations: [[1, 0, 70, 5, 6]] })],
      conversations: [{ id: 'a' }, { id: 'q', title: '安静的' }],
    };
    expect(mergeRange(quiet, today, span('d7')).conversations.at(-1)).toEqual({
      id: 'q',
      title: '安静的',
      replies: 0,
      ...tok(70, 5, 6),
    });
  });
  it('历史里和今天同一天、更晚的不重复算', () => {
    const stale = { ...history, days: [...history.days, day('2026-12-22', 100)] };
    expect(mergeRange(stale, today, span('d7')).replies).toBe(7);
  });
  it('一次回复都没有时没有耗时', () => {
    const empty = { ...zero(), date: '2026-12-22' };
    expect(mergeRange({ ...history, days: [] }, empty, span('d7')).replyTiming).toBeUndefined();
  });
});

describe('日均', () => {
  it('从有记录的那天起算；今天、只有今天有记录时不写', () => {
    expect(averageDays('d90', span('d90'))).toBe(52);
    expect(averageDays('d7', span('d7'))).toBe(7);
    expect(averageDays('today', span('today'))).toBe(0);
    expect(averageDays('d7', rangeSpan('d7', '2026-12-22'))).toBe(0);
  });
  it('不到 1000 留一位小数，整数不写 .0', () => {
    expect(averageCount(261, 7)).toBe('37.3');
    expect(averageCount(70, 7)).toBe('10');
    expect(averageCount(73_500, 7)).toBe('10.5K');
  });
});

describe('字', () => {
  it('栏头', () => {
    const tz = 'Asia/Singapore';
    expect(rangeLine('today', span('today'), tz)).toBe('12 月 22 日 · 周二 · 时区 Asia/Singapore');
    expect(rangeLine('d7', span('d7'), tz)).toBe('12 月 16 日 – 12 月 22 日 · 时区 Asia/Singapore');
    expect(rangeLine('all', span('all'), '')).toBe('11 月 1 日起，52 天');
    expect(rangeLine('d7', rangeSpan('d7', '2027-01-02'), '')).toBe(
      '2026 年 12 月 27 日 – 2027 年 1 月 2 日',
    );
  });
  it('没有回复', () => {
    expect(emptyText('today')).toBe('今天尚无回复');
    expect(emptyText('d7')).toBe('近 7 天尚无回复');
    expect(emptyText('all')).toBe('尚无回复');
    expect(emptyText('today', 'token')).toBe('今天尚无 token 用量');
    expect(emptyText('d7', 'token')).toBe('近 7 天尚无 token 用量');
    expect(emptyText('all', 'token')).toBe('尚无 token 用量');
  });
  it('认不出的范围', () => {
    expect(isRangeKey('d90')).toBe(true);
    expect(isRangeKey('year')).toBe(false);
  });
});

describe('rankOf：会话统计的排行', () => {
  const conv = (id: string, replies: number, input: number, hit: number, output: number) => ({
    id,
    replies,
    inputTokens: input,
    cacheReadTokens: hit,
    outputTokens: output,
  });
  const view = {
    conversations: [
      conv('a', 5, 100, 60, 10),
      conv('b', 2, 900, 1200, 100),
      conv('quiet', 0, 300, 0, 0),
      conv('failed', 0, 0, 0, 0),
    ],
  } as unknown as StatsView;

  it('按回复：只列回复过的，回复多的在前', () => {
    expect(rankOf(view, 'reply').map((c) => [c.id, c.value])).toEqual([
      ['a', 5],
      ['b', 2],
    ]);
  });
  it('按 token：输入加输出，多的在前，没有回复的也列', () => {
    expect(rankOf(view, 'token').map((c) => [c.id, c.value])).toEqual([
      ['b', 1000],
      ['quiet', 300],
      ['a', 110],
    ]);
  });
  it('三项加起来是这一行的数，命中缓存最多算到输入', () => {
    expect(rankOf(view, 'token')[0].parts).toEqual({ hit: 900, miss: 0, out: 100 });
  });
});

describe('matchedBasis：过 0 点、改时区时停在上一次对得上的', () => {
  const basis = (historyDate: string | null, date: string, timeZone = 'A', history?: object) => ({
    history: (history ??
      (historyDate ? { date: historyDate, timeZone: 'A' } : null)) as StatsHistory | null,
    t: { date, timeZone } as TodaySummary,
    hour: 23,
    minute: 59,
  });

  it('对得上、或还没有历史时原样给', () => {
    const now = basis('2026-12-22', '2026-12-22');
    expect(matchedBasis(now)).toBe(now);
    const none = basis(null, '2026-12-22');
    expect(matchedBasis(none)).toBe(none);
  });
  it('日期、时区对不上时给上一次对得上的，新历史到了换过去', () => {
    const before = basis('2026-12-22', '2026-12-22');
    matchedBasis(before);
    expect(matchedBasis(basis(null, '2026-12-23', 'A', before.history!))).toBe(before);
    expect(matchedBasis(basis(null, '2026-12-22', 'B', before.history!))).toBe(before);
    const after = basis('2026-12-23', '2026-12-23');
    expect(matchedBasis(after)).toBe(after);
  });
  it('手上的历史从来没对上过：没有', () => {
    matchedBasis(basis('2026-12-22', '2026-12-22'));
    expect(matchedBasis(basis('2026-12-21', '2026-12-23'))).toBeNull();
  });
});

describe('rankLabel：会话统计一行的读屏名字', () => {
  it('按回复', () => {
    expect(rankLabel('读书会', 'd7', '12', undefined, '打开会话')).toBe(
      '读书会，近 7 天 12 次回复，打开会话',
    );
    expect(rankLabel('读书会', 'all', '12', undefined, '打开会话')).toBe(
      '读书会，共 12 次回复，打开会话',
    );
  });
  it('按 token 带上三项', () => {
    expect(rankLabel('读书会', 'all', '4M', '命中 1M', '打开会话')).toBe(
      '读书会，共使用 4M token（命中 1M），打开会话',
    );
  });
});
