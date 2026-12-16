import { useEffect, useRef, useState } from 'react';
import { ChatTyping } from '@luoli/ui/chat';
import type { ChatSide } from '@luoli/ui/chat';
import { Button, Chevron, Time } from '@luoli/ui/controls';
import { EASE_OUT_CSS } from '@luoli/ui/easing';
import { motionOn } from '@luoli/ui/motion';
import { useGlass } from '../../components/Bubble';
import type { Segment } from '../../model/types';
import { useAssistantName } from '../../model/who';

/* 时间线里的两样小东西：段的分隔线（带「摘要」钮，点开在原地展开这一段开始时的摘要）、洛璃正在回复时的三个点。
   网页会话和别的会话的时间线（Timeline.tsx）共用。样式在 styles/log-parts.css 和 app.css。 */
const SEG_REASON = {
  first: '会话开始',
  idle: '空闲 4 小时后开始新的一段',
  compress: '上下文太长，压缩后开始新的一段',
  manual: '手动压缩',
  clear: '清空',
};

export function SegView({ seg }: { seg: Segment }) {
  const [open, setOpen] = useState(false);
  const sumRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open && motionOn() && sumRef.current)
      sumRef.current.animate(
        [
          { opacity: 0, transform: 'translateY(-6px)' },
          { opacity: 1, transform: 'none' },
        ],
        { duration: 260, easing: EASE_OUT_CSS },
      );
  }, [open]);
  return (
    <div className="seg">
      <div className="seg-line">
        {seg.startedBy?.name ? (
          <span className="seg-text">
            <span className="seg-reason">{SEG_REASON[seg.startReason]}</span>
            <span className="seg-dot"> · </span>
            <span className="seg-who" title={seg.startedBy.name}>
              {seg.startedBy.name}
            </span>
            <span className="seg-time">
              {' · '}
              <Time clock value={Date.parse(seg.createdAt)} />
            </span>
          </span>
        ) : (
          <span>
            {SEG_REASON[seg.startReason]} · <Time clock value={Date.parse(seg.createdAt)} />
          </span>
        )}
        {seg.priorSummary && (
          <Button size="xs" aria-expanded={open} onClick={() => setOpen(!open)}>
            摘要
            <Chevron edge="end" />
          </Button>
        )}
      </div>
      {seg.priorSummary && open && (
        <div className="seg-sum ll-inset" ref={sumRef}>
          <b>这一段开始时的摘要</b>
          {seg.priorSummary}
        </div>
      )}
    </div>
  );
}

/** 正在回复：洛璃的气泡里三个点（库的 ChatTyping）。side：别的会话的时间线里在右，网页会话里在左 */
export function TypingView({ side }: { side: ChatSide }) {
  const luoli = useAssistantName();
  const glass = useGlass();
  return <ChatTyping side={side} name={luoli} glass={glass} />;
}
