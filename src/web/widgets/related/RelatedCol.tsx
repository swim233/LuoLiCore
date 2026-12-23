import { Count, Empty, Tab, TabList, TabPanel, Tabs } from '@luoli/ui/controls';
import { Col } from '@luoli/ui/layout';
import { useStore } from '@luoli/ui/store';
import { db } from '../../model/db';
import { useBusRev } from '../../model/rev';
import { activeTasks, tasksReady } from '../../model/tasks';
import { InfoTab } from './InfoTab';
import { MemoryTab } from './MemoryTab';
import { DEFAULT_TAB, pickTab, relatedState } from './related-state';
import type { RelatedTab } from './related-state';
import { TasksTab } from './TasksTab';

/* 会话的右栏：「记忆」「任务」「信息」三个标签页（库的 Tabs，行的样子），宽 400。
   「会话」「此刻」两个全屏共用这一个，里面的内容都按传进来的会话（convId）取，不认识是哪个全屏；两处各自记着停在哪一页（scope，related-state.ts），
   换会话时标签页不变。标签后面的数：记忆是会话行带的条数，任务是这个会话进行中的任务数。
   - 记忆（MemoryTab.tsx）、任务（TasksTab.tsx）、信息（InfoTab.tsx）各一个文件；
   - hue：确认框（「清空」）窗体里光的颜色，用这个部件此刻的颜色；none：没有会话时栏里写什么。 */
export function RelatedCol({
  scope,
  convId,
  hue,
  label,
  none = { title: '未选择会话' },
}: {
  /** 记着标签页用的名字：用的地方自己定一个，不同的全屏不重名 */
  scope: string;
  convId: string | null;
  hue?: string;
  label: string;
  /** 没有会话可看时（「会话」里还没建的新对话）栏里写什么：现状一句，可以再加一句下一步；不写是「未选择会话」 */
  none?: { title: string; text?: string };
}) {
  useBusRev([
    'conv:update',
    'conv:add',
    'conv:remove',
    'memory:update',
    'tasks:update',
    'data:reset',
    'link',
  ]);
  const tab = useStore(relatedState, (s) => s.tabs[scope] ?? DEFAULT_TAB);
  const conv = db.conv(convId);
  const tasks = convId && tasksReady() ? activeTasks(convId).length : 0;
  return (
    <Col side="right" aria-label={label}>
      <Tabs value={tab} onValueChange={(v) => pickTab(scope, v as RelatedTab)} className="rl-tabs">
        <TabList variant="row" aria-label={label}>
          <Tab value="memory">
            记忆<Count>{conv?.memories ?? 0}</Count>
          </Tab>
          <Tab value="tasks">
            任务<Count>{tasks}</Count>
          </Tab>
          <Tab value="info">信息</Tab>
        </TabList>
        {conv && convId ? (
          <>
            <TabPanel value="memory" className="rl-panel">
              <MemoryTab convId={convId} hue={hue} />
            </TabPanel>
            <TabPanel value="tasks" className="rl-panel">
              <TasksTab convId={convId} />
            </TabPanel>
            <TabPanel value="info" className="rl-panel">
              <InfoTab convId={convId} />
            </TabPanel>
          </>
        ) : (
          <div className="rl-panel rl-none">
            <Empty title={none.title}>{none.text}</Empty>
          </div>
        )}
      </Tabs>
    </Col>
  );
}
