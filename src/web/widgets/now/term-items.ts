import type { Line } from '../../model/nowModel';
import { dayBreaks } from './term-days';

/* 终端里排的东西：一行，或一条换日的分隔。一轮的开头（cut）上面画一条细线，和上一轮隔开 */
export type TermItem = { id: string; line: Line; cut?: boolean } | { id: string; day: number };

type Kind = Pick<Line, 'kind' | 'task'>;
/** 这一行是不是新的一轮的开头：前面是洛璃说完的话，这一行是别人说的、任务触发的；前面是上次回复的用量，这一行是别人说的、随便什么状态 */
export const startsRound = (prev: Kind, line: Kind) =>
  prev.kind === 'stats'
    ? line.kind === 'user' || line.kind === 'status'
    : prev.kind === 'luoli' && (line.kind === 'user' || !!line.task);

/** 在行之间插进换日的分隔（now 是「现在」，用来认「今天」），标出每一轮的开头 */
export function termItems(lines: readonly Line[], now: number): TermItem[] {
  const breaks = dayBreaks(
    lines.map((l) => l.at),
    now,
  );
  const items: TermItem[] = [];
  let b = 0;
  lines.forEach((line, i) => {
    let day = false;
    for (; breaks[b]?.before === i; b++) {
      items.push({ id: breaks[b].id, day: breaks[b].at });
      day = true;
    }
    /* 换日的那条自己就隔开了 */
    const cut = !day && i > 0 && startsRound(lines[i - 1], line);
    items.push(cut ? { id: line.id, line, cut } : { id: line.id, line });
  });
  return items;
}

/* 最多垫这么高：再多就是一大片空 */
const TAIL_MAX = 40;
/** 停着的卡片从一轮的开头露起，底下要垫多高（没有合适的是 0）。cuts 是每一轮的分隔线从哪开始，over 是内容比视野高多少，
    round 是分隔线占多高：它正好滚出上边，下一行贴着上边 */
export function roundTail(cuts: readonly number[], over: number, round: number): number {
  if (over < 1) return 0;
  const lacks = cuts.map((y) => y + round - over).filter((d) => d >= 0 && d < TAIL_MAX);
  return lacks.length ? Math.min(...lacks) : 0;
}
