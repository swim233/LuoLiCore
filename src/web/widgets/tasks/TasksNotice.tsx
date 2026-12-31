import type { ReactNode } from 'react';
import { Button, Empty } from '@luoli/ui/controls';
import { ReadFailed } from '../../components/ReadFailed';
import type { LinkPhase } from '../../model/link';
import { refreshTasks } from '../../model/sync';
import { activeTasks, tasksProblem, tasksReady } from '../../model/tasks';
import { useAssistantName } from '../../model/who';

/** 任务还没取到时写什么；取到了是 null。取到过以后连不上的内容留着，左上角说过了，所以只管手上没有任务的三种：
    - 第一次取就连不上：「任务读取失败」加「重试」（等于左上角的「立即重连」）；
    - 连着、但取任务失败：写原因，服务版本旧写「核心服务版本过旧，请重启服务」；「重试」只再取一次任务；
    - 还在路上：「加载中…」。 */
export function tasksNotice(phase: LinkPhase): ReactNode {
  if (tasksReady()) return null;
  if (phase === 'down') return <ReadFailed title="任务读取失败" />;
  const problem = tasksProblem();
  if (!problem) return <Empty title="加载中…" />;
  return (
    <Empty title={problem.title} action={<Button onClick={() => void refreshTasks()}>重试</Button>}>
      {problem.detail}
    </Empty>
  );
}

/** 再加上「尚无任务」。others 是除了进行中的，还有没有别的可以看 */
export function useTasksNotice(phase: LinkPhase): (others: boolean) => ReactNode {
  const name = useAssistantName();
  return (others) =>
    tasksNotice(phase) ??
    (activeTasks().length || others ? null : (
      <Empty title="尚无任务">与{name}对话以创建任务</Empty>
    ));
}
