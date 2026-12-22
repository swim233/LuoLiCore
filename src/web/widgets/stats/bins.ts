import type { StatsDay, StatsHistory, TodaySummary } from '../../model/types';
import { clockLabel } from './chart';
import { addTokens, cnDate, dayNumber, noTokens, ymd } from './range';
import type { RangeKey, Span, TokenTotals } from './range';
import { MIN_CELL } from './ticks';

/* 跨天的图一根代表多久、各根的数、时间轴上写什么、悬停写什么。全是纯函数。今天这一档不走这里（照 ticks.ts、tokens.ts 自己的分法）。 */

export type BinUnit = 'hours' | 'day' | 'week' | 'month';
export type BinKind = 'reply' | 'token';
/** 按几小时一根时，一根几小时 */
export const BIN_HOURS: Record<BinKind, 3 | 6> = { reply: 3, token: 6 };

/** 一根代表多久。width 是图里纵轴右边的宽（CSS 像素）：7 天按几小时；更长每天一根，一天占的宽不到 MIN_CELL 时按周，
    一周也不到时按月。全部不到 11 天时按 7 天的画法 */
export function binUnit(range: RangeKey, span: Span, width: number): BinUnit {
  const days = span.to - span.from + 1;
  if (range === 'd7' || (range === 'all' && days < 11)) return 'hours';
  if (width / days >= MIN_CELL) return 'day';
  return width / (days / 7) >= MIN_CELL ? 'week' : 'month';
}

/** 图的标题：只分看哪张图，各个范围都是这一个 */
export const CHART_TITLES: Record<BinKind, string> = { reply: '回复趋势', token: 'token 消耗趋势' };
/** 一根代表多久的说法（读屏的图名里用） */
export function binEvery(unit: BinUnit, kind: BinKind): string {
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
/** 时间轴上可能写字的位置：at 是第几根（可以带小数，0 是第一根的左边） */
export interface AxisMark {
  at: number;
  text: string;
  /** 含现在（今天、本周、本月） */
  now: boolean;
}
export interface Bins {
  unit: BinUnit;
  list: Bin[];
  /** 第一根有记录的 */
  first: number;
  /** 含现在的那一根；它右边的都是还没到的 */
  now: number;
  /** 两天之间画竖线的位置（第几根的左边） */
  seps: number[];
  marks: AxisMark[];
  /** 各根悬停时写的时段 */
  texts: string[];
}

const pad = (n: number) => String(n).padStart(2, '0');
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

/** 各根的数和字。hour 是现在是几点（核心服务的时区） */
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
  const seps: number[] = [];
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
    return bin;
  };

  if (unit === 'hours') {
    const step = BIN_HOURS[kind];
    const per = 24 / step;
    for (let d = span.from; d <= span.to; d++) {
      const isToday = d === span.to;
      if (d > span.from) seps.push(list.length);
      marks.push({ at: list.length + per / 2, text: isToday ? '今天' : md(d), now: isToday });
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
      }
    }
  } else if (unit === 'day') {
    for (let d = span.from; d <= span.to; d++) {
      const isToday = d === span.to;
      marks.push({ at: list.length + 0.5, text: isToday ? '今天' : md(d), now: isToday });
      push(`${full(d)} 周${'日一二三四五六'[ymd(d).week]}`, d, d, isToday);
    }
  } else if (unit === 'week') {
    /* 周一开头；头一周只算范围里的日子 */
    for (let monday = span.from - ((ymd(span.from).week + 6) % 7); monday <= span.to; monday += 7) {
      const from = Math.max(monday, span.from),
        to = Math.min(monday + 6, span.to);
      const hasNow = monday + 6 >= span.to;
      marks.push({ at: list.length + 0.5, text: hasNow ? '本周' : md(from), now: hasNow });
      push(from === to ? full(from) : `${full(from)}–${full(to)}`, from, to, hasNow);
    }
  } else {
    for (let start = span.from; start <= span.to;) {
      const { y, m } = ymd(start);
      const next = Date.UTC(y, m, 1) / 86_400_000;
      const hasNow = next > span.to;
      marks.push({ at: list.length + 0.5, text: hasNow ? '本月' : `${m} 月`, now: hasNow });
      push(cross ? `${y} 年 ${m} 月` : `${m} 月`, start, next - 1, hasNow);
      start = next;
    }
  }
  const first = Math.max(
    0,
    list.findIndex((b) => b.has),
  );
  return { unit, list, first, now, seps, marks, texts };
}

/** 有记录以前留空的地方写的字 */
export const sinceText = (span: Span) =>
  `${cnDate(span.first, ymd(span.from).y !== ymd(span.to).y)}起有记录`;

/* ---------- 时间轴 ---------- */
export interface AxisLabel {
  key: number;
  x: number;
  text: string;
  anchor: 'middle' | 'end';
  now: boolean;
}
/** 一个字宽的估计（11 号字）：数字和短横窄，汉字宽 */
export const labelWidth = (text: string) =>
  [...text].reduce((a, c) => a + (c.charCodeAt(0) > 0x2e80 ? 11 : c === ' ' ? 3 : 6), 0);
/** 两个字之间至少隔这么多 */
const LABEL_GAP = 12;
/** 从最后一个（含现在的）往回数，隔够宽才写一个：相邻两个的中心至少隔 minStep，也不重叠；左边伸出纵轴的不写，右边伸出图的靠右对齐。
    left 是纵轴的 x，cell 是一根占的宽 */
export function axisLabels(
  marks: readonly AxisMark[],
  left: number,
  cell: number,
  width: number,
  minStep: number,
): AxisLabel[] {
  if (marks.length === 0) return [];
  const step = marks.length > 1 ? (marks[1].at - marks[0].at) * cell : width;
  const widest = Math.max(...marks.map((m) => labelWidth(m.text)));
  const every = Math.max(1, Math.ceil(Math.max(minStep, widest + LABEL_GAP) / Math.max(1, step)));
  const out: AxisLabel[] = [];
  let free = width;
  for (let i = marks.length - 1; i >= 0; i -= every) {
    const m = marks[i];
    const center = left + cell * m.at;
    const w = labelWidth(m.text);
    const end = center + w / 2 > width;
    const x = end ? width : center;
    const from = end ? width - w : center - w / 2;
    const to = end ? width : center + w / 2;
    /* 首尾两个月、两周可能挨得比一步近 */
    if (from < left - LABEL_GAP || (out.length > 0 && to > free - LABEL_GAP / 2)) continue;
    free = from;
    out.push({ key: i, x, text: m.text, anchor: end ? 'end' : 'middle', now: m.now });
  }
  return out.reverse();
}
