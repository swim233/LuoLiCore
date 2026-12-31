import { Fragment } from 'react';
import { Button, Chevron, Fold } from '@luoli/ui/controls';
import { fmtDateTime } from '../../lib/zone';
import { checkLines, descriptionText, dueSentence, scheduleLine } from '../../model/tasks';
import type { TaskRow } from '../../model/types';
import { showConv } from '../../state/actions';
import { CancelTask } from './CancelTask';

/** 卡片里、整页里、会话的资料里 */
export type Scope = 'card' | 'page' | 'info';

/* 卡片里地方小，只写要紧的几项，其余的在整页里看 */
const CARD_FACTS = ['周期', '监听间隔', '由谁创建', '下次触发'];

/* 监听任务的几项由核心服务写成人话，面板不自己拼 */
function factsOf(task: TaskRow, tz: string | undefined, now: number): [string, string][] {
  const mon = task.monitor?.facts.map((f): [string, string] => [f.label, f.text]);
  const next = task.nextDueAt && fmtDateTime(Date.parse(task.nextDueAt), tz, now);
  return [
    ...(mon ?? [['周期', scheduleLine(task, tz)] as [string, string]]),
    ...(next ? [['下次触发', next] as [string, string]] : []),
    ...(task.modeText ? [['处理方式', task.modeText] as [string, string]] : []),
    ['由谁创建', task.requestedBy.name],
    ['创建于', fmtDateTime(Date.parse(task.createdAt), tz, now)],
  ];
}

/** 展开以后的：任务内容的全文、检查的情况和触发过几次、几项名称和值、描述原文（监听任务）、两颗钮。样式在 styles/task-parts.css */
export function TaskDetail({
  task,
  scope,
  shown,
  whole,
  tz,
  now,
}: {
  task: TaskRow;
  scope: Scope;
  /** 展开着 */
  shown: boolean;
  /** 写不写任务内容的全文：上面那一行已经写全了的不写 */
  whole: boolean;
  tz: string | undefined;
  now: number;
}) {
  const card = scope === 'card';
  const live = task.status === 'active';
  const due = dueSentence(task, tz, now);
  const lines = [
    ...(task.monitor && live ? checkLines(task.monitor, tz, now) : []),
    ...(due ? [{ text: due, failing: undefined }] : []),
  ].filter((l) => !card || l.failing);
  const all = factsOf(task, tz, now);
  const facts = card ? CARD_FACTS.flatMap((label) => all.filter(([name]) => name === label)) : all;
  return (
    /* 卡片里点到文字上不算点空处，不长成整页（shell/SideCard.tsx） */
    <div className="tk-more" data-aside="" onClick={(e) => e.stopPropagation()}>
      {whole && <p className="tk-text">{task.action}</p>}
      {lines.length > 0 && (
        <div className="tk-runs">
          {lines.map((l) => (
            <p key={l.text} data-failing={l.failing ? '' : undefined}>
              {l.text}
            </p>
          ))}
        </div>
      )}
      <dl className="tk-facts">
        {facts.map(([label, text]) => (
          <Fragment key={label}>
            <dt>{label}</dt>
            <dd>{text}</dd>
          </Fragment>
        ))}
      </dl>
      {task.monitor && !card && (
        <Fold
          className="tk-json"
          head={
            <>
              描述原文
              <Chevron />
            </>
          }
        >
          <pre className="ll-scrollbar" tabIndex={0}>
            {descriptionText(task.monitor)}
          </pre>
        </Fold>
      )}
      {(scope !== 'info' || live) && (
        <div className="tk-acts">
          {scope !== 'info' && (
            <Button size={card ? 'sm' : undefined} onClick={() => showConv(task.conversation.id)}>
              在会话中打开
            </Button>
          )}
          {live && <CancelTask id={task.id} shown={shown} size={card ? 'sm' : undefined} />}
        </div>
      )}
    </div>
  );
}
