import { Fragment, useEffect, useId, useRef, useState } from 'react';
import {
  Button,
  Chevron,
  ConfirmButton,
  Empty,
  Fold,
  RowButton,
  RowList,
  Tag,
} from '@luoli/ui/controls';
import { ColScroll, Kv, KvItem } from '@luoli/ui/layout';
import { fmtWhen } from '../../lib/zone';
import { useLinkPhase } from '../../model/link';
import { useBusRev } from '../../model/rev';
import { getSource } from '../../model/source';
import { refreshTasks } from '../../model/sync';
import {
  activeTasks,
  checkBrief,
  checkLines,
  descriptionText,
  dueSentence,
  scheduleLine,
  serverZone,
  tasksProblem,
  tasksReady,
} from '../../model/tasks';
import type { TaskRow } from '../../model/types';
import { useClockTick } from '../tasks/TaskItem';
import { scheduledFirst } from './related-rules';

/* 右栏「任务」页：这个会话进行中的任务，定时的在前、监听的在后（related-rules.ts 的 scheduledFirst）。样式在 styles/related.css。
   - 一行（库的 RowButton，整行能点）：任务内容、一句人话的周期加「由 … 创建」；右边是下次触发的时间，监听任务是检查的情况（「上次执行 21:38」「尚未执行」，
     执行失败是红色的标签，条件成立的任务当前成立时是蓝色的「条件成立」标签），再右边一个箭头；
   - 点整行在原地展开（定时的、监听的都能展开；可以同时开几个，数据更新时展开的状态不变：状态在这个组件里，组件按任务编号一直在）：
     定时的写周期、下次触发、创建者、任务内容；监听的写服务给的人话的几行、检查的情况、触发的次数、描述原文（默认收着）；
   - 「取消任务」要点两次（第一次变成「再点一次确认」，3 秒内再点才取消）；成功后这个任务离开这一页，失败时在按钮下面写原因。 */

const ERR_MS = 6000;

function TaskItem({ task, now }: { task: TaskRow; now: number }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const detailId = useId();
  const alive = useRef(true);
  const errTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(
    () => () => {
      alive.current = false;
      clearTimeout(errTimer.current);
    },
    [],
  );
  const tz = serverZone();
  const mon = task.monitor;
  const next = task.nextDueAt ? Date.parse(task.nextDueAt) : 0;
  const brief = mon ? checkBrief(mon, tz, now) : null;
  const cancel = async () => {
    setBusy(true);
    setErr('');
    try {
      await getSource().cancelTask(task.id);
      // 成功：服务的新样子已经放进数据层，这个任务离开这一页，这个组件随之卸载
    } catch (e) {
      if (!alive.current) return;
      setBusy(false);
      setErr(e instanceof Error ? e.message : '取消失败');
      clearTimeout(errTimer.current);
      errTimer.current = setTimeout(() => alive.current && setErr(''), ERR_MS);
    }
  };
  const due = mon ? dueSentence(task, tz, now) : null;
  return (
    <div className="rl-task" role="listitem" data-id={task.id}>
      <RowButton
        wrap
        className="rl-task-row"
        selected={open}
        aria-expanded={open}
        aria-controls={detailId}
        onClick={() => setOpen(!open)}
        title={task.action}
        sub={[scheduleLine(task, tz), `由 ${task.requestedBy.name} 创建`].join(' · ')}
        side={
          <span className="rl-task-side">
            {brief ? (
              brief.kind === 'failing' ? (
                <Tag tone="danger" title={brief.hint}>
                  {brief.text}
                </Tag>
              ) : brief.kind === 'matching' ? (
                <Tag tone="accent" title={brief.hint}>
                  {brief.text}
                </Tag>
              ) : (
                <span className="ll-row-meta" title={brief.hint}>
                  {brief.text}
                </span>
              )
            ) : (
              <span className="rl-next" title="下次触发">
                {next ? fmtWhen(next, tz, now) : ''}
              </span>
            )}
            <Chevron dir={open ? 'down' : 'right'} />
          </span>
        }
      />
      <div id={detailId} className="rl-detail" data-open={open ? '' : undefined} inert={!open}>
        <div className="rl-detail-in ll-inset" data-size="sm">
          {mon ? (
            <>
              <Kv labelWidth={72}>
                {mon.facts.map((f) => (
                  <Fragment key={f.label}>
                    <KvItem label={f.label}>{f.text}</KvItem>
                  </Fragment>
                ))}
              </Kv>
              {task.status === 'active' && (
                <div className="rl-checks">
                  {checkLines(mon, tz, now).map((line, i) => (
                    <p key={i} data-kind={line.failing ? 'failing' : undefined}>
                      {line.text}
                    </p>
                  ))}
                </div>
              )}
              {due && <p className="rl-due">{due}</p>}
              <Fold
                className="rl-desc"
                headClassName="rl-desc-head"
                head={
                  <>
                    描述原文
                    <Chevron />
                  </>
                }
              >
                <pre className="rl-json ll-scrollbar" tabIndex={0}>
                  {descriptionText(mon)}
                </pre>
              </Fold>
            </>
          ) : (
            <Kv labelWidth={72}>
              <KvItem label="周期">{task.scheduleText}</KvItem>
              <KvItem label="下次触发">{next ? fmtWhen(next, tz, now) : '—'}</KvItem>
              <KvItem label="创建者">{task.requestedBy.name}</KvItem>
              <KvItem label="任务内容">{task.action}</KvItem>
            </Kv>
          )}
          <div className="rl-task-foot">
            <ConfirmButton
              variant="danger"
              armedLabel="再点一次确认"
              disabled={busy}
              onConfirm={() => void cancel()}
            >
              {busy ? '取消中…' : '取消任务'}
            </ConfirmButton>
          </div>
          {err && (
            <div className="rl-err" role="status">
              取消失败：{err}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function TasksTab({ convId }: { convId: string }) {
  useBusRev(['tasks:update', 'data:reset', 'link', 'today:update']);
  const phase = useLinkPhase();
  const now = useClockTick();
  const ready = tasksReady();
  const problem = tasksProblem();
  // 连不上核心服务时已经取到的任务照样留着（顶栏说过了）
  const list = ready ? scheduledFirst(activeTasks(convId)) : [];
  let note: React.ReactNode = null;
  if (!ready && problem)
    note = (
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
  else if (!ready) note = phase === 'down' ? null : <Empty title="加载中…" />;
  else if (!list.length) note = <Empty title="尚无任务" />;
  return (
    <ColScroll className="rl-scroll">
      {note ?? (
        <RowList role="list" aria-label="此会话进行中的任务">
          {list.map((t) => (
            <TaskItem key={t.id} task={t} now={now} />
          ))}
        </RowList>
      )}
    </ColScroll>
  );
}
