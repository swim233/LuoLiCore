import { Empty } from '@luoli/ui/controls';
import { useStore } from '@luoli/ui/store';
import { ConvName } from '../../components/ConvName';
import { IconTasks } from '../../components/icons';
import { useNow } from '../../lib/now';
import { db } from '../../model/db';
import { useLinkPhase } from '../../model/link';
import { useBusRev } from '../../model/rev';
import { activeTasks, endedTasks, tasksReady } from '../../model/tasks';
import { useAssistantName } from '../../model/who';
import type { ViewProps, WidgetDef } from '../types';
import { titleCount } from './card-rules';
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
   桌面上的卡片是另一个视图（TasksCard.tsx：按日子分组的日程）。 */
const EVENTS = [
  'tasks:update',
  'data:reset',
  'link',
  'conv:update',
  'conv:add',
  'today:update',
] as const;

function TasksView({ handle }: ViewProps) {
  useBusRev([...EVENTS]);
  const phase = useLinkPhase();
  const now = useNow(30_000, { wake: true });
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

  const titles = new Map(active.map((t) => [t.conversation.id, t.conversation]));
  const picked = conv !== null ? titles.get(conv) : undefined;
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
        title={
          picked ? <ConvName title={convTitleOf(picked)} kind={picked.kind} hover /> : '全部任务'
        }
        activeCount={ready ? sections.timed.length + sections.monitors.length : null}
        sections={sections}
        notice={notice}
        empty={<Empty title="尚无任务">与{name}对话以创建任务</Empty>}
        now={now}
        sel={st.sel}
        conv={conv}
        endedOpen={st.endedOpen}
        onToggleEnded={toggleEnded}
        onPick={pickTask}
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
  /* 标题后面的小字：进行中的任务数（卡片和全屏都写，见 card-rules.ts 的 titleCount） */
  sub() {
    if (!tasksReady()) return '';
    const n = titleCount(activeTasks());
    return n ? `${n} 个` : '';
  },
  Card: TasksCard,
  View: TasksView,
};
