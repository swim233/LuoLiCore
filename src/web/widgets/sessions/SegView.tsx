import { useId, useState } from 'react';
import { ChatTime } from '@luoli/ui/chat';
import { Chevron, formatDay, fullDay } from '@luoli/ui/controls';
import { useNow } from '../../lib/now';
import type { Segment } from '../../model/types';

/* 时间线里居中的几行：换日、以下是新消息、段的分隔线（带「摘要」，点开在下面看这一段开始时的摘要）。样式在 styles/log-parts.css */

const SEG_REASON = {
  first: '会话开始',
  idle: '空闲 4 小时后开始新的一段',
  compress: '上下文太长，压缩后开始新的一段',
  'content-filter': '内容被拒后压缩',
  manual: '手动压缩',
  clear: '清空',
};

export function DayLine({ at }: { at: number }) {
  /* 过了零点，「今天」变成「昨天」 */
  const now = useNow(60_000, { wake: true });
  return (
    <div className="lm-day">
      <time title={fullDay(at)}>{formatDay(at, now)}</time>
    </div>
  );
}

export const NewLine = () => <div className="lm-new">以下是新消息</div>;

export function SegView({ seg }: { seg: Segment }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const who = seg.startedBy?.name;
  return (
    <div className="lm-seg">
      <div className="lm-seg-line">
        <span className="lm-seg-text">
          {SEG_REASON[seg.startReason]}
          {who && (
            <>
              {' · '}
              <span className="lm-seg-who" title={who}>
                {who}
              </span>
            </>
          )}
          {' · '}
          <ChatTime at={Date.parse(seg.createdAt)} />
        </span>
        {seg.priorSummary && (
          <button
            type="button"
            className="lm-seg-btn"
            aria-expanded={open}
            aria-controls={id}
            onClick={() => setOpen(!open)}
          >
            摘要
            <Chevron edge="end" />
          </button>
        )}
      </div>
      {seg.priorSummary && (
        <div id={id} className="lm-fold" data-open={open ? '' : undefined} inert={!open}>
          <div>
            <div className="lm-seg-sum">
              <small>这一段开始时的摘要</small>
              {seg.priorSummary}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
