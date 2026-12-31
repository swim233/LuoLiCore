import { Fragment, useLayoutEffect, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import { copyText } from '@luoli/ui/clipboard';
import { Button } from '@luoli/ui/controls';
import { convNameOf } from '../../model/conv-kind';
import { db } from '../../model/db';
import { fieldsOf, fullTimeText, levelName } from '../../model/log-rules';
import type { LogEntry } from '../../model/log-rules';
import { showReplyLogs } from '../../model/logs';
import { useBusRev } from '../../model/rev';
import { closeDetail } from '../../model/settings-nav';
import { openFull } from '../../state/actions';
import { toast } from '../../state/ui';
import { isLong } from './log-rows';

/* 日志里一行的详情，在这一行下面展开。名称和值排成左右两半，半栏放不下的值单独占一整行，排在后面 */

async function copyLine(line: string) {
  if (await copyText(line)) toast('已复制');
  else toast('复制失败', { tone: 'danger' });
}

/** 点了以后整页换过，焦点放到「仅此次回复」的叉上 */
function onlyReply(id: string) {
  closeDetail();
  showReplyLogs(id);
  window.setTimeout(() => {
    document.querySelector<HTMLElement>('.log-only button')?.focus({ preventScroll: true });
  }, 0);
}

function Item({
  name,
  tone,
  wide,
  mono,
  children,
}: {
  name: string;
  tone?: 'warn' | 'danger';
  wide?: boolean;
  /** 原文 */
  mono?: boolean;
  children: ReactNode;
}) {
  return (
    <>
      <dt data-code={/^[a-z]/i.test(name) ? '' : undefined}>
        {/* 一行写不下时在两个词中间断 */}
        {name.split(/(?<=[._])|(?<=[a-z])(?=[A-Z])/).map((part, i) => (
          <Fragment key={i}>
            {i > 0 && <wbr />}
            {part}
          </Fragment>
        ))}
      </dt>
      <dd
        data-wide={wide ? '' : undefined}
        data-tone={tone}
        data-code={mono ? '' : undefined}
        data-url={typeof children === 'string' && /^https?:/.test(children) ? '' : undefined}
      >
        {children}
      </dd>
    </>
  );
}

export function LogDetail({ e, row }: { e: LogEntry; row: RefObject<HTMLElement | null> }) {
  useBusRev(['conv:add', 'conv:remove', 'conv:update', 'data:reset']);
  /* 错误原因在上面那一行里已经写全了，就不再写一遍 */
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const text = row.current?.querySelector('.log-text');
    setCut(!!e.reason && (e.reason.includes('\n') || !text || text.scrollWidth > text.clientWidth));
  }, [e, row]);
  const conv = e.conversationId ? db.conv(e.conversationId) : undefined;
  const fields = fieldsOf(e);
  return (
    <div className="log-detail">
      <dl>
        {cut && (
          <Item name="错误原因" tone={e.level >= 50 ? 'danger' : 'warn'} wide>
            {e.reason}
          </Item>
        )}
        {e.fields ? (
          <>
            {e.time !== undefined && <Item name="时间">{fullTimeText(e.time)}</Item>}
            <Item name="级别">{levelName(e.level)}</Item>
          </>
        ) : (
          <Item name="原文" wide mono>
            {e.line}
          </Item>
        )}
        {conv && (
          <Item name="会话">
            <button
              type="button"
              className="log-link"
              title="打开会话"
              onClick={() => openFull('sessions', { convId: conv.id })}
            >
              {convNameOf(conv.title, conv.kind)}
            </button>
          </Item>
        )}
        {[false, true].map((long) =>
          fields
            .filter(([, v]) => isLong(v) === long)
            .map(([k, v]) => (
              <Item key={k} name={k} wide={long}>
                {v}
              </Item>
            )),
        )}
      </dl>
      <div className="log-acts">
        {e.replyId && (
          <Button size="sm" onClick={() => onlyReply(e.replyId!)}>
            仅看此次回复
          </Button>
        )}
        <Button size="sm" onClick={() => void copyLine(e.line)}>
          复制原文
        </Button>
      </div>
    </div>
  );
}
