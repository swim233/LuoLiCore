import { formatTime, formatTimeAt } from '@luoli/ui/controls';
import { lastReplyText } from '../lib/util';
import { tierOf } from './now-rules';
import type { Tier } from './now-rules';
import { STATE_TEXT } from './status';
import type { Snap } from './status';

/* 顶栏状态钮显示什么：纯逻辑（画在 shell/StatusButton.tsx）。
   五种样子，连接中断优先于别的：
   - down：面板连不上核心服务，出错的颜色，写「连接中断」，右边一个「立即重连」；
   - offline：连不上 Telegram，写「离线」；
   - error：出错的颜色，写「出错」（出错的状态只留 3.6 秒，见 model/status.ts）；
   - work：等待合并、思考、回复、调用工具、重试，变金、展开成一条：状态的说法照「此刻」的，所在的会话（几个会话同时在回复写「N 个会话」）；
   - idle：写「空闲」，后面一句最淡的小字「上次回复在 … 前」。 */
export type BarKind = 'idle' | 'offline' | 'error' | 'work' | 'down';
export interface BarView {
  kind: BarKind;
  /** 状态那一段的字 */
  text: string;
  /** 颜色的档：空闲、离线是平静（淡蓝），工作中是金，出错和连接中断是红 */
  tone: Tier;
  /** 空闲：名字后面最淡的一句；还没有过回复时没有 */
  hint?: string;
  /** 工作中：所在的会话（一个会话是它的标题，几个会话是「N 个会话」） */
  where?: string;
  /** 工作中、只有一个会话在回复时：它的 id（正在输出的那一句、用时从它取） */
  convId?: string;
}

export interface BarInput {
  snap: Snap;
  /** 面板连不上核心服务 */
  down: boolean;
  /** 上次回复的时间（服务给的）；没有过为 0 */
  lastReplyAt: number;
  now: number;
}

/** 空闲时名字后面那一句：今天之内写「上次回复在 20 分钟前」，更早的写时间（组件库的时间写法）：「上次回复于昨天」「上次回复于 12-03 09:05」；没有过回复时没有 */
export function lastReplyHint(at: number, now: number): string | undefined {
  if (!at) return undefined;
  const a = new Date(at);
  const n = new Date(now);
  const today =
    a.getFullYear() === n.getFullYear() &&
    a.getMonth() === n.getMonth() &&
    a.getDate() === n.getDate();
  if (today) return lastReplyText(at, now);
  /* 更早的：「上次回复于昨天」「上次回复于 12-03 09:05」（日期、时间前面空一格，「昨天」是字，不空；昨天只写「昨天」，再早的带钟点） */
  const yesterday = formatTime(at, now) === '昨天';
  return '上次回复于' + (yesterday ? '昨天' : ' ' + formatTimeAt(at, now));
}

export function barView({ snap, down, lastReplyAt, now }: BarInput): BarView {
  if (down) return { kind: 'down', text: '连接中断', tone: 'red' };
  const tone = tierOf(snap.state);
  if (snap.state === 'offline') return { kind: 'offline', text: STATE_TEXT.offline, tone };
  if (snap.state === 'idle')
    return { kind: 'idle', text: STATE_TEXT.idle, tone, hint: lastReplyHint(lastReplyAt, now) };
  if (snap.state === 'error') return { kind: 'error', text: STATE_TEXT.error, tone };
  const text = snap.state === 'tool' ? '调用 ' + (snap.tool || '工具') : STATE_TEXT[snap.state];
  return {
    kind: 'work',
    text,
    tone,
    where: snap.count >= 2 ? snap.count + ' 个会话' : (snap.list[0]?.title ?? ''),
    convId: snap.count === 1 ? snap.list[0]?.id : undefined,
  };
}

/** 两个视图是不是同一种样子（状态钮要不要重新量宽度、放过渡）：种类一样、字一样就不用 */
export const sameBar = (a: BarView, b: BarView) =>
  a.kind === b.kind &&
  a.text === b.text &&
  a.hint === b.hint &&
  a.where === b.where &&
  a.tone === b.tone;

/** 正在输出的那一句：取最后一个非空的行，空白合成一个空格，只留最后 max 个字（放不下由样式截掉前面，这里只防文字太长） */
export function streamTail(text: string, max = 160): string {
  const line = text.split('\n').findLast((l) => l.trim()) ?? '';
  const flat = line.replace(/\s+/g, ' ').trim();
  const chars = [...flat];
  return chars.length > max ? chars.slice(chars.length - max).join('') : flat;
}

/** 用时：不到 60 秒写「x.x 秒」，更长写「x 分 y 秒」 */
export function fmtElapsed(ms: number): string {
  const s = Math.max(0, ms) / 1000;
  if (s < 60) return (Math.floor(s * 10) / 10).toFixed(1) + ' 秒';
  const sec = Math.floor(s);
  return Math.floor(sec / 60) + ' 分 ' + (sec % 60) + ' 秒';
}
