import type { StatsDay, StatsHistory, TodaySummary } from '../../model/types';
import { addTokens, cnDate, dayNumber, noTokens, ymd } from './range';
import type { RangeKey, Span, TokenTotals } from './range';

/* 图里一根代表多久、各根的数、时间轴上写什么、悬停写什么。全是纯函数，怎么画在 chart-paint.ts。 */

/** clock 是今天按钟点分的 */
export type BinUnit = 'clock' | 'hours' | 'day' | 'week' | 'month';
export type BinKind = 'reply' | 'token';
/** 按几小时一根时，一根几小时 */
const BIN_HOURS: Record<BinKind, 3 | 6> = { reply: 3, token: 6 };
/** 一根（含它旁边的空）至少这么宽（CSS 像素）：放不下就换成更长的一档 */
const MIN_CELL = 5.2;

/** 今天每小时画几根。token 是一根（服务给的就是每小时一项）；回复在整页里固定三根，每 20 分钟一根（用户定的）；
    卡片里按图的宽度，4、3、2 里取放得下的最大那个。CARD_ALLOW 是算的时候从宽度里扣掉的：照它算出来的根数用户认可过，图的左边留多少变了也不跟着改 */
const CARD_ALLOW = 14;
export function perHour(kind: BinKind, full: boolean, width: number): 1 | 2 | 3 | 4 {
  if (kind === 'token') return 1;
  if (full) return 3;
  for (const per of [4, 3] as const) if ((width - CARD_ALLOW) / (24 * per) >= MIN_CELL) return per;
  return 2;
}

/** 一根代表多久。width 是图里放柱子的宽（CSS 像素）：7 天按几小时；更长每天一根，一天占的宽不到 MIN_CELL 时按周，
    一周也不到时按月。全部不到 11 天时按 7 天的画法 */
export function binUnit(range: RangeKey, span: Span, width: number): BinUnit {
  if (range === 'today') return 'clock';
  const days = span.to - span.from + 1;
  if (range === 'd7' || (range === 'all' && days < 11)) return 'hours';
  if (width / days >= MIN_CELL) return 'day';
  return width / (days / 7) >= MIN_CELL ? 'week' : 'month';
}

/** 图的标题：只分看哪张图，各个范围都是这一个 */
export const CHART_TITLES: Record<BinKind, string> = { reply: '回复趋势', token: 'token 消耗趋势' };
/** 一根代表多久的说法（读屏的图名里用）。n 是一共几根 */
export function binEvery(unit: BinUnit, kind: BinKind, n: number): string {
  if (unit === 'clock') return `每 ${(24 * 60) / n} 分钟一根`;
  if (unit === 'hours') return `每 ${BIN_HOURS[kind]} 小时一根`;
  return { day: '每天一根', week: '每周一根', month: '每月一根' }[unit];
}

export interface Bin {
  replies: number;
  tokens: TokenTotals;
  /** 这一根里有没有「有记录以后」的日子：没有的留空 */
  has: boolean;
  /** 还没到的时段 */
  future: boolean;
}
/** 时间轴上可能写的字：at 是从第几根的左边写起；mid 的居中在那条边上（钟点） */
export interface AxisMark {
  at: number;
  text: string;
  mid?: boolean;
}
export interface Bins {
  unit: BinUnit;
  list: Bin[];
  /** 第一根有记录的 */
  first: number;
  /** 含现在的那一根；它右边的都是还没到的 */
  now: number;
  marks: AxisMark[];
  /** 各根悬停时写的时段 */
  texts: string[];
  /** 第 i 根从 edges[i] 到 edges[i + 1]：今天是 0 点起的第几分钟，按几小时一根的是第几小时，更长的是第几天 */
  edges: number[];
}

const pad = (n: number) => String(n).padStart(2, '0');
/** 从 0 点起过了这么多分钟的钟面写法，如「14:20」；一天的结尾写「24:00」 */
const clockLabel = (minutes: number) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
const md = (day: number) => `${pad(ymd(day).m)}-${pad(ymd(day).d)}`;

interface DayData {
  replies: number;
  tokens: TokenTotals;
  hours?: { replies: readonly number[]; tokens: readonly TokenTotals[] };
}

function pastDay(d: StatsDay): DayData {
  const tokens = noTokens();
  for (const t of Object.values(d.tokensByPurpose)) addTokens(tokens, t);
  return { replies: d.replies, tokens, ...(d.hours ? { hours: d.hours } : {}) };
}
function todayData(t: TodaySummary): DayData {
  return {
    replies: t.replies,
    tokens: {
      inputTokens: t.inputTokens,
      cacheReadTokens: t.cacheReadTokens,
      outputTokens: t.outputTokens,
    },
    hours: {
      replies: Array.from({ length: 24 }, (_, h) =>
        t.slots.slice(h * 12, h * 12 + 12).reduce((a, b) => a + b, 0),
      ),
      tokens: t.tokenHours,
    },
  };
}

/** 今天：从 0 点画到 24 点，每小时 per 根。服务给的回复数是每 5 分钟一项（288 项）、token 是每小时一项，缺的按 0 */
export function todayBins(
  t: TodaySummary,
  kind: BinKind,
  per: number,
  hour: number,
  minute: number,
): Bins {
  const step = 60 / per;
  const n = 24 * per;
  const now = Math.min(n - 1, Math.max(0, Math.floor((hour * 60 + minute) / step) || 0));
  const count = (v: number | undefined) => (v !== undefined && v > 0 ? Math.round(v) : 0);
  const list = Array.from({ length: n }, (_, i): Bin => {
    const tokens = noTokens();
    if (kind === 'token' && t.tokenHours[i]) addTokens(tokens, t.tokenHours[i]);
    const slots = t.slots.slice((i * step) / 5, ((i + 1) * step) / 5);
    return {
      replies: slots.reduce((a, v) => a + count(v), 0),
      tokens,
      has: true,
      future: i > now,
    };
  });
  return {
    unit: 'clock',
    list,
    first: 0,
    now,
    marks: [0, 6, 12, 18, 24].map((h) => ({
      at: (h / 24) * n,
      text: clockLabel(h * 60),
      mid: true,
    })),
    texts: list.map((_, i) => `${clockLabel(i * step)}–${clockLabel((i + 1) * step)}`),
    edges: Array.from({ length: n + 1 }, (_, i) => i * step),
  };
}

/** 跨天的范围各根的数和字。hour 是现在是几点（核心服务的时区） */
export function rangeBins(
  history: StatsHistory,
  today: TodaySummary,
  span: Span,
  unit: BinUnit,
  kind: BinKind,
  hour: number,
): Bins {
  const days = new Map<number, DayData>();
  for (const d of history.days) days.set(dayNumber(d.date), pastDay(d));
  days.set(span.to, todayData(today));
  /* 跨年时悬停、时间轴上的日子写上年份 */
  const cross = ymd(span.from).y !== ymd(span.to).y;
  const full = (day: number) => (cross ? `${ymd(day).y}-${md(day)}` : md(day));

  const list: Bin[] = [];
  const texts: string[] = [];
  const marks: AxisMark[] = [];
  const edges: number[] = [];
  let now = 0;
  const push = (text: string, from: number, to: number, hasNow: boolean) => {
    const bin: Bin = { replies: 0, tokens: noTokens(), has: false, future: false };
    for (let d = Math.max(from, span.first); d <= Math.min(to, span.to); d++) {
      bin.has = true;
      const data = days.get(d);
      if (!data) continue;
      bin.replies += data.replies;
      addTokens(bin.tokens, data.tokens);
    }
    if (hasNow) now = list.length;
    list.push(bin);
    texts.push(text);
    edges.push(from);
  };

  if (unit === 'hours') {
    const step = BIN_HOURS[kind];
    for (let d = span.from; d <= span.to; d++) {
      const isToday = d === span.to;
      marks.push({ at: list.length, text: isToday ? '今天' : md(d) });
      for (let h = 0; h < 24; h += step) {
        const hasNow = isToday && h <= hour && hour < h + step;
        const data = days.get(d);
        const bin: Bin = {
          replies: 0,
          tokens: noTokens(),
          has: d >= span.first,
          future: isToday && h > hour,
        };
        if (bin.has && data?.hours)
          for (let i = h; i < h + step; i++) {
            bin.replies += data.hours.replies[i] ?? 0;
            const t = data.hours.tokens[i];
            if (t) addTokens(bin.tokens, t);
          }
        if (hasNow) now = list.length;
        list.push(bin);
        texts.push(`${full(d)} ${clockLabel(h * 60)}–${clockLabel((h + step) * 60)}`);
        edges.push(d * 24 + h);
      }
    }
  } else if (unit === 'day') {
    for (let d = span.from; d <= span.to; d++) {
      const isToday = d === span.to;
      marks.push({ at: list.length, text: isToday ? '今天' : md(d) });
      push(`${full(d)} 周${'日一二三四五六'[ymd(d).week]}`, d, d, isToday);
    }
  } else if (unit === 'week') {
    /* 周一开头；头一周只算范围里的日子 */
    for (let monday = span.from - ((ymd(span.from).week + 6) % 7); monday <= span.to; monday += 7) {
      const from = Math.max(monday, span.from),
        to = Math.min(monday + 6, span.to);
      const hasNow = monday + 6 >= span.to;
      marks.push({ at: list.length, text: hasNow ? '本周' : md(from) });
      push(from === to ? full(from) : `${full(from)}–${full(to)}`, from, to, hasNow);
    }
  } else {
    for (let start = span.from; start <= span.to;) {
      const { y, m } = ymd(start);
      const next = Date.UTC(y, m, 1) / 86_400_000;
      const hasNow = next > span.to;
      marks.push({ at: list.length, text: hasNow ? '本月' : `${m} 月` });
      push(cross ? `${y} 年 ${m} 月` : `${m} 月`, start, next - 1, hasNow);
      start = next;
    }
  }
  const first = Math.max(
    0,
    list.findIndex((b) => b.has),
  );
  edges.push((span.to + 1) * (unit === 'hours' ? 24 : 1));
  return { unit, list, first, now, marks, texts, edges };
}

/** 两种分法一起切，切出来的一截：在第一种里是第 i 根的 a 这一段，在第二种里是第 j 根的 b 这一段（0 是那根的左边，1 是右边） */
export interface Cut {
  i: number;
  j: number;
  a: readonly [number, number];
  b: readonly [number, number];
}
/** 同一段时间的两种分法，两边的界线都切一刀。两边都从左到右，走到哪都不会互相穿过去 */
export function cutsOf(a: readonly number[], b: readonly number[]): Cut[] {
  const cuts: Cut[] = [];
  let i = 0;
  let j = 0;
  let from = Math.max(a[0], b[0]);
  while (i < a.length - 1 && j < b.length - 1) {
    const to = Math.min(a[i + 1], b[j + 1]);
    const part = (e: readonly number[], n: number) => {
      const long = e[n + 1] - e[n];
      return [(from - e[n]) / long, (to - e[n]) / long] as const;
    };
    if (to > from) cuts.push({ i, j, a: part(a, i), b: part(b, j) });
    if (a[i + 1] === to) i++;
    if (b[j + 1] === to) j++;
    from = to;
  }
  return cuts;
}

/** 有记录以前留空的地方写的字 */
export const sinceText = (span: Span) =>
  `${cnDate(span.first, ymd(span.from).y !== ymd(span.to).y)}起有记录`;

/* ---------- 时间轴 ---------- */
/** 两个字之间至少隔这么多 */
const LABEL_GAP = 12;
/** 一个字离图里放柱子的地方的左边多远：两头不伸出去。inner 是放柱子的宽，n 是几根，w 是字的宽 */
export const markLeft = ({ at, mid }: AxisMark, n: number, inner: number, w: number) =>
  Math.max(0, Math.min(inner - w, (at / n) * inner - (mid ? w / 2 : 0)));

/** 时间轴上写哪几个（给出序号）：从最后一个（含现在的）往回，每隔同样多个写一个，相邻两个的左边至少隔 minStep，也不重叠。
    measure 量一个字的宽 */
export function pickMarks(
  marks: readonly AxisMark[],
  n: number,
  inner: number,
  minStep: number,
  measure: (text: string) => number,
): number[] {
  if (!marks.length || inner <= 0) return [];
  const step = marks.length > 1 ? ((marks[1].at - marks[0].at) / n) * inner : inner;
  const widest = Math.max(...marks.map((m) => measure(m.text)));
  /* 最后一个放不下时往里收，它和前一个就近了这么多 */
  const last = marks.at(-1)!;
  const pulled = Math.max(0, (last.at / n) * inner + (last.mid ? 0 : measure(last.text)) - inner);
  const least = Math.max(minStep, widest + LABEL_GAP + pulled);
  const every = Math.max(1, Math.ceil(least / Math.max(1, step)));
  const out: number[] = [];
  let free = Infinity;
  for (let i = marks.length - 1; i >= 0; i -= every) {
    const w = measure(marks[i].text);
    const left = markLeft(marks[i], n, inner, w);
    /* 首尾两个月、两周可能挨得比一步近 */
    if (left + w > free - LABEL_GAP) continue;
    free = left;
    out.push(i);
  }
  return out.reverse();
}
