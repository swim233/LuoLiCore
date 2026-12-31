import type { StatsDay, StatsHistory, TodaySummary } from '../../model/types';
import { abbrCount, splitTokens } from './format';
import type { TokenParts } from './format';

/* 数据统计的时间范围：有哪几种、从哪天到哪天、把过去各天的汇总（StatsHistory）和今天的实时数合成这个范围的数、界面上跟着范围换的字。全是纯函数。
   日期只当日历上的日子算（YYYY-MM-DD ⇄ 1970-01-01 起的第几天，按 UTC 换算），不经浏览器的时区。 */

export type RangeKey = 'today' | 'd7' | 'd30' | 'd90' | 'all';
export const RANGE_KEYS: readonly RangeKey[] = ['today', 'd7', 'd30', 'd90', 'all'];
export const isRangeKey = (v: unknown): v is RangeKey => RANGE_KEYS.includes(v as RangeKey);
/** 往回数几天（含今天）；全部没有定数 */
const LENGTH = { today: 1, d7: 7, d30: 30, d90: 90 } as const;

/* ---------- 日期 ---------- */
const DAY_MS = 86_400_000;
/** YYYY-MM-DD → 第几天；认不出时是 NaN */
export function dayNumber(date: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY_MS : Number.NaN;
}
export interface YMD {
  y: number;
  m: number;
  d: number;
  /** 0 是周日 */
  week: number;
}
export function ymd(day: number): YMD {
  const t = new Date(day * DAY_MS);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), week: t.getUTCDay() };
}

/** 一个范围里的日子：from、to（今天）都含；first 是其中有记录的第一天（不早于 from） */
export interface Span {
  from: number;
  to: number;
  first: number;
}
/** today 是今天（YYYY-MM-DD），firstDate 是有记录的第一天（今天以前没有记录时不给） */
export function rangeSpan(range: RangeKey, today: string, firstDate?: string): Span {
  const to = dayNumber(today);
  const recorded = firstDate ? Math.min(to, dayNumber(firstDate)) : to;
  const from = range === 'all' ? recorded : to - LENGTH[range] + 1;
  return { from, to, first: Math.max(from, recorded) };
}

/* ---------- 合并 ---------- */
export type TokenTotals = TodaySummary['tokensByPurpose']['reply'];
export type Timing = NonNullable<TodaySummary['replyTiming']>;
/** 一个范围里的数：TodaySummary 里和「哪一天」无关的那几项。今天这一档就是 TodaySummary 自己 */
export type StatsView = Pick<
  TodaySummary,
  | 'replies'
  | 'failedReplies'
  | 'inputTokens'
  | 'cacheReadTokens'
  | 'outputTokens'
  | 'tokensByPurpose'
  | 'replyTiming'
  | 'conversations'
>;

export const noTokens = (): TokenTotals => ({
  inputTokens: 0,
  cacheReadTokens: 0,
  outputTokens: 0,
});
export function addTokens(into: TokenTotals, t: TokenTotals) {
  into.inputTokens += t.inputTokens;
  into.cacheReadTokens += t.cacheReadTokens;
  into.outputTokens += t.outputTokens;
}

/** 历史里落在这个范围、而且早于今天的那些天（过了 0 点、新的历史还没到时，手上那份里不会有今天的数，这里照样挡一下） */
export function pastDays(history: StatsHistory, span: Span): StatsDay[] {
  return history.days.filter((d) => {
    const n = dayNumber(d.date);
    return n >= span.from && n < span.to;
  });
}

/** 范围里的总数：过去各天加上今天的实时数。耗时用原始的合计合，最长取最大的；会话按回复数从多到少 */
export function mergeRange(history: StatsHistory, today: TodaySummary, span: Span): StatsView {
  /* 标上类型：以后加了用途、这里漏写时编译不过 */
  const tokensByPurpose: TodaySummary['tokensByPurpose'] = {
    reply: noTokens(),
    summary: noTokens(),
    curate: noTokens(),
    caption: noTokens(),
    merge: noTokens(),
    worker: noTokens(),
    title: noTokens(),
  };
  const purposes = Object.keys(tokensByPurpose) as (keyof typeof tokensByPurpose)[];
  const timing: Timing = {
    replies: 0,
    totalMs: 0,
    maxMs: 0,
    firstOutputReplies: 0,
    firstOutputTotalMs: 0,
  };
  const convs = new Map<string, StatsView['conversations'][number]>();
  let replies = 0,
    failedReplies = 0;
  const addConv = (id: string, title: string | undefined, n: number, t: TokenTotals) => {
    const c = convs.get(id) ?? { id, replies: 0, ...noTokens() };
    convs.set(id, c);
    c.replies += n;
    addTokens(c, t);
    /* 今天的排在后面加，标题比历史里的新 */
    if (title) c.title = title;
  };
  const addDay = (d: Pick<StatsDay, 'replies' | 'failedReplies' | 'replyTiming'>) => {
    replies += d.replies;
    failedReplies += d.failedReplies;
    const t = d.replyTiming;
    if (!t) return;
    timing.replies += t.replies;
    timing.totalMs += t.totalMs;
    timing.maxMs = Math.max(timing.maxMs, t.maxMs);
    timing.firstOutputReplies += t.firstOutputReplies;
    timing.firstOutputTotalMs += t.firstOutputTotalMs;
  };
  for (const d of pastDays(history, span)) {
    addDay(d);
    for (const p of purposes) addTokens(tokensByPurpose[p], d.tokensByPurpose[p]);
    for (const [i, n, inputTokens, cacheReadTokens, outputTokens] of d.conversations) {
      const c = history.conversations[i];
      if (c) addConv(c.id, c.title, n, { inputTokens, cacheReadTokens, outputTokens });
    }
  }
  addDay(today);
  for (const p of purposes) addTokens(tokensByPurpose[p], today.tokensByPurpose[p]);
  for (const c of today.conversations) addConv(c.id, c.title, c.replies, c);
  const total = noTokens();
  for (const p of purposes) addTokens(total, tokensByPurpose[p]);
  return {
    replies,
    failedReplies,
    ...total,
    tokensByPurpose,
    ...(timing.replies > 0 ? { replyTiming: timing } : {}),
    conversations: [...convs.values()].sort((a, b) => b.replies - a.replies),
  };
}

/* ---------- 过 0 点、改时区 ---------- */
/** 屏上的数是照哪一份算的：过去各天的汇总、今天那份、现在几点几分。三样要对得上 */
export interface Basis {
  history: StatsHistory | null;
  t: TodaySummary;
  hour: number;
  minute: number;
}
/* 上一次对得上的。放在这里、不放在组件里：卡片停着时打开整页，整页停的是同一份 */
let matched: Basis | null = null;
/** 今天那份的日期或时区和手上的历史对不上（过了 0 点、改了时区，新的历史还没到）时给上一次对得上的那一份：直接合会漏掉昨天整天。
    手上的历史换了、或从来没对上过时给 null（照「正在取」）。还没有历史时原样给 */
export function matchedBasis(now: Basis): Basis | null {
  const { history, t } = now;
  if (!history) return now;
  if (history.date === t.date && history.timeZone === t.timeZone) return (matched = now);
  return matched?.history === history ? matched : null;
}

/* ---------- 日均 ---------- */
/** 日均按几天算：从有记录的那天到今天，没有用的日子也算。范围是今天、或只有今天有记录时是 0（不写） */
export function averageDays(range: RangeKey, span: Span): number {
  const n = span.to - span.first + 1;
  return range === 'today' || n < 2 ? 0 : n;
}
/** 回复的日均：不到 1000 时留一位小数，整数不写「.0」 */
export function averageCount(total: number, days: number): string {
  const v = total / days;
  return v < 999.95 ? String(Math.round(v * 10) / 10) : abbrCount(v);
}

/* ---------- 字 ---------- */
export const RANGE_LABELS: Record<RangeKey, string> = {
  today: '今天',
  d7: '7 天',
  d30: '30 天',
  d90: '90 天',
  all: '全部',
};
/** 栏头的标题，读屏文字里也用它 */
export const RANGE_HEADS: Record<RangeKey, string> = {
  today: '今天',
  d7: '近 7 天',
  d30: '近 30 天',
  d90: '近 90 天',
  all: '全部',
};
export const emptyText = (range: RangeKey, kind: 'reply' | 'token' = 'reply') =>
  `${range === 'all' ? '' : RANGE_HEADS[range]}尚无${kind === 'reply' ? '回复' : ' token 用量'}`;

/** 会话统计一行的读屏名字。count 是回复数；按 token 时是写出来的 token 数，parts 是三项（和气泡一样，气泡读屏念不到） */
export function rankLabel(
  name: string,
  range: RangeKey,
  count: string,
  parts: string | undefined,
  open: string,
): string {
  const head = range === 'all' ? '共' : RANGE_HEADS[range];
  const amount =
    parts === undefined ? `${head} ${count} 次回复` : `${head}使用 ${count} token（${parts}）`;
  return `${name}，${amount}，${open}`;
}
/** 「12 月 16 日」，year 时前面写年份 */
export function cnDate(day: number, year = false): string {
  const t = ymd(day);
  return `${year ? `${t.y} 年 ` : ''}${t.m} 月 ${t.d} 日`;
}
/** 栏头里标题后面那句：「12 月 8 日 · 周二 · 时区 …」「12 月 16 日 – 12 月 22 日 · 时区 …」「11 月 1 日起，52 天 · 时区 …」。
    跨年时两头都写上年份；认不出日期时是空串。
    loaded：过去各天的数到手了没有。没到手时「全部」不知道记录从哪天开始，只写时区 */
export function rangeLine(range: RangeKey, span: Span, timeZone: string, loaded = true): string {
  if (Number.isNaN(span.to)) return '';
  const tz = timeZone ? [`时区 ${timeZone}`] : [];
  if (range === 'all' && !loaded) return tz.join('');
  if (range === 'today')
    return [cnDate(span.to), `周${'日一二三四五六'[ymd(span.to).week]}`, ...tz].join(' · ');
  const cross = ymd(span.from).y !== ymd(span.to).y;
  const days =
    range === 'all'
      ? `${cnDate(span.from, cross)}起，${span.to - span.from + 1} 天`
      : `${cnDate(span.from, cross)} – ${cnDate(span.to, cross)}`;
  return [days, ...tz].join(' · ');
}

/** 会话统计的一行 */
export interface RankConv {
  id: string;
  title?: string;
  /** 排的和画的那个数：回复数，或输入加输出的 token */
  value: number;
  /** token 的三项（按回复排时不用） */
  parts: TokenParts;
}

/** 会话统计里要列的会话：有回复（或有 token）的，多的在前 */
export const rankOf = (v: StatsView, kind: 'reply' | 'token'): RankConv[] =>
  v.conversations
    .map((c) => {
      const parts = splitTokens(c);
      const value = kind === 'reply' ? c.replies : parts.hit + parts.miss + parts.out;
      return { id: c.id, title: c.title, value, parts };
    })
    .filter((c) => c.value > 0)
    .sort((a, b) => b.value - a.value);
