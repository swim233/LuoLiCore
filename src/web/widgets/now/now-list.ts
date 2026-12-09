import { relTime, recentReply } from '../../lib/util';
import type { Line, ReplyUsage, Session } from '../../model/nowModel';
import { STATE_TEXT } from '../../model/status';
import type { EndKind, State } from '../../model/status';
import { fmtElapsed } from '../../model/status-bar';

/* 「此刻」全屏的纯逻辑：左栏列哪些会话、什么顺序、选中哪个、每一行的状态怎么写，右栏「这次回复」的各项，主栏栏头那句最淡的用量。
   数据来自 nowModel 的会话（Session），这里不碰事件、不碰界面。 */

/** 排序、取时间只用到的几项 */
type Listed = Pick<Session, 'convId' | 'active' | 'replyAt' | 'started' | 'endedAt' | 'lines'>;

/** 一个会话最近有动静的时间：结束的时间，没有就是最后一行的时间，再没有就是它开始被记下的时间 */
export function lastActivity(s: Pick<Listed, 'endedAt' | 'lines' | 'started'>): number {
  return s.endedAt ?? s.lines[s.lines.length - 1]?.at ?? s.started;
}

/** 左栏的顺序：进行中的排最前，按开始的先后（先开始的在上，同一时刻按原来的顺序）；然后是结束了的，最近结束的在前 */
export function orderSessions<T extends Listed>(all: readonly T[]): T[] {
  const live = all.filter((s) => s.active);
  const done = all.filter((s) => !s.active);
  const begun = (s: T) => s.replyAt ?? s.started;
  return [
    ...live.map((s, i) => ({ s, i })).sort((a, b) => begun(a.s) - begun(b.s) || a.i - b.i),
    ...done
      .map((s, i) => ({ s, i }))
      .sort((a, b) => lastActivity(b.s) - lastActivity(a.s) || a.i - b.i),
  ].map((x) => x.s);
}

/** 选中哪个：从小窗点「全屏」带来的（还在列表里）优先；否则是原来选中的（还在列表里）；
    否则（什么都没选、选中的那个已经不在了）选最前面的。有新的回复开始时不换，所以这里只看选中的还在不在 */
export function pickSelected(
  cur: string | null,
  asked: string | null,
  ids: readonly string[],
): string | null {
  if (asked && ids.includes(asked)) return asked;
  if (cur && ids.includes(cur)) return cur;
  return ids[0] ?? null;
}

/** 进行中的会话此刻的状态怎么写：「调用工具」后面有工具名时写「调用 名字」 */
export function stateLabel(x: { state: State; tool?: string } | undefined): string {
  if (!x) return STATE_TEXT.replying;
  return x.state === 'tool' && x.tool ? '调用 ' + x.tool : STATE_TEXT[x.state];
}

/** 结束了的回复，标签、状态栏上怎么写 */
export function outcomeText(kind: EndKind | undefined): string {
  switch (kind) {
    case 'discard':
    case 'cancel':
      return '未回复';
    case 'abort':
      return '已中止';
    case 'error':
      return '出错';
    default:
      return '已回复';
  }
}

/** 左栏一行下面的那句状态：进行中的写现在的状态（金色，几秒在走的由行自己加）；出错的写「出错」（出错色）；
    正常回复完的写「刚刚回复过」「N 分钟前回复过」；别的写结果（未回复、已中止） */
export interface RowStatus {
  text: string;
  tone?: 'run' | 'err';
  /** 进行中：后面要跟「· 用时」 */
  running?: boolean;
}
export function rowStatus(
  s: Pick<Session, 'active' | 'result' | 'endedAt' | 'lines' | 'started'>,
  live: { state: State; tool?: string } | undefined,
  now: number,
): RowStatus {
  if (s.active) return { text: stateLabel(live), tone: 'run', running: true };
  const kind = s.result?.kind;
  if (kind === 'error') return { text: '出错', tone: 'err' };
  if (kind === 'discard' || kind === 'cancel' || kind === 'abort')
    return { text: outcomeText(kind) };
  const at = lastActivity(s);
  return { text: recentReply(at, now) ? '刚刚回复过' : relTime(at, now) + '回复过' };
}

/** 这次回复的第一行在哪、是谁（哪条消息）触发的。知道触发时间（replyAt）的按时间分：不早于它的是这次回复的行，
    最后一条不晚于它的用户消息是触发的；不知道的（只有历史消息）：最后一条用户消息之后是这次回复，那条用户消息是触发的 */
export function replySlice(
  lines: readonly Line[],
  replyAt: number | undefined,
): { from: number; trigger: Line | null } {
  let from: number;
  if (replyAt !== undefined) {
    from = lines.findIndex((l) => l.at >= replyAt);
    if (from < 0) from = lines.length;
    for (let i = lines.length - 1; i >= 0; i--)
      if (lines[i].kind === 'user' && lines[i].at <= replyAt) return { from, trigger: lines[i] };
    return { from, trigger: null };
  }
  const u = lines.map((l) => l.kind).lastIndexOf('user');
  return u < 0 ? { from: 0, trigger: null } : { from: u + 1, trigger: lines[u] };
}

export interface ReplyView {
  /** 谁触发的：任务到点触发的是那几个任务的一句话（「任务触发 · 做什么」），别的是触发那条消息的发言人；不知道时没有 */
  trigger: string | null;
  /** 开始：这次回复的触发时间 */
  startAt: number | null;
  /** 用时：进行中是现在减触发时间，结束了是事件里的用时 */
  durationMs: number | null;
  steps: number | null;
  usage: ReplyUsage | null;
  /** 这次回复里的工具调用，按先后 */
  tools: Line[];
}

export function replyOf(
  s: Pick<Session, 'lines' | 'replyAt' | 'started' | 'active' | 'result' | 'steps' | 'seedReply'>,
  now: number,
): ReplyView {
  const { from, trigger } = replySlice(s.lines, s.replyAt);
  const mine = s.lines.slice(from);
  const tasks = mine.filter((l) => l.kind === 'status' && l.task && l.text).map((l) => l.text!);
  const history = s.replyAt === undefined;
  return {
    trigger: tasks.length ? tasks.join('；') : (trigger?.name ?? null),
    startAt: s.replyAt ?? null,
    durationMs: s.active ? Math.max(0, now - (s.replyAt ?? s.started)) : (s.result?.ms ?? null),
    steps: s.steps || (history ? (s.seedReply?.steps ?? null) : null) || null,
    usage: s.result?.usage ?? (history ? (s.seedReply?.usage ?? null) : null),
    tools: mine.filter((l) => l.kind === 'tool'),
  };
}

/** 千分位：1,798（右栏的值） */
export const fmtInt = (n: number) => Math.round(n).toLocaleString('en-US');

/** 输入加缓存：「1,798（缓存 768）」，没有缓存数时只有输入 */
export function fmtInput(u: ReplyUsage | null, sep: (n: number) => string = fmtInt): string | null {
  if (!u || u.input === undefined) return null;
  return u.cache !== undefined ? `${sep(u.input)}（缓存 ${sep(u.cache)}）` : sep(u.input);
}

/** 主栏栏头那句最淡的话：「4.2 秒 · 输入 1798（缓存 768）· 输出 75」；进行中写「进行中」；没有的项不写，一项都没有时是空串 */
export function usageLine(v: ReplyView, active: boolean): string {
  if (active) return '进行中';
  const raw = (n: number) => String(n);
  const input = fmtInput(v.usage, raw);
  return [
    v.durationMs !== null ? fmtElapsed(v.durationMs) : null,
    input ? `输入 ${input}` : null,
    v.usage?.output !== undefined ? `输出 ${raw(v.usage.output)}` : null,
  ]
    .filter(Boolean)
    .join(' · ')
    .replace('） · ', '）· '); // 全角括号后面不留空格（设计稿的写法）
}

/** 时分秒：18:58:02（本地时间） */
export function fmtClockSec(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
