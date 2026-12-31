import { useRef } from 'react';
import { Empty, Tab, TabList, TabPanel, Tabs } from '@luoli/ui/controls';
import { useStore } from '@luoli/ui/store';
import { db } from '../../model/db';
import { useBusRev } from '../../model/rev';
import { activeTasks, tasksReady } from '../../model/tasks';
import { CountTab } from './CountTab';
import { InfoTab } from './InfoTab';
import { MemoryTab } from './MemoryTab';
import { pickTab, relatedState } from './related-state';
import type { RelatedTab } from './related-state';
import { TasksTab } from './TasksTab';

/** 会话资料的「记忆」「任务」「信息」三页，换会话时停在原来那一页。convId 是 null 时是还没建的新对话 */
export function RelatedCol({ convId, label }: { convId: string | null; label: string }) {
  useBusRev([
    'conv:update',
    'conv:add',
    'conv:remove',
    'memory:update',
    'tasks:update',
    'data:reset',
    'link',
  ]);
  const tab = useStore(relatedState, (s) => s.tab);
  /* 打开时就在的那一页不动，换过页签以后才有动画 */
  const first = useRef(tab);
  const turned = useRef(false);
  if (tab !== first.current) turned.current = true;
  const conv = db.conv(convId);
  const tasks = convId && tasksReady() ? activeTasks(convId).length : 0;
  if (!conv)
    return (
      <Empty title={convId === null ? '对话尚未创建' : '未选择会话'}>
        {convId === null && '发送第一条消息后，才有记忆、任务和信息'}
      </Empty>
    );
  return (
    <Tabs
      value={tab}
      onValueChange={(v) => pickTab(v as RelatedTab)}
      className="rl-tabs"
      data-turned={turned.current ? '' : undefined}
    >
      <TabList variant="row" aria-label={label}>
        <CountTab value="memory" label="记忆" count={conv.memories} />
        <CountTab value="tasks" label="任务" count={tasks} />
        <Tab value="info">信息</Tab>
      </TabList>
      <TabPanel value="memory" className="rl-panel">
        <MemoryTab key={conv.id} convId={conv.id} />
      </TabPanel>
      <TabPanel value="tasks" className="rl-panel">
        <TasksTab convId={conv.id} />
      </TabPanel>
      <TabPanel value="info" className="rl-panel">
        <InfoTab convId={conv.id} />
      </TabPanel>
    </Tabs>
  );
}
