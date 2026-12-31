import { useRef, useState } from 'react';
import { Count, IconButton } from '@luoli/ui/controls';
import { IconMore } from '@luoli/ui/icons';
import { Pane } from '@luoli/ui/scroll';
import { useStore } from '@luoli/ui/store';
import { JumpDown } from '../../components/JumpDown';
import { Moon } from '../../components/Moon';
import type { BusEventName } from '../../model/bus';
import { db } from '../../model/db';
import { loadViewOf, useLinkPhase } from '../../model/link';
import { useBusRev } from '../../model/rev';
import { useAssistantName } from '../../model/who';
import { chatFootRef } from '../../shell/toast-place';
import { toggleInfo } from '../../state/actions';
import { useDesk } from '../../state/desk';
import { convsLoaded, currentOf } from './conv-rules';
import { convsOf, emptyOf } from './ConvList';
import { ConvHeadTitle, ConvInput, hasInput, jumpClickOf } from './ConvPane';
import { sessState } from './sessionsState';
import { Timeline } from './Timeline';

const EVENTS: BusEventName[] = [
  'message',
  'conv:add',
  'conv:remove',
  'conv:update',
  'unread',
  'status',
  'data:reset',
  'link',
];

/* 中间的对话：时间线铺满整块（Timeline.tsx），上面浮着标题（头像、名字、种类、条数，右边「…」把右列换成这个会话的资料），
   下面浮着输入区（网页会话和新对话才有）。当前会话和左列共用一份状态（sessionsState.ts）。样式在 styles/card-sessions.css */
export function SessionsSheet() {
  useBusRev(EVENTS);
  const phase = useLinkPhase();
  useAssistantName(); // 助手的名字变了，气泡上的名字跟着变
  const st = useStore(sessState, (s) => s);
  const info = useDesk((s) => s.info);
  const convs = convsOf(phase);
  const cur = currentOf(convs, st);
  const conv = db.conv(cur);
  /* 「到底部」的钮：离底够不够远（Timeline 报），点了回到最底下；数字是这个会话的未读数 */
  const [far, setFar] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const jump = jumpClickOf(wrap);
  if (!convs.length && !st.isNew)
    return (
      <div className="ch-none">
        {loadViewOf(phase, convsLoaded(phase, db.today !== null)) === 'data' ? (
          <>
            <Moon size={44} />
            未选择会话
          </>
        ) : (
          emptyOf(phase)
        )}
      </div>
    );
  const input = hasInput(conv, st.isNew);
  return (
    <div className="chat" ref={wrap}>
      <Pane
        className="chat-pane"
        top={
          <div className="ch">
            <ConvHeadTitle conv={conv} isNew={st.isNew} />
            {conv && (
              <Count className="ch-n">{`${conv.messages} 条消息 · ${conv.segments} 段`}</Count>
            )}
            <IconButton
              size="lg"
              edge="end"
              className="ch-more"
              aria-label="会话资料"
              title="会话资料"
              aria-expanded={info}
              onClick={() => toggleInfo()}
            >
              <IconMore />
            </IconButton>
          </div>
        }
        bottom={
          <div className="cf" ref={chatFootRef} data-input={input ? '' : undefined}>
            <JumpDown shown={far} count={conv?.unread} onClick={jump} />
            <ConvInput conv={conv} isNew={st.isNew} id="chat-input" />
          </div>
        }
      >
        <Timeline convId={cur} wrap={wrap} onFar={setFar} />
      </Pane>
    </div>
  );
}
