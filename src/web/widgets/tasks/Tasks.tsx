import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Empty } from '@luoli/ui/controls';
import { useStore } from '@luoli/ui/store';
import { IconTasks } from '../../components/icons';
import { db } from '../../model/db';
import { useLinkPhase } from '../../model/link';
import { useBusRev } from '../../model/rev';
import { activeTasks, endedTasks, tasksReady } from '../../model/tasks';
import { useAssistantName } from '../../model/who';
import type { ViewProps, WidgetDef } from '../types';
import { titleCount } from './card-rules';
import { useClockTick } from './clock';
import { TaskDetail } from './TaskDetail';
import { TaskLeft } from './TaskLeft';
import { TaskMain } from './TaskMain';
import { TasksCard } from './TasksCard';
import { tasksNotice } from './TasksNotice';
import { pickTask, pickTaskConv, taskState, toggleEnded } from './taskState';
import { convCounts, resolveConv, resolveTask, sectionsOf } from './tasks-rules';
import { convTitleOf } from './where';

/* 任务部件：全屏是三栏（库的 Col）：左边按会话筛，中间是任务的列表（定时、监听、已结束三节），右边是选中的任务的详情和「取消任务」。
   数据来自服务（GET /api/tasks，SSE 的 task 事件整行替换）：取到过以后连不上时内容留着，从来没取到过写「任务读取失败」加「重试」，重连后自动恢复。
   选的会话、选中的任务、已结束展开没有，都在 taskState.ts（切到别的全屏再回来还在）。
   桌面上的卡片是另一个视图（TasksCard.tsx：还有多久的大字、刻度、之后的任务），点「下一件」进来时选中那个任务并滚到看得见。 */
const EVENTS = [
  'tasks:update',
  'data:reset',
  'link',
  'conv:update',
  'conv:add',
  'today:update',
] as const;

function TasksView({ params, handle }: ViewProps) {
  useBusRev([...EVENTS]);
  const phase = useLinkPhase();
  const now = useClockTick();
  const name = useAssistantName();
  const st = useStore(taskState, (s) => s);
  const ready = tasksReady();
  const active = ready ? activeTasks() : [];
  const ended = ready ? endedTasks(now) : [];
  const rows = convCounts(
    active,
    db.sorted().map((c) => c.id),
  );
  const conv = resolveConv(st.conv, rows);
  const sections = sectionsOf(active, ended, conv);
  const selTask = resolveTask(st.sel, [...active, ...ended]);

  /* 「下一件」带来的任务：这一次进来选中它（筛的会话不是它的会话就回到全部），主栏滚到看得见（TaskMain 的 reveal）；
     形变结束以后再滚一次（形变期间看到的是挂上那一刻的画面） */
  const asked = params?.taskId !== undefined && db.tasks.has(params.taskId) ? params.taskId : null;
  const applied = useRef<number | null>(null);
  const [tick, setTick] = useState(0);
  useLayoutEffect(() => {
    if (asked === null || applied.current === asked) return;
    applied.current = asked;
    const t = db.tasks.get(asked)!;
    pickTask(asked);
    if (taskState.get().conv !== null && taskState.get().conv !== t.conversation.id)
      pickTaskConv(null);
    if (t.status !== 'active' && !taskState.get().endedOpen) toggleEnded();
  }, [asked]);
  useEffect(() => {
    if (asked === null) return;
    return handle.afterMorph(() => setTick((n) => n + 1));
  }, [asked]);

  const titles = new Map(active.map((t) => [t.conversation.id, t.conversation]));
  const convTitle = conv !== null && titles.get(conv) ? convTitleOf(titles.get(conv)!) : null;
  const notice = tasksNotice(phase);
  return (
    <>
      <TaskLeft
        rows={rows}
        total={active.length}
        titles={titles}
        selected={conv}
        onPick={pickTaskConv}
        idle={!ready}
      />
      <TaskMain
        title={convTitle ?? '全部任务'}
        activeCount={ready ? sections.timed.length + sections.monitors.length : null}
        sections={sections}
        notice={notice}
        empty={<Empty title="当前没有任务">与{name}对话以创建任务</Empty>}
        now={now}
        sel={st.sel}
        conv={conv}
        endedOpen={st.endedOpen}
        onToggleEnded={toggleEnded}
        onPick={pickTask}
        reveal={ready ? asked : null}
        revealTick={tick}
      />
      <TaskDetail
        task={ready ? selTask : null}
        idle={!ready}
        now={now}
        onOpenConv={(id) => handle.openFull('sessions', { convId: id })}
      />
    </>
  );
}

export const TASKS_DEF: WidgetDef = {
  id: 'tasks',
  name: '任务',
  icon: IconTasks,
  lit: { hue: '#f29fd0', x: '100%', y: '0%', period: '12.5s', delay: '-9s' },
  refreshOn: ['tasks:update', 'data:reset', 'link', 'today:update'],
  /* 标题后面的小字：进行中的任务数（卡片上大字就是个数时不写，见 card-rules.ts 的 titleCount） */
  sub(full) {
    if (!tasksReady()) return '';
    const n = titleCount(activeTasks(), full);
    return n ? `${n} 个` : '';
  },
  Card: TasksCard,
  View: TasksView,
};
