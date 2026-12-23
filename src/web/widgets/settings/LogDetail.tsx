import { useMemo } from 'react';
import { copyText } from '@luoli/ui/clipboard';
import { Button, Tag } from '@luoli/ui/controls';
import { db } from '../../model/db';
import { fieldsOf, fullTimeText, levelName, parseLine } from '../../model/log-rules';
import { showReplyLogs } from '../../model/logs';
import { useBusRev } from '../../model/rev';
import { openFull } from '../../state/actions';
import { toast } from '../../state/ui';
import { DetailShell, DSection } from './Detail';
import { convNameOf } from '../../model/conv-kind';

/* 右栏：日志里一行的详情。标题是事件名；上面是级别、时间、会话，有错误时一节全文，再一节其余的字段 */

async function copyLine(line: string) {
  toast((await copyText(line)) ? '已复制' : '复制失败');
}

export function LogDetail({ at, line }: { at: number; line: string }) {
  useBusRev(['conv:add', 'conv:remove', 'conv:update', 'data:reset']);
  const e = useMemo(() => parseLine({ at, line }), [at, line]);
  const conv = e.conversationId ? db.conv(e.conversationId) : undefined;
  const fields = fieldsOf(e);
  return (
    <DetailShell title={<span className="lg-dtitle">{e.fields ? e.event : '原文'}</span>}>
      {e.fields ? (
        <div className="lg-dhead">
          <Tag
            tone={e.level >= 50 ? 'danger' : undefined}
            hue={e.level === 40 ? 'var(--ll-warning)' : undefined}
          >
            {levelName(e.level)}
          </Tag>
          {e.time !== undefined && <span className="lg-dtime">{fullTimeText(e.time)}</span>}
          {e.conversationId &&
            (conv ? (
              <Button
                variant="ghost"
                size="sm"
                title="打开会话"
                onClick={() => openFull('sessions', { convId: conv.id })}
              >
                {convNameOf(conv.title, conv.kind)}
              </Button>
            ) : (
              <span className="lg-dtime">{e.conversationId}</span>
            ))}
        </div>
      ) : (
        <pre className="lg-pre">{e.line}</pre>
      )}
      {e.reason && (
        <DSection title="错误原因">
          <pre className="lg-pre" data-level={e.level}>
            {e.reason}
          </pre>
        </DSection>
      )}
      {fields.length > 0 && (
        <DSection title="字段">
          <dl className="lg-fields">
            {fields.map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        </DSection>
      )}
      <div className="lg-dacts">
        {e.replyId && (
          <Button size="sm" onClick={() => showReplyLogs(e.replyId!)}>
            仅看此次回复
          </Button>
        )}
        <Button size="sm" onClick={() => void copyLine(line)}>
          复制原文
        </Button>
      </div>
    </DetailShell>
  );
}
