import { fmtWhen } from '../../lib/zone';
import { checkBrief, END_TEXT, endKind } from '../../model/tasks';
import type { TaskRow } from '../../model/types';

/* 任务那一行右边写什么、周期那句怎么拆。纯逻辑 */

const MIN = 60_000;
/** 离触发还有多久：「23 分钟后」「1 小时 42 分后」「14 小时后」「3 天后」。12 小时以内带分，48 小时起写天。
    分钟往上取整；过了时刻、服务马上要处理的写「1 分钟后」，过了一分钟还没动静的（和服务断开了）不写 */
export function untilText(due: number, now: number): string {
  if (due <= now - MIN) return '';
  const m = Math.max(1, Math.ceil((due - now) / MIN));
  if (m < 60) return `${m} 分钟后`;
  const h = Math.floor(m / 60);
  if (h < 12 && m % 60) return `${h} 小时 ${m % 60} 分后`;
  if (h < 48) return `${h} 小时后`;
  return `${Math.floor(h / 24)} 天后`;
}

/** 周期那句分成能整段省掉的几段：在「 · 」和「，」前面切，分隔的符号跟着后面那一段，拼起来还是原句 */
export const scheduleParts = (line: string): string[] => line.split(/(?= · |，)/);

export interface Side {
  text: string;
  tone?: 'accent' | 'danger';
  /** 悬停的说明 */
  hint?: string;
}
/** 行右边：定时任务还有多久（今天的突出），监听任务检查的情况，已结束的写怎么结束的和时间 */
export function sideOf(task: TaskRow, tz: string | undefined, now: number, today: boolean): Side {
  const end = endKind(task);
  if (end) {
    const at = task.endedAt ? ` · ${fmtWhen(Date.parse(task.endedAt), tz, now)}` : '';
    return { text: END_TEXT[end] + at };
  }
  if (task.monitor) {
    const { kind, text, hint } = checkBrief(task.monitor, tz, now);
    const tone = kind === 'failing' ? 'danger' : kind === 'matching' ? 'accent' : undefined;
    return { text, tone, hint };
  }
  if (!task.nextDueAt) return { text: '' };
  const due = Date.parse(task.nextDueAt);
  return {
    text: untilText(due, now),
    tone: today ? 'accent' : undefined,
    hint: `下次触发 ${fmtWhen(due, tz, now)}`,
  };
}
