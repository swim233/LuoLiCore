import { checkLines, dueSentence } from '../../model/tasks';
import type { TaskRow } from '../../model/types';

/** 「上次执行」里的一行：failing 是出错色，dim 是最淡的（触发了几次） */
export interface LastRunLine {
  text: string;
  failing?: boolean;
  dim?: boolean;
}

/** 监听任务的「上次执行」写什么：进行中的先是检查的一到两行（服务端的状态，说法见 model/tasks.ts），然后是触发过几次、上次什么时候（一次都没触发过没有这一句）；
    结束了的任务没有检查的情况，只有触发的那一句；定时任务没有这一块（空的）。tz 是服务器的时区 */
export function lastRunLines(task: TaskRow, tz: string | undefined, now: number): LastRunLine[] {
  const mon = task.monitor;
  if (!mon) return [];
  const out: LastRunLine[] =
    task.status === 'active' ? checkLines(mon, tz, now).map((l) => ({ ...l })) : [];
  const due = dueSentence(task, tz, now);
  if (due) out.push({ text: due, dim: true });
  return out;
}
