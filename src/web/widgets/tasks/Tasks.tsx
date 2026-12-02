import { useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { useGlide } from '@luoli/ui/scroll';
import { IconTasks } from '../../components/icons';
import { Pane } from '@luoli/ui/scroll';
import { Button, Chevron, Empty, Fold, Tag } from '@luoli/ui/controls';
import { db, defaultTitle } from '../../model/db';
import { link, useLinkPhase } from '../../model/link';
import { useBusRev } from '../../model/rev';
import { refreshTasks } from '../../model/sync';
import {
  activeTasks,
  endedTasks,
  groupTasks,
  tasksProblem,
  tasksReady,
  tasksThumb,
} from '../../model/tasks';
import type { TaskRow } from '../../model/types';
import { useAssistantName } from '../../model/who';
import { KIND_LABEL } from '../sessions/ConvList';
import { titleCount } from './card-rules';
import { useCollapse } from './collapse';
import { TaskItem, useClockTick } from './TaskItem';
import { TasksCard } from './TasksCard';
import type { ViewProps, WidgetDef } from '../types';

/* 任务部件：进行中的任务按会话分组（组按最近的下次到点排，组内也是），每一行能取消；
   下面收着「已结束（N）」，默认折叠，展开后是最近 30 天里完成和取消的任务。
   数据来自服务（GET /api/tasks，SSE 的 task 事件整行替换），连不上服务时显示提示，重连后自动恢复。
   行的悬停高亮和会话列表是同一块（@luoli/ui/scroll 的 useGlide）；列表元素一直在，连不上、加载中也是它里面的提示（高亮挂在它上面）。
   桌面卡片（普通视图）里有进行中的任务时不用这份分组列表，用 TasksCard.tsx 的两种形态（还有多久的大字、刻度、时间线）；全屏、还没有任务（加载中、连不上、取失败、确实没有）时仍是这份。 */
const EVENTS = [
  'tasks:update',
  'data:reset',
  'link',
  'conv:update',
  'conv:add',
  'today:update',
] as const;

/** 会话的名字：列表里现在的标题（网页会话改了标题跟着变），没有就用任务带的，再没有写平台 */
export function convTitleOf(c: TaskRow['conversation']): string {
  return db.conv(c.id)?.title || c.title || KIND_LABEL[c.kind] || defaultTitle(c.kind);
}

function Ended({
  list,
  now,
  open,
  setOpen,
}: {
  list: TaskRow[];
  now: number;
  open: boolean;
  setOpen: (v: boolean) => void;
}) {
  if (!list.length) return null;
  return (
    <Fold
      className="task-ended"
      headClassName="task-more"
      open={open}
      onOpenChange={setOpen}
      head={
        <>
          {`已结束（${list.length}）`}
          <Chevron />
        </>
      }
    >
      <div className="task-wrap" role="list" aria-label="已结束的任务">
        {list.map((t) => (
          <div role="listitem" key={t.id}>
            <TaskItem task={t} now={now} where={convTitleOf(t.conversation)} />
          </div>
        ))}
      </div>
    </Fold>
  );
}

function TasksView({ mode, form }: ViewProps) {
  const full = mode === 'full';
  const phase = useLinkPhase();
  useBusRev([...EVENTS]);
  const now = useClockTick();
  const name = useAssistantName();
  const g = useGlide('.task-row.is-live');
  const c = useCollapse();
  // 「已结束」展开着：连不上服务又恢复时列表换了提示再换回来，展开的状态留着
  const [endedOpen, setEndedOpen] = useState(false);
  // 桌面卡片时间线里展开着的监听任务：小形态里没有时间线，从大形态切过去再切回来时展开的状态不丢
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set());
  const onExpand = (id: number, open: boolean) =>
    setExpanded((cur) => {
      const next = new Set(cur);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });
  // 取任务失败只影响这个部件（写原因），和连接状态分开
  const ready = phase === 'ready' && tasksReady();
  const problem = phase === 'ready' ? tasksProblem() : null;
  const active = ready ? activeTasks() : [];
  const ended = ready ? endedTasks(now) : [];
  /* 桌面卡片上有进行中的任务：主视觉加时间线（TasksCard.tsx）；全屏、还没有任务（加载中、连不上、取失败、确实没有）时是下面这份列表 */
  if (!full && ready && active.length)
    return (
      <TasksCard
        form={form}
        active={active}
        now={now}
        collapse={c}
        whereOf={convTitleOf}
        tail={<Ended list={ended} now={now} open={endedOpen} setOpen={setEndedOpen} />}
        expanded={expanded}
        onExpand={onExpand}
      />
    );
  const groups = groupTasks(active);
  let notice: React.ReactNode = null;
  if (phase === 'loading' || (phase === 'ready' && !ready && !problem))
    notice = <Empty title="加载中…" />;
  else if (phase === 'down') notice = <Empty title="与核心服务的连接中断">自动重连中</Empty>;
  else if (problem)
    notice = (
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
  else if (!active.length)
    notice = ended.length ? (
      <Empty flat>没有进行中的任务</Empty>
    ) : (
      <Empty title="当前没有任务">与{name}对话以创建任务</Empty>
    );
  return (
    <Pane>
      <div
        className={'tasks ll-pane-sc' + (full ? ' is-full' : '')}
        ref={(el) => {
          g.list.current = el;
        }}
      >
        <i className="ll-glide" ref={(el) => void (g.glide.current = el)} aria-hidden="true" />
        <AnimatePresence initial={false}>
          {groups.map((grp) => (
            <motion.section
              key={grp.conv.id}
              className="task-group"
              role="group"
              aria-label={convTitleOf(grp.conv)}
              {...c(grp.conv.id)}
            >
              <div className="task-gh">
                <span className="task-gt">{convTitleOf(grp.conv)}</span>
                <Tag>{KIND_LABEL[grp.conv.kind]}</Tag>
              </div>
              <div role="list">
                <AnimatePresence initial={false}>
                  {grp.tasks.map((t) => (
                    <motion.div key={t.id} className="task-wrap" role="listitem" {...c(t.id)}>
                      <TaskItem task={t} now={now} />
                    </motion.div>
                  ))}
                </AnimatePresence>
              </div>
            </motion.section>
          ))}
        </AnimatePresence>
        {notice}
        {ready && <Ended list={ended} now={now} open={endedOpen} setOpen={setEndedOpen} />}
      </div>
    </Pane>
  );
}

export const TASKS_DEF: WidgetDef = {
  id: 'tasks',
  name: '任务',
  icon: IconTasks,
  defaultSize: '1x2',
  lit: { hue: '#f29fd0', x: '100%', y: '0%', period: '12.5s', delay: '-9s' },
  refreshOn: ['tasks:update', 'data:reset', 'link', 'today:update'],
  smallOpensFull: true,
  thumb() {
    const phase = link.get().phase;
    if (phase === 'down') return '与核心服务的连接中断';
    if (phase === 'loading' || !(tasksReady() || tasksProblem())) return '加载中…';
    return tasksThumb();
  },
  /* 桌面卡片的小形态、大字就是个数时不写（见 card-rules.ts 的 titleCount）；全屏照旧 */
  sub(form, full) {
    if (link.get().phase !== 'ready' || !tasksReady()) return '';
    const n = titleCount(activeTasks(), form, full);
    return n ? `${n} 个` : '';
  },
  View: TasksView,
};
