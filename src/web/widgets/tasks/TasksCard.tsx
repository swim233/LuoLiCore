import { useRef } from 'react';
import { useStore } from '@luoli/ui/store';
import { useNow } from '../../lib/now';
import { useLinkPhase } from '../../model/link';
import { useBusRev } from '../../model/rev';
import { activeTasks, serverZone } from '../../model/tasks';
import type { TaskRow } from '../../model/types';
import { daySlots, groupTasks, plainSlots } from './groups';
import type { Slot } from './groups';
import { useMinuteClock } from './minute-clock';
import { useSight } from './sight';
import { TaskItem } from './TaskItem';
import { TaskList } from './TaskList';
import { useTasksNotice } from './TasksNotice';
import { taskState, turnCard } from './taskState';
import { useUnfold } from './unfold';

const EVENTS = [
  'tasks:update',
  'data:reset',
  'link',
  'conv:update',
  'conv:add',
  'today:update',
] as const;

/* 「任务」在右列的卡片：进行中的任务全部列出，按日子分组，监听的在最后，放不下就在里面滚。点一行就地展开，一次一个 */
export function TasksCard() {
  useBusRev([...EVENTS]);
  const phase = useLinkPhase();
  const notice = useTasksNotice(phase)(false);
  return notice ? <div className="dk-note">{notice}</div> : <List active={activeTasks()} />;
}

function List({ active }: { active: readonly TaskRow[] }) {
  useNow(30_000, { wake: true }); // 「今天、明天」过了零点要跟着变
  const tz = serverZone();
  const now = Date.now();
  const open = useStore(taskState, (s) => s.card);
  const groups = groupTasks(active);
  const due = groups.flatMap((g) => (g.dated ? g.tasks : []))[0]?.nextDueAt;
  useMinuteClock(due ? Date.parse(due) : null);
  const slots = groups.flatMap((g): Slot<TaskRow>[] => {
    if (g.dated) return daySlots(g, tz, now);
    return g.tasks.length ? [{ key: g.key, group: g.key, label: g.label }, ...plainSlots(g)] : [];
  });
  const box = useRef<HTMLDivElement>(null);
  /* 取消掉的那一行收着的途中还画成展开的，滚动按已经收了算 */
  useUnfold(box, active.some((t) => t.id === open) ? open : null);
  const flies = useSight(box, slots);
  return (
    <div className="tk-card ll-col-scroll" ref={box} data-fly-clip="">
      <TaskList slots={slots} flies={flies}>
        {({ task, today }, fly) => (
          <TaskItem
            scope="card"
            {...{ task, today, fly, tz, now }}
            open={open === task.id}
            onTurn={turnCard}
          />
        )}
      </TaskList>
    </div>
  );
}
