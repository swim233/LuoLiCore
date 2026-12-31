import { useRef, useState } from 'react';
import { IconButton } from '@luoli/ui/controls';
import { IconMore } from '@luoli/ui/icons';
import { Pane } from '@luoli/ui/scroll';
import { useStore } from '@luoli/ui/store';
import { ErrorBoundary, windowText } from '../../components/ErrorBoundary';
import { JumpDown } from '../../components/JumpDown';
import { Moon } from '../../components/Moon';
import type { BusEventName } from '../../model/bus';
import { db } from '../../model/db';
import { loadViewOf, useLinkPhase } from '../../model/link';
import { useBusRev } from '../../model/rev';
import { chatFootRef } from '../../shell/toast-place';
import { toggleInfo } from '../../state/actions';
import { useDesk } from '../../state/desk';
import { convsLoaded, currentOf } from './conv-rules';
import { convsOf, emptyOf } from './ConvList';
import { ConvHeadTitle, ConvInput, jumpClickOf, useConvSlot } from './ConvPane';
import { SESSIONS_DEF } from './Sessions';
import { sessState } from './sessionsState';
import { ConvSwap } from './swap';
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

const sheet = () => document.getElementById('sheet');

/* 中间的对话：时间线铺满整块，上面浮着标题，下面浮着输入区。当前会话和左列共用一份状态（sessionsState.ts）。样式在 styles/card-sessions.css。
   时间线、输入区各包一层出错兜底：坏了只换那一块，标题和「会话资料」留着；标题自己坏了由外壳的兜底接住 */
export function SessionsSheet() {
  useBusRev(EVENTS);
  const phase = useLinkPhase();
  const st = useStore(sessState, (s) => s);
  const info = useDesk((s) => s.info);
  const convs = convsOf(phase);
  const cur = currentOf(convs, st);
  const slot = useConvSlot(cur);
  const conv = db.conv(cur);
  const [far, setFar] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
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
  return (
    <ConvSwap id={slot} box={wrap}>
      <Pane
        className="chat-pane"
        top={
          <div className="ch">
            <ConvHeadTitle conv={conv} info={info} />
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
          <div className="cf" ref={chatFootRef} data-input="">
            <JumpDown shown={far} count={conv?.unread} onClick={jumpClickOf(wrap)} />
            <ErrorBoundary
              at="sessions-input"
              kind="card"
              scope={sheet}
              {...windowText(SESSIONS_DEF)}
            >
              <ConvInput conv={conv} slot={slot} />
            </ErrorBoundary>
          </div>
        }
      >
        <ErrorBoundary at="sessions-log" kind="full" scope={sheet} {...windowText(SESSIONS_DEF)}>
          <Timeline convId={cur} wrap={wrap} onFar={setFar} />
        </ErrorBoundary>
      </Pane>
    </ConvSwap>
  );
}
