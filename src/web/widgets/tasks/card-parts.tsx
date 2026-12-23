import { useId, useState } from 'react';
import type { ReactNode } from 'react';
import { RowButton, Tag } from '@luoli/ui/controls';
import { scheduleLine } from '../../model/tasks';
import type { TaskRow } from '../../model/types';
import { showConvOnDesk } from '../../state/actions';
import { ConvName } from '../../components/ConvName';
import { ConvIdAvatar } from '../sessions/ConvList';
import { scheduleParts, untilText } from './card-rules';
import { CancelTask, CheckBrief, TaskDescription, TaskKv, TaskLastRun } from './TaskParts';
import type { ConvCount } from './tasks-rules';
import { convTitleOf } from './where';

/* 「任务」桌面卡片（TaskAgenda.tsx）的零件。
   一个任务一行（库的 RowButton，整行能点）：任务内容（最多两行）；下面一行所在会话（头像 22 加标题）和周期或条件的人话；
   点一行在原地展开详情（和会话全屏右栏的任务页、任务全屏的详情是同一套零件，TaskParts.tsx），可以同时开几个；展开的内容里写所在会话，点它在会话卡片里选中那个会话。
   样式在 styles/card-tasks.css 的 .tt-*。 */

/** 日程的输入：卡片（TasksCard.tsx）算好 */
export interface AgendaProps {
  /** 现在（毫秒），每次重画取最新的；tz 是核心服务的时区 */
  now: number;
  tz: string | undefined;
  /** 筛过的进行中的任务：定时的（按下次触发）、监听的 */
  timed: TaskRow[];
  monitors: TaskRow[];
  /** 下一个要触发的定时任务的编号（筛过的里面，没有定时任务时是 null）；它是 timed 的第一个 */
  nextId: number | null;
  /** 展开着的任务，和切换 */
  open: ReadonlySet<number>;
  toggle: (id: number) => void;
  /** 筛选：有进行中任务的会话（没筛的全部任务算）和它们的名字（任务带的会话）、选的会话、全部任务的个数 */
  counts: ConvCount[];
  titles: ReadonlyMap<string, TaskRow['conversation']>;
  conv: string | null;
  pick: (conv: string | null) => void;
  total: number;
}

/** 行的第二行：所在会话（头像 22 加标题），后面是周期或条件的人话 */
export function TaskSub({ task, tz }: { task: TaskRow; tz: string | undefined }) {
  const title = convTitleOf(task.conversation);
  return (
    <span className="tt-sub">
      <span className="tt-sub-c">
        <ConvIdAvatar
          convId={task.conversation.id}
          name={title}
          kind={task.conversation.kind}
          size={22}
        />
        <span className="tt-sub-t">
          <ConvName title={title} kind={task.conversation.kind} />
        </span>
      </span>
      <span className="tt-sub-s">
        {scheduleParts(scheduleLine(task, tz)).map((part, i) => (
          <span key={i}>{part}</span>
        ))}
      </span>
    </span>
  );
}

/** 下一个要触发的任务身上的小标签：「23 分钟后」 */
export function UntilTag({ task, now }: { task: TaskRow; now: number }) {
  if (!task.nextDueAt) return null;
  return (
    <Tag tone="accent" title="距下次触发">
      {untilText(Date.parse(task.nextDueAt), now)}
    </Tag>
  );
}

/** 展开的详情：名称和值、上次执行、描述原文、取消任务；高度从 0 平滑地长出来，收着的时候 inert。
    里面的内容展开过才挂：卡片列着所有任务，每行都挂着详情的话元素多出一倍还多，打开全屏时复制卡片要多花一帧；
    展开过的留着，收起时高度的动画要用 */
export function TaskInline({
  task,
  now,
  open,
  id,
}: {
  task: TaskRow;
  now: number;
  open: boolean;
  id: string;
}) {
  const [shown, setShown] = useState(open);
  if (open && !shown) setShown(true);
  return (
    <div id={id} className="detail-grow" data-open={open ? '' : undefined} inert={!open}>
      {shown && (
        <div className="detail-grow-in ll-inset" data-size="sm">
          <TaskKv task={task} now={now} scope="all" onOpenConv={showConvOnDesk} />
          <TaskLastRun task={task} now={now} />
          <TaskDescription task={task} />
          <div className="detail-grow-foot">
            <CancelTask task={task} />
          </div>
        </div>
      )}
    </div>
  );
}

/** 一个任务：一行加展开的详情。side 是行右边的东西，lead 是行左边的东西（钟点） */
export function TaskEntry({
  task,
  now,
  tz,
  open,
  onToggle,
  lead,
  side,
  selected,
}: {
  task: TaskRow;
  now: number;
  tz: string | undefined;
  open: boolean;
  onToggle: () => void;
  lead?: ReactNode;
  side?: ReactNode;
  /** 下一个要触发的那一行用选中行的强调色底 */
  selected?: boolean;
}) {
  const detailId = useId();
  return (
    <div className="tt-item" role="listitem" data-id={task.id}>
      <RowButton
        wrap
        className="tt-row"
        selected={selected}
        aria-expanded={open}
        aria-controls={detailId}
        onClick={onToggle}
        lead={lead}
        title={task.title ?? task.action}
        sub={<TaskSub task={task} tz={tz} />}
        side={side}
      />
      <TaskInline task={task} now={now} open={open} id={detailId} />
    </div>
  );
}

/** 监听任务行右边：检查的情况（上次执行的时间、「尚未执行」、「执行失败」「条件成立」的标签），规矩同全屏 */
export function CheckSide({ task, now }: { task: TaskRow; now: number }) {
  return (
    <span className="tt-s1">
      <CheckBrief task={task} now={now} />
    </span>
  );
}
