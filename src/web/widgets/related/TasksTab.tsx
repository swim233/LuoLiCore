import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Chevron, Empty } from '@luoli/ui/controls';
import { useNow } from '../../lib/now';
import { fmtWhen } from '../../lib/zone';
import { useLinkPhase } from '../../model/link';
import { useBusRev } from '../../model/rev';
import { activeTasks, scheduleLine, serverZone } from '../../model/tasks';
import type { TaskRow } from '../../model/types';
import { groupTasks, plainSlots } from '../tasks/groups';
import { sideOf } from '../tasks/item-rules';
import { TaskDetail } from '../tasks/TaskDetail';
import { useCut } from '../tasks/TaskItem';
import { TaskList } from '../tasks/TaskList';
import { tasksNotice } from '../tasks/TasksNotice';
import { useUnfold } from '../tasks/unfold';

/* 会话资料里的「任务」：这个会话进行中的任务，定时的在前。点一行就地展开，可以同时开几个；展开的和整页里是同一套。
   右边写下次触发的时刻（整页里写的是还有多久），监听任务写检查的情况。样式在 styles/task-parts.css 最后 */

function Item({
  task,
  now,
  onOpen,
}: {
  task: TaskRow;
  now: number;
  onOpen: (el: HTMLElement) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  const text = useRef<HTMLSpanElement>(null);
  const cut = useCut(text, open);
  const tz = serverZone();
  const side = sideOf(task, tz, now, false);
  const next = task.nextDueAt ? fmtWhen(Date.parse(task.nextDueAt), tz, now) : '';
  useLayoutEffect(() => {
    if (open) onOpen(row.current!);
  }, [open]);
  return (
    <div className="tk-box" data-open={open ? '' : undefined} ref={row}>
      <button
        type="button"
        className="tk-row"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          setShown(true);
          setOpen(!open);
        }}
      >
        <span className="tk-title" ref={text}>
          {task.title ?? task.action}
        </span>
        <span
          className="tk-side"
          data-tone={side.tone}
          title={task.monitor ? side.hint : '下次触发'}
        >
          {task.monitor ? side.text : next}
        </span>
        <Chevron edge="end" />
        <span className="tk-sub">
          <span>{scheduleLine(task, tz)}</span>
          <span>{`· 由 ${task.requestedBy.name} 创建`}</span>
        </span>
      </button>
      <div className="tk-fold" id={id} data-open={open ? '' : undefined} inert={!open}>
        {shown && (
          <TaskDetail
            task={task}
            scope="info"
            shown={open}
            whole={cut || task.action !== (task.title ?? task.action)}
            tz={tz}
            now={now}
          />
        )}
      </div>
    </div>
  );
}

export function TasksTab({ convId }: { convId: string }) {
  useBusRev(['tasks:update', 'data:reset', 'link', 'today:update']);
  const phase = useLinkPhase();
  const now = useNow(30_000, { wake: true });
  const box = useRef<HTMLDivElement>(null);
  const unfold = useUnfold(box, null);
  const notice = tasksNotice(phase);
  const slots = notice ? [] : groupTasks(activeTasks(convId)).flatMap((g) => plainSlots(g));
  return (
    <div className="tk-info ll-col-scroll" ref={box}>
      <TaskList slots={slots}>
        {({ task }) => <Item task={task} now={now} onOpen={unfold} />}
      </TaskList>
      {notice ?? (!slots.length && <Empty title="尚无任务" />)}
    </div>
  );
}
