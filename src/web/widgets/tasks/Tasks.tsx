import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import { Chevron } from '@luoli/ui/controls';
import { motionOn } from '@luoli/ui/motion';
import { useStore } from '@luoli/ui/store';
import { SLOW } from '../../lib/debug';
import { useNow } from '../../lib/now';
import { db } from '../../model/db';
import { useLinkPhase } from '../../model/link';
import { useBusRev } from '../../model/rev';
import { activeTasks, endedTasks, serverZone, tasksReady } from '../../model/tasks';
import type { TaskRow } from '../../model/types';
import type { WidgetDef } from '../types';
import { daySlots, groupTasks, plainSlots } from './groups';
import type { TaskGroup } from './groups';
import { useMinuteClock } from './minute-clock';
import { cardFlying } from './sight';
import { TaskFilter } from './TaskFilter';
import { TaskItem } from './TaskItem';
import { TaskList } from './TaskList';
import { TasksCard } from './TasksCard';
import { useTasksNotice } from './TasksNotice';
import { convCounts, resolveConv, sheetOf } from './tasks-rules';
import type { Sheet } from './tasks-rules';
import { pickTaskConv, taskState, turnEnded, turnTask } from './taskState';
import { useUnfold } from './unfold';

/** 换一个会话看，下面淡进来多久 */
const FADE_MS = 180 * SLOW;

/** 整页、卡片都跟着这些重画：任务、会话的名字、今天的汇总里的时区 */
const EVENTS = [
  'tasks:update',
  'data:reset',
  'link',
  'conv:update',
  'conv:add',
  'today:update',
] as const;

/* 整页一起滚：上面一排按会话筛，下面左边是有日子的（定时）和已结束的，右边是别的（监听）。
   一次展开一个，从卡片打开时接着卡片里展开的那个 */
function TasksView() {
  useBusRev([...EVENTS]);
  const phase = useLinkPhase();
  const notice = useTasksNotice(phase);
  const now = useNow(30_000, { wake: true });
  return notice(endedTasks(now).length > 0) ?? <Board now={now} />;
}

function Board({ now: at }: { now: number }) {
  const tz = serverZone();
  const st = useStore(taskState, (s) => s);
  const active = activeTasks();
  const counts = convCounts(
    active,
    db.sorted().map((c) => c.id),
  );
  const conv = resolveConv(st.conv, counts);
  const groups = groupTasks(active, conv);
  const ended = endedTasks(at).filter((t) => conv === null || t.conversation.id === conv);
  useMinuteClock(nextDue(groups));
  const now = Date.now();

  const box = useRef<HTMLDivElement>(null);
  /* 取消掉的那一行收着的途中还画成展开的，滚动按已经收了算 */
  const listed = [...groups.flatMap((g) => g.tasks), ...(st.ended ? ended : [])];
  const unfold = useUnfold(box, listed.some((t) => t.id === st.open) ? st.open : null);
  useFirstSight(box, st.open);
  /* 选的会话没有任务了，自己回到「全部」：存着的也清掉，不然它再来一个任务，又跳回去筛它 */
  useEffect(() => {
    if (st.conv !== conv) taskState.set({ conv });
  }, [conv]);
  const sheet = useRef<Sheet>(null);
  const { n } = (sheet.current = sheetOf(sheet.current, conv));
  const cols = useRef<HTMLDivElement>(null);
  /* 换过会话的淡进来；第一份不淡，那时整页自己正在淡入 */
  useLayoutEffect(() => {
    if (n && motionOn()) cols.current!.animate([{ opacity: 0 }, { opacity: 1 }], FADE_MS);
  }, [n]);
  useKeepFocus(box);

  const item = (task: TaskRow, today: boolean, fly: boolean) => (
    <TaskItem
      scope="page"
      {...{ task, today, fly, tz, now }}
      open={st.open === task.id}
      onTurn={turnTask}
    />
  );
  const column = (dated: boolean) =>
    groups
      .filter((g) => g.dated === dated)
      .map((g) => (
        <section key={g.key} className="tk-sec" aria-label={g.label}>
          <Head name={g.label} fly={dated ? undefined : g.key} count={g.tasks.length} />
          <TaskList sheet={n} slots={dated ? daySlots(g, tz, now) : plainSlots(g)}>
            {({ task, today }, fly) => item(task, today, fly)}
          </TaskList>
          {!g.tasks.length && (
            <p className="tk-blank" data-aside="">
              无进行中的任务
            </p>
          )}
        </section>
      ));
  const dayed = groups.some((g) => g.dated && g.tasks.length > 0);
  return (
    <div
      className="tk-page ll-col-scroll"
      ref={box}
      data-fly-clip=""
      data-under-head=""
      data-dayed={dayed ? '' : undefined}
    >
      {active.length > 0 && (
        <TaskFilter
          counts={counts}
          convs={new Map(active.map((t) => [t.conversation.id, t.conversation]))}
          total={active.length}
          conv={conv}
          onPick={(id) => id !== conv && pickTaskConv(id)}
        />
      )}
      <div className="tk-cols" ref={cols}>
        <div>
          {active.length ? column(true) : <p className="tk-blank">无进行中的任务</p>}
          {ended.length > 0 && (
            <Ended open={st.ended} count={ended.length} onOpen={unfold}>
              <TaskList
                sheet={n}
                slots={ended.map((task) => ({
                  key: String(task.id),
                  group: 'ended',
                  task,
                  today: false,
                }))}
              >
                {({ task }) => item(task, false, false)}
              </TaskList>
            </Ended>
          )}
        </div>
        {active.length > 0 && <div>{column(false)}</div>}
      </div>
    </div>
  );
}

const nextDue = (groups: readonly TaskGroup<TaskRow>[]) => {
  const due = groups.flatMap((g) => (g.dated ? g.tasks : []))[0]?.nextDueAt;
  return due ? Date.parse(due) : null;
};

function Head({ name, fly, count }: { name: string; fly?: string; count: number }) {
  return (
    <div className="tk-head" data-aside="">
      <h3>
        <span data-fly={fly}>{name}</span>
      </h3>
      <span>{count} 个</span>
    </div>
  );
}

/** 已结束的：默认收着，打开过才挂 */
function Ended({
  open,
  count,
  onOpen,
  children,
}: {
  open: boolean;
  count: number;
  onOpen: (el: HTMLElement) => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  const [shown, setShown] = useState(open);
  if (open && !shown) setShown(true);
  const was = useRef(open);
  useLayoutEffect(() => {
    if (open && !was.current) onOpen(ref.current!);
    was.current = open;
  }, [open]);
  return (
    <section className="tk-ended" aria-label="已结束" ref={ref}>
      <h3 data-aside="">
        <button type="button" aria-expanded={open} onClick={turnEnded}>
          <b>已结束</b>
          <span>{`最近 30 天 · ${count} 个`}</span>
          <Chevron />
        </button>
      </h3>
      <div className="tk-fold" data-open={open ? '' : undefined} inert={!open}>
        <div>{shown && children}</div>
      </div>
    </section>
  );
}

/* 带着焦点的那一样跟着会话一起没了（取消了它的最后一个任务，或者到点结束）：在任务里的给新的第一行，在筛选里的给选中的那一颗 */
function useKeepFocus(box: RefObject<HTMLElement | null>) {
  const now = document.activeElement;
  const at = box.current?.contains(now) ? now : null;
  useLayoutEffect(() => {
    if (!at || at.isConnected || document.activeElement !== document.body) return;
    const page = box.current!;
    const inTasks = at.closest('.tk-cols');
    if (inTasks) page.scrollTop = 0;
    const to =
      page.querySelector<HTMLElement>(
        inTasks ? '.tk-sec .tk-row' : '.tk-filter [aria-pressed="true"]',
      ) ?? page.closest<HTMLElement>('[tabindex="-1"]');
    to?.focus({ preventScroll: true });
  });
}

/* 打开时要看得见的那一行：展开着的，没有就是卡片里飞过来的头一行。露不出来就先滚到，外壳在这以后才量它飞到哪 */
function useFirstSight(box: RefObject<HTMLElement | null>, open: number | null) {
  useLayoutEffect(() => {
    const el = box.current!;
    const at = (key: string) => el.querySelector<HTMLElement>(key);
    const row =
      (open !== null && at(`[data-task="${open}"]`)) || at(`[data-slot="${cardFlying()}"]`);
    if (!row) return;
    const a = el.getBoundingClientRect();
    const r = row.getBoundingClientRect();
    const head = parseFloat(getComputedStyle(el).getPropertyValue('--ll-pane-ht'));
    if (r.bottom > a.bottom)
      el.scrollTop = Math.min(r.bottom - a.bottom + 12, r.top - a.top - head - 12);
  }, []);
}

export const TASKS_DEF: WidgetDef = {
  id: 'tasks',
  name: '任务',
  refreshOn: ['tasks:update', 'data:reset', 'link', 'today:update'],
  /* 进行中的任务数，和卡片里列着的一样多 */
  sub() {
    const n = tasksReady() ? activeTasks().length : 0;
    return n ? `${n} 个` : '';
  },
  Card: TasksCard,
  View: TasksView,
};
