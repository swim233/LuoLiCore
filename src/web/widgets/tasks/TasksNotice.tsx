import type { ReactNode } from 'react';
import { Button, Empty } from '@luoli/ui/controls';
import { ReadFailed } from '../../components/ReadFailed';
import type { LinkPhase } from '../../model/link';
import { refreshTasks } from '../../model/sync';
import { tasksProblem, tasksReady } from '../../model/tasks';

/* 任务还没取到时（卡片和全屏）写什么；取到了是 null，内容照常显示。
   取到过以后连不上：内容留着、不写连接中断（顶栏说过了），所以这里只管「手上没有任务」的三种：
   - 连不上（第一次取就连不上）：「任务读取失败」加「重试」（等于顶栏的「立即重连」）；
   - 连着、但取任务失败：接口出错写「任务读取失败」加原因，服务版本旧写「核心服务版本过旧，请重启服务」；「重试」再取一次任务，和连接状态分开；
   - 还在路上：「加载中…」。 */
export function tasksNotice(phase: LinkPhase, flat?: boolean): ReactNode {
  if (tasksReady()) return null;
  if (phase === 'down') return <ReadFailed flat={flat} title="任务读取失败" />;
  const problem = tasksProblem();
  if (!problem) return <Empty flat={flat} title="加载中…" />;
  return (
    <Empty
      flat={flat}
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
}
