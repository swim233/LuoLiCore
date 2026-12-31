import { useLayoutEffect, useRef } from 'react';
import { IconButton } from '@luoli/ui/controls';
import { IconX } from '@luoli/ui/icons';
import { motionOn } from '@luoli/ui/motion';
import { useStore } from '@luoli/ui/store';
import { ErrorBoundary, windowText } from '../../components/ErrorBoundary';
import { ConvProfileAvatar } from '../../components/Profile';
import { db } from '../../model/db';
import { useLinkPhase } from '../../model/link';
import { useBusRev } from '../../model/rev';
import { toggleInfo } from '../../state/actions';
import { RelatedCol } from '../related/RelatedCol';
import { currentOf } from './conv-rules';
import { convsOf } from './ConvList';
import { ConvFace, ConvNames } from './ConvPane';
import { SESSIONS_DEF } from './Sessions';
import { sessState } from './sessionsState';

/* 右列换成的「会话资料」：上面是当前会话的头像（点了弹出资料卡）、名字和「收起」，下面是记忆、任务、信息，坏了只换下面这一块 */
export function SessionsInfo() {
  useBusRev(['conv:add', 'conv:remove', 'conv:update', 'status', 'data:reset', 'link']);
  const st = useStore(sessState, (s) => s);
  const cur = currentOf(convsOf(useLinkPhase()), st);
  const conv = db.conv(cur);
  const col = useRef<HTMLElement>(null);
  const was = useRef(cur);
  /* 换了会话：整列从很淡到清楚 */
  useLayoutEffect(() => {
    if (was.current === cur) return;
    was.current = cur;
    if (motionOn()) col.current?.animate([{ opacity: 0.3 }, { opacity: 1 }], 200);
  }, [cur]);
  return (
    <section className="info ll-face" aria-label="会话资料" tabIndex={-1} ref={col}>
      <header className="info-hd">
        {conv ? <ConvProfileAvatar conv={conv} size={38} /> : <ConvFace />}
        <ConvNames conv={conv} />
        <IconButton
          size="lg"
          edge="end"
          className="info-x"
          aria-label="收起"
          title="收起"
          onClick={() => toggleInfo(false)}
        >
          <IconX />
        </IconButton>
      </header>
      <ErrorBoundary
        at="sessions-related"
        kind="card"
        scope={() => document.querySelector('.info')}
        {...windowText(SESSIONS_DEF)}
      >
        <RelatedCol convId={st.isNew ? null : cur} label="这个会话相关" />
      </ErrorBoundary>
    </section>
  );
}
