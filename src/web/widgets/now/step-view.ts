import { createContext } from 'react';
import { DEFAULT_LABELS } from '@luoli/ui/chat';
import type { Line, Session } from '../../model/nowModel';
import type { Host } from './term-memory';

/* 「此刻」里的一步（思考、一次工具调用）怎么写、开没开。开合记在行对象上（line.open、line.all），换个会话再回来还在。
   - 整页：这次打开期间在回复的，来的每一步自动展开，说完也不收；以前的收着，点了再展开。
   - 卡片：不自动展开，点了才开。
   - 在卡片里点开的，长成整页、收回来都还开着；自动展开的、在整页里点开的只管这一次，关掉整页就收起。
   挂上整页时不改任何东西：外壳可能提前挂好、又没打开就撤掉 */
const CARD_AUTO_OPEN = false;

/** 整页这次打开期间在回复的（replyId），由 NowFull 给 */
export const FreshReplies = createContext<ReadonlySet<string>>(new Set());
/** 有回复正在进行：它的每一步算这次打开期间来的 */
export function noteReplies(fresh: Set<string>, sessions: readonly Session[]) {
  for (const s of sessions) if (s.active && s.replyId) fresh.add(s.replyId);
  return fresh;
}
export const isFresh = (l: Pick<Line, 'live' | 'replyId'>, fresh: ReadonlySet<string>) =>
  !!l.live && l.replyId !== undefined && fresh.has(l.replyId);

/* 开合是在卡片里点的 */
const byCard = new WeakSet<Line>();
/** 用户点了开合（只点「显示全部」的不算） */
export function noteToggle(l: Line, host: Host, next: Pick<Line, 'open'>) {
  if (next.open === undefined) return;
  if (host === 'card') byCard.add(l);
  else byCard.delete(l);
}
export function isOpen(l: Line, host: Host, fresh: ReadonlySet<string>) {
  if (host === 'full') return l.open ?? isFresh(l, fresh);
  return byCard.has(l) ? !!l.open : CARD_AUTO_OPEN && !!l.live;
}
/** 整页关掉了：只留下在卡片里点开的 */
export function foldSteps(sessions: readonly Session[]) {
  for (const s of sessions) for (const l of s.lines) if (!byCard.has(l)) l.open = l.all = undefined;
}

/** 一步的行头写什么。正在进行的后面另有三个点，这里不带省略号 */
export function stepText(l: Line): string {
  if (l.kind === 'tool') return [l.toolName || '工具', l.label].filter(Boolean).join(' · ');
  if (!l.done) return DEFAULT_LABELS.thinking.replace(/…$/, '');
  if (l.aborted) return DEFAULT_LABELS.thinkAborted;
  return l.sec ? DEFAULT_LABELS.thought(l.sec) : DEFAULT_LABELS.thoughtPlain;
}
