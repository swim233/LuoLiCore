import type { ReactNode } from 'react';
import { DEFAULT_LABELS } from '@luoli/ui/chat';
import { Button, Spinner, Title } from '@luoli/ui/controls';
import { IconX } from '@luoli/ui/icons';
import { WorkerBlock } from '../../components/worker/WorkerList';
import type { Line, Session } from '../../model/nowModel';
import { skippedText, withSkipped } from '../../model/parts';
import { fmtElapsed } from '../../model/status-bar';
import { fmtClockSec, fmtInput, fmtInt, replyOf } from './now-list';
import { Elapsed } from './NowParts';

/** 名称和值，没有的写「—」 */
function Item({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children ?? '—'}</dd>
    </div>
  );
}

function ToolRow({ l }: { l: Line }) {
  const bad = l.ok === false;
  return (
    <div className="now-tool" role="listitem">
      <span title={l.rawName}>{l.toolName || l.rawName || '工具'}</span>
      <span className="now-tool-arg" title={withSkipped(l.label ?? '', l.skipped)}>
        {l.label}
      </span>
      <span className="now-tool-d" data-bad={bad ? '' : undefined}>
        {bad && <IconX role="img" aria-label={DEFAULT_LABELS.error} />}
        {l.skipped ? (
          skippedText(l.skipped)
        ) : l.done ? (
          l.ms !== undefined && fmtElapsed(l.ms)
        ) : (
          <Spinner />
        )}
      </span>
    </div>
  );
}

/* 「此刻」整页的右边：这次回复的详情、工具调用、正在执行的 worker */
export function NowSide({ s, onOpen }: { s: Session; onOpen: () => void }) {
  const reply = replyOf(s, Date.now());
  return (
    <section className="now-side ll-col-scroll" aria-label="对话详情">
      <Title level="sec">对话详情</Title>
      <dl className="now-kv">
        <Item label="触发">{reply.trigger}</Item>
        <Item label="开始">{reply.startAt !== null ? fmtClockSec(reply.startAt) : null}</Item>
        <Item label="用时">
          {s.active && s.requestAt !== undefined ? (
            <Elapsed since={s.requestAt} />
          ) : reply.durationMs !== null ? (
            fmtElapsed(reply.durationMs)
          ) : null}
        </Item>
        <Item label="步数">{reply.steps}</Item>
        <Item label="输入">{fmtInput(reply.usage)}</Item>
        <Item label="输出">
          {reply.usage?.output !== undefined ? fmtInt(reply.usage.output) : null}
        </Item>
      </dl>
      <Button className="now-open" onClick={onOpen}>
        在会话中打开
      </Button>
      {reply.tools.length > 0 && (
        <div className="now-tools">
          <Title level="sec" count={`${reply.tools.length} 次`}>
            工具调用
          </Title>
          <div role="list" aria-label="这次回复里的工具调用">
            {reply.tools.map((l) => (
              <ToolRow key={l.id} l={l} />
            ))}
          </div>
        </div>
      )}
      <WorkerBlock where="side" />
    </section>
  );
}
