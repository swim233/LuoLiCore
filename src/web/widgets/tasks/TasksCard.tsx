import { useState } from 'react';
import { Empty } from '@luoli/ui/controls';
import { useStore } from '@luoli/ui/store';
import { useNow } from '../../lib/now';
import { db } from '../../model/db';
import { useLinkPhase } from '../../model/link';
import { useBusRev } from '../../model/rev';
import { activeTasks, serverZone, tasksReady } from '../../model/tasks';
import { useAssistantName } from '../../model/who';
import { CARD_EVENTS, pickCardConv, taskCardState } from './card-filter';
import type { AgendaProps } from './card-parts';
import { splitTasks } from './card-rules';
import { useMinuteClock } from './minute-clock';
import { TaskAgenda } from './TaskAgenda';
import { tasksNotice } from './TasksNotice';
import { convCounts, resolveConv, sectionsOf } from './tasks-rules';

/* 「任务」在桌面上的卡片：日程（TaskAgenda.tsx）。没有「距下一个多久」的大字、60 格的刻度和竖线串起来的时间线，和会话卡片一个路子：行、头像、小标签、小节标题。
   一个任务一行，下一个要触发的定时任务突出一下、带小标签「23 分钟后」；点一行在原地展开详情（和全屏的详情是同一套零件，可以同时开几个，数据更新时不收起）；能按会话筛。
   已结束的任务不在卡片上（要看进全屏）。
   「23 分钟后」每分钟变一次：定时器对齐到离下次触发的整分钟，只让这张卡片重画（minute-clock.ts）。
   没有任务（加载中、连不上、取失败、确实没有）时写提示。样式在 styles/card-tasks.css。 */
function Body({ active }: { active: ReturnType<typeof activeTasks> }) {
  const st = useStore(taskCardState, (s) => s);
  useNow(30_000, { wake: true }); // 每 30 秒重画一次：「今天、明天」过了零点要跟着变
  const [open, setOpen] = useState<ReadonlySet<number>>(() => new Set());
  const counts = convCounts(
    active,
    db.sorted().map((c) => c.id),
  );
  /* 筛的会话没有进行中的任务了就回到「全部」 */
  const conv = resolveConv(st.conv, counts);
  const sections = sectionsOf(active, [], conv);
  const split = splitTasks([...sections.timed, ...sections.monitors]);
  const nextAt = split.scheduled && split.next?.nextDueAt ? Date.parse(split.next.nextDueAt) : null;
  useMinuteClock(nextAt);
  const props: AgendaProps = {
    now: Date.now(),
    tz: serverZone(),
    timed: sections.timed,
    monitors: sections.monitors,
    nextId: split.scheduled ? split.next!.id : null,
    open,
    toggle: (id) =>
      setOpen((s) => {
        const n = new Set(s);
        if (!n.delete(id)) n.add(id);
        return n;
      }),
    counts,
    titles: new Map(active.map((t) => [t.conversation.id, t.conversation])),
    conv,
    pick: pickCardConv,
    total: active.length,
  };
  return <TaskAgenda {...props} />;
}

export function TasksCard() {
  const phase = useLinkPhase();
  useBusRev([...CARD_EVENTS]);
  const name = useAssistantName();
  // 取任务失败只影响这个部件（写原因），和连接状态分开；取到过以后连不上，内容留着
  const ready = tasksReady();
  const active = ready ? activeTasks() : [];
  if (ready && active.length) return <Body active={active} />;
  const notice = tasksNotice(phase, true) ?? (
    <Empty flat title="尚无任务">
      与{name}对话以创建任务
    </Empty>
  );
  return <div className="dk-note">{notice}</div>;
}
