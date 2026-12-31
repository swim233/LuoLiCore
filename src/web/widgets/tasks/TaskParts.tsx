import { Fragment, useEffect, useRef, useState } from 'react';
import { Chevron, ConfirmButton, Fold, Tag } from '@luoli/ui/controls';
import { Kv, KvItem } from '@luoli/ui/layout';
import { toast } from '@luoli/ui/overlay';
import { fmtDateTime } from '../../lib/zone';
import { getSource } from '../../model/source';
import { checkBrief, descriptionText, scheduleLine, serverZone } from '../../model/tasks';
import type { TaskRow } from '../../model/types';
import { lastRunLines } from './last-run';
import { convTitleOf } from './where';
import { ConvName } from '../../components/ConvName';
import { convNameOf } from '../../model/conv-kind';

/* 任务的零件：「任务」全屏右栏的详情和会话全屏右栏里任务的展开用的是同一套，同一件事只有一种画法。
   - TaskKv：名称和值（库的 Kv）。第一项是任务内容的全文；定时任务写周期、下次触发，自行决定的再写处理方式（字由服务给）；监听任务写服务写成人话的几项（面板不自己拼）；然后是由谁创建、创建于；
     scope 是「all」（任务全屏）时再加所在会话（点它去「会话」的全屏），是「conv」（已经在这个会话的右栏里）时不写所在会话；
   - TaskLastRun：监听任务「上次执行」的情况：检查的一到两行（执行失败的是出错色）、触发过几次（结束了的任务也写）；
   - TaskDescription：监听任务的描述原文（默认收着）；
   - CancelTask：「取消任务」，危险的样子、要点两次，失败时写原因（钮还在写在钮上面，卸掉了出提示条）；
   - CheckBrief：行右边那一小格：监听任务检查的情况（「上次执行 21:38」、「尚未执行」、红色的「执行失败」、状态色的「条件成立」）。
   样式在 styles/task-parts.css。 */

/** 名称一列的宽：两处一样 */
const TASK_KV_W = 88;

export function TaskKv({
  task,
  now,
  scope,
  onOpenConv,
}: {
  task: TaskRow;
  now: number;
  scope: 'all' | 'conv';
  /** 点「所在会话」去哪（scope 为 all 时才有这一项） */
  onOpenConv?: (convId: string) => void;
}) {
  const tz = serverZone();
  const mon = task.monitor;
  const next = task.nextDueAt ? Date.parse(task.nextDueAt) : 0;
  return (
    <Kv labelWidth={TASK_KV_W}>
      {/* 行上写的可能是标题、可能是截断了的原文，全文一律在这里 */}
      <KvItem label="任务内容">{task.action}</KvItem>
      {mon ? (
        mon.facts.map((f) => (
          <Fragment key={f.label}>
            <KvItem label={f.label}>{f.text}</KvItem>
          </Fragment>
        ))
      ) : (
        <>
          <KvItem label="周期">{scheduleLine(task, tz)}</KvItem>
          <KvItem label="下次触发">{next ? fmtDateTime(next, tz, now) : '—'}</KvItem>
          {task.modeText && <KvItem label="处理方式">{task.modeText}</KvItem>}
        </>
      )}
      <KvItem label="由谁创建">{task.requestedBy.name}</KvItem>
      {scope === 'all' && (
        <KvItem label="所在会话">
          <ConvName title={convTitleOf(task.conversation)} kind={task.conversation.kind}>
            <button
              type="button"
              className="ll-link tp-conv"
              title={`在「会话」中打开 ${convNameOf(convTitleOf(task.conversation), task.conversation.kind)}`}
              onClick={() => onOpenConv?.(task.conversation.id)}
            >
              {convNameOf(convTitleOf(task.conversation), task.conversation.kind)}
            </button>
          </ConvName>
        </KvItem>
      )}
      <KvItem label="创建于">{fmtDateTime(Date.parse(task.createdAt), tz, now)}</KvItem>
    </Kv>
  );
}

export function TaskLastRun({ task, now }: { task: TaskRow; now: number }) {
  const lines = lastRunLines(task, serverZone(), now);
  if (!lines.length) return null;
  return (
    <div className="tp-last">
      {lines.map((l, i) => (
        <p key={i} data-kind={l.failing ? 'failing' : l.dim ? 'dim' : undefined}>
          {l.text}
        </p>
      ))}
    </div>
  );
}

export function TaskDescription({ task }: { task: TaskRow }) {
  if (!task.monitor) return null;
  return (
    <Fold
      className="tp-desc"
      headClassName="tp-desc-head"
      head={
        <>
          描述原文
          <Chevron />
        </>
      }
    >
      <pre className="tp-json ll-scrollbar" tabIndex={0}>
        {descriptionText(task.monitor)}
      </pre>
    </Fold>
  );
}

const ERR_MS = 6000;

/* 这一页里取消成功过的任务：切走又切回时钮是能点的，多发出去的那一个会回「任务已经结束了」，已经报过成功的不再报失败 */
const cancelled = new Set<number>();

/** 「取消任务」：第一次点变成「再点一次确认」，3 秒内再点才取消；取消中钮不能点，失败时在钮上面写原因（6 秒后收掉；全屏里钮在底栏，底栏往上长，钮的位置不动）。
    取消成功出提示条「已取消任务」，任务换成结束的样子（数据层里）。提示条在这里出，不留给用的地方：
    卡片和会话右栏里取消以后任务马上离开列表，钮已经卸掉了，卸掉以后也照样出。
    失败时钮已经卸掉了（切到别的任务、离开那一页）的，同一句用提示条出。用的地方换任务要换一个实例（按任务编号给 key） */
export function CancelTask({ task }: { task: TaskRow }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const alive = useRef(true);
  const errTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      clearTimeout(errTimer.current);
    };
  }, []);
  const cancel = async () => {
    setBusy(true);
    setErr('');
    try {
      await getSource().cancelTask(task.id);
      cancelled.add(task.id);
      toast('已取消任务');
      if (!alive.current) return;
      setBusy(false);
    } catch (e) {
      const why = e instanceof Error ? e.message : '取消失败';
      if (!alive.current) {
        if (!cancelled.has(task.id)) toast(`取消失败：${why}`, { tone: 'danger' });
        return;
      }
      setBusy(false);
      setErr(why);
      clearTimeout(errTimer.current);
      errTimer.current = setTimeout(() => alive.current && setErr(''), ERR_MS);
    }
  };
  if (task.status !== 'active') return null;
  return (
    <div className="tp-cancel">
      {err && (
        <div className="tp-err" role="status">
          取消失败：{err}
        </div>
      )}
      <ConfirmButton
        variant="danger"
        armedLabel="再点一次确认"
        disabled={busy}
        onConfirm={() => void cancel()}
      >
        {busy ? '取消中…' : '取消任务'}
      </ConfirmButton>
    </div>
  );
}

/** 行右边监听任务检查的那一小格：执行失败是红色标签、条件成立是状态色的标签（窗口自己的状态色，见 state/win-colors.ts），别的是一小行最淡的字；悬停有说明 */
export function CheckBrief({ task, now }: { task: TaskRow; now: number }) {
  const mon = task.monitor;
  if (!mon) return null;
  const brief = checkBrief(mon, serverZone(), now);
  if (brief.kind === 'failing')
    return (
      <Tag tone="danger" title={brief.hint}>
        {brief.text}
      </Tag>
    );
  if (brief.kind === 'matching')
    return (
      <Tag tone="accent" title={brief.hint}>
        {brief.text}
      </Tag>
    );
  return (
    <span className="ll-row-meta" title={brief.hint}>
      {brief.text}
    </span>
  );
}
