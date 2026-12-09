import { pad2 } from '@luoli/ui/util';

/* 「此刻」终端里换日的分隔：放在哪几行前面（纯逻辑，样子是库的 TermDay，排进虚拟列表见 Terminal.tsx）。
   规矩（日历按浏览器本地的时间算，同终端里的时间一格、会话时间线）：
   - 相邻两行不在同一天时，后面那一天的第一行上面放一条；
   - 最上面的行不是今天的，最上面也放一条（不然看不出它们是哪天的）；全部的行都是今天的，一条都不放；
   - 时间无效的行（NaN）不参与比较，跟着前面的；
   - 分隔不是消息：不算进行数。它的 id 只由那一天决定（「day:2026-12-06」），所以开头补进更早的行、行被挤掉时，虚拟列表和往上翻的位置记忆仍认得它；
     行的时间不按先后（很少见）时同一天可能出现两次，第二次起 id 后面加「#次数」，不重复。 */

export interface DayBreak {
  /** 放在第几行前面（行的下标） */
  before: number;
  /** 分隔的 id（只由那一天决定） */
  id: string;
  /** 那一天里的一个时间（那一天第一行的时间） */
  at: number;
}

/** 本地时间的哪一天：「2026-12-06」 */
export function dayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** 每一行的时间（毫秒）按先后给进来，now 是「现在」：返回分隔放在哪几行前面 */
export function dayBreaks(ats: readonly number[], now: number): DayBreak[] {
  const out: DayBreak[] = [];
  const times = new Map<string, number>();
  let prev = dayKey(now);
  ats.forEach((at, i) => {
    if (!Number.isFinite(at)) return;
    const key = dayKey(at);
    if (key === prev) return;
    prev = key;
    const n = (times.get(key) ?? 0) + 1;
    times.set(key, n);
    out.push({ before: i, id: n === 1 ? `day:${key}` : `day:${key}#${n}`, at });
  });
  return out;
}

/** 终端里排的东西：一行，或一条换日的分隔 */
export type TermItem<L> = { id: string; line: L } | { id: string; day: number };

/** 在行之间插进换日的分隔（now 是「现在」，用来认「今天」） */
export function withDays<L extends { id: string; at: number }>(
  lines: readonly L[],
  now: number,
): TermItem<L>[] {
  const breaks = dayBreaks(
    lines.map((l) => l.at),
    now,
  );
  const items: TermItem<L>[] = [];
  let b = 0;
  lines.forEach((line, i) => {
    while (b < breaks.length && breaks[b].before === i) {
      items.push({ id: breaks[b].id, day: breaks[b].at });
      b++;
    }
    items.push({ id: line.id, line });
  });
  return items;
}

/** 离下一个本地零点后 1 秒还有多少毫秒（过了零点要重画：「今天」「昨天」跟着变） */
export function msToNextDay(now: number): number {
  const d = new Date(now);
  d.setHours(24, 0, 1, 0);
  return d.getTime() - now;
}
