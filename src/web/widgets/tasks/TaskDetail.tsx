import { Empty, Tag, Title } from '@luoli/ui/controls';
import type { ReactNode } from 'react';
import { Col, ColHead, ColScroll } from '@luoli/ui/layout';
import { checkBrief, END_TEXT, endKind, serverZone } from '../../model/tasks';
import type { TaskRow } from '../../model/types';
import { lastRunLines } from './last-run';
import { CancelTask, TaskDescription, TaskKv, TaskLastRun } from './TaskParts';

/* 「任务」全屏的右栏：选中的任务的详情。栏头写「任务详情」，下面是任务内容（标题）、一排标签、名称和值、「上次执行」（监听任务）、描述原文（监听任务，收着），
   「取消任务」固定在最下面（进行中的才有，已结束的没有）。名称和值、上次执行、描述原文、取消都是 TaskParts.tsx 里的，会话右栏里任务的展开用的是同一套。
   没选中（或选中的任务不在了）时居中写一句。数据更新时详情跟着更新；选中的任务结束了，详情留着、变成已结束的样子。 */

/** 状态标签：进行中、条件成立、执行失败（监听任务），已结束的写怎么结束的 */
function statusTag(task: TaskRow, now: number): ReactNode {
  const end = endKind(task);
  if (end) return <Tag>{END_TEXT[end]}</Tag>;
  const mon = task.monitor;
  if (mon) {
    const b = checkBrief(mon, serverZone(), now);
    if (b.kind === 'failing') return <Tag tone="danger">{b.text}</Tag>;
    if (b.kind === 'matching') return <Tag tone="accent">{b.text}</Tag>;
  }
  return <Tag tone="ok">进行中</Tag>;
}

export function TaskDetail({
  task,
  idle,
  now,
  onOpenConv,
}: {
  task: TaskRow | null;
  /** 任务还没取到：栏头以外什么也不写 */
  idle?: boolean;
  now: number;
  onOpenConv: (convId: string) => void;
}) {
  return (
    <Col side="right" aria-label="任务详情">
      <ColHead>
        <Title level="col">任务详情</Title>
      </ColHead>
      {task ? (
        <>
          <ColScroll className="tk-det-scroll">
            <div className="tk-det" data-id={task.id}>
              <div className="tk-det-top">
                <h4 className="tk-det-title">{task.title ?? task.action}</h4>
                <div className="tk-det-tags">
                  <Tag>{task.monitor ? '监听' : '定时'}</Tag>
                  {statusTag(task, now)}
                </div>
              </div>
              <TaskKv task={task} now={now} scope="all" onOpenConv={onOpenConv} />
              {lastRunLines(task, serverZone(), now).length > 0 && (
                <div className="tk-det-last">
                  <Title level="sec">上次执行</Title>
                  <div className="ll-inset" data-size="sm">
                    <TaskLastRun task={task} now={now} />
                  </div>
                </div>
              )}
              <TaskDescription task={task} />
            </div>
          </ColScroll>
          {task.status === 'active' && (
            <div className="tk-foot">
              {/* 按任务分开：上一个任务的「取消中…」「取消失败」不能带到这一个上 */}
              <CancelTask key={task.id} task={task} />
            </div>
          )}
        </>
      ) : idle ? null : (
        <div className="tk-det-none">
          <Empty flat title="点一个任务，查看其详情" />
        </div>
      )}
    </Col>
  );
}
