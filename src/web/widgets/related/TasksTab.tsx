import { useId, useState } from 'react';
import { Button, Chevron, Empty, RowButton, RowList } from '@luoli/ui/controls';
import { ColScroll } from '@luoli/ui/layout';
import { fmtWhen } from '../../lib/zone';
import { useLinkPhase } from '../../model/link';
import { useBusRev } from '../../model/rev';
import { refreshTasks } from '../../model/sync';
import { activeTasks, scheduleLine, serverZone, tasksProblem, tasksReady } from '../../model/tasks';
import type { TaskRow } from '../../model/types';
import { useClockTick } from '../tasks/clock';
import { CancelTask, CheckBrief, TaskDescription, TaskKv, TaskLastRun } from '../tasks/TaskParts';
import { scheduledFirst } from './related-rules';

/* 右栏「任务」页：这个会话进行中的任务，定时的在前、监听的在后（related-rules.ts 的 scheduledFirst）。样式在 styles/related.css。
   - 一行（库的 RowButton，整行能点）：任务内容、一句人话的周期加「由 … 创建」；右边是下次触发的时间，监听任务是检查的情况（「上次执行 21:38」「尚未执行」，
     执行失败是红色的标签，条件成立的任务当前成立时是状态色的「条件成立」标签），再右边一个箭头；
   - 点整行在原地展开（定时的、监听的都能展开；可以同时开几个，数据更新时展开的状态不变：状态在这个组件里，组件按任务编号一直在）：
     名称和值、上次执行、描述原文、「取消任务」都是任务全屏的详情用的同一套（widgets/tasks/TaskParts.tsx）：定时的写周期、下次触发，监听的写服务给的人话的几行，
     然后是由谁创建、创建于（不写所在会话：已经在这个会话里了）；监听的再有检查的情况、触发的次数、描述原文（默认收着）；
   - 「取消任务」要点两次（第一次变成「再点一次确认」，3 秒内再点才取消）；成功后这个任务离开这一页，失败时在按钮上面写原因。 */

function TaskItem({ task, now }: { task: TaskRow; now: number }) {
  const [open, setOpen] = useState(false);
  const detailId = useId();
  const tz = serverZone();
  const next = task.nextDueAt ? Date.parse(task.nextDueAt) : 0;
  return (
    <div className="rl-task" role="listitem" data-id={task.id}>
      <RowButton
        wrap
        className="rl-task-row"
        selected={open}
        aria-expanded={open}
        aria-controls={detailId}
        onClick={() => setOpen(!open)}
        title={task.action}
        sub={[scheduleLine(task, tz), `由 ${task.requestedBy.name} 创建`].join(' · ')}
        side={
          <span className="rl-task-side">
            {task.monitor ? (
              <CheckBrief task={task} now={now} />
            ) : (
              <span className="tk-next" data-size="sm" title="下次触发">
                {next ? fmtWhen(next, tz, now) : ''}
              </span>
            )}
            <Chevron edge="end" dir={open ? 'down' : 'right'} />
          </span>
        }
      />
      <div id={detailId} className="rl-detail" data-open={open ? '' : undefined} inert={!open}>
        <div className="rl-detail-in ll-inset" data-size="sm">
          <TaskKv task={task} now={now} scope="conv" />
          <TaskLastRun task={task} now={now} />
          <TaskDescription task={task} />
          <div className="rl-task-foot">
            <CancelTask task={task} />
          </div>
        </div>
      </div>
    </div>
  );
}

export function TasksTab({ convId }: { convId: string }) {
  useBusRev(['tasks:update', 'data:reset', 'link', 'today:update']);
  const phase = useLinkPhase();
  const now = useClockTick();
  const ready = tasksReady();
  const problem = tasksProblem();
  // 连不上核心服务时已经取到的任务照样留着（顶栏说过了）
  const list = ready ? scheduledFirst(activeTasks(convId)) : [];
  let note: React.ReactNode = null;
  if (!ready && problem)
    note = (
      <Empty
        title={problem.title}
        action={
          <Button size="sm" onClick={() => void refreshTasks()}>
            重试
          </Button>
        }
      >
        {problem.detail && <div>{problem.detail}</div>}
      </Empty>
    );
  else if (!ready) note = phase === 'down' ? null : <Empty title="加载中…" />;
  else if (!list.length) note = <Empty title="尚无任务" />;
  return (
    <ColScroll className="rl-scroll">
      {note ?? (
        <RowList role="list" aria-label="此会话进行中的任务">
          {list.map((t) => (
            <TaskItem key={t.id} task={t} now={now} />
          ))}
        </RowList>
      )}
    </ColScroll>
  );
}
