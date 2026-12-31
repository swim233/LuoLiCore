import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import type { ScrollState } from '@luoli/ui/scroll';
import { isSliding, maxScrollTop } from '@luoli/ui/slide';
import { wheelDir } from '@luoli/ui/wheel';
import { motionBusy, morphStore } from '../../shell/morph';
import { bus } from '../../model/bus';
import { db } from '../../model/db';
import { link } from '../../model/link';
import { getSource } from '../../model/source';
import { watchRead } from '../../model/sync';
import type { ConversationRow } from '../../../server/types';
import { desk } from '../../state/desk';
import { startedFrom } from '../chat/chatCore';
import { logOf } from './ConvPane';
import { followsNew, readTarget, settledOf } from './read-rules';
import { getOpen } from './timeline-state';

const NOWHERE: ScrollState = { atBottom: false, nearTop: false, fromBottom: 0, viewH: 0 };

/** 看到哪了：在最底下、有人在看，就把会话标成已读（read-rules.ts）；快翻到顶就取更早的。
    滚动、内容变了时由时间线报位置（返回的函数）；停稳了、窗口重新得到焦点时没有滚动，这里自己再查一次。
    resetKey：会话和取回的批次，换了以后位置要重新报 */
export function useRead(
  convId: string,
  wrap: RefObject<HTMLElement | null>,
  resetKey: string | null,
): (s: ScrollState) => void {
  const scroll = useRef(NOWHERE);
  const lastReset = useRef(resetKey);
  if (lastReset.current !== resetKey) {
    lastReset.current = resetKey;
    scroll.current = NOWHERE;
  }
  /* 消息取到了、连着核心服务，才谈得上读过、取更早的 */
  const usable = () => {
    const i = db.msgInfo.get(convId);
    return i?.state === 'ready' && link.get().phase === 'ready' ? i : undefined;
  };
  const targetOf = (
    c: ConversationRow,
    atBottom: boolean,
    loadedSeq = db.msgs(convId).at(-1)?.seq ?? 0,
  ) =>
    readTarget({
      atBottom,
      lastSeq: c.last?.seq ?? null,
      readSeq: c.readSeq,
      loadedSeq,
      active: document.visibilityState === 'visible' && document.hasFocus(),
      settled: settledOf(desk.get().full !== null, motionBusy()),
    });
  const check = () => {
    const c = db.conv(convId);
    const i = usable();
    if (!c || !i) return;
    const { atBottom, nearTop } = scroll.current;
    if (nearTop && i.hasMore && i.older === 'idle') getSource().loadOlder(convId);
    const seq = targetOf(c, atBottom);
    if (seq !== null) getSource().markRead(convId, seq);
  };
  /* 正看着时来的新消息，一来就算读过，未读数不闪一下：消息先到、会话那一行紧跟着到，
     消息到的那一刻（还没画出来）记下时间线会不会跟着它到底，那一行到时据此算 */
  const followed = useRef(0);
  const isRead = (row: ConversationRow) => {
    if (row.id !== convId) return false;
    const last = row.last?.seq ?? 0;
    // 新对话的第一句，消息还没取到：发出的那句和她的回复已经照请求画着，贴着底
    if (startedFrom(convId) && getOpen()?.token !== db.msgInfo.get(convId)?.token)
      return targetOf(row, true, last) !== null;
    return !!usable() && targetOf(row, last <= followed.current) !== null;
  };
  const latest = useRef({ check, isRead });
  latest.current = { check, isRead };

  useEffect(() => {
    const recheck = () => latest.current.check();
    let raf = 0;
    const offs = [
      bus.on('message', (e) => {
        const el = e.convId === convId ? logOf(wrap) : null;
        if (!el || !e.row) return;
        const follows = followsNew({
          sliding: isSliding(el),
          fromBottom: maxScrollTop(el) - el.scrollTop,
          wheelDir: wheelDir(el),
          parked: scroll.current.parked,
        });
        if (follows) followed.current = e.row.seq;
      }),
      watchRead((row) => latest.current.isRead(row)),
      // 形变走完晚一帧：交接那一帧不挤别的活
      morphStore.subscribe(() => {
        if (motionBusy() || raf) return;
        raf = requestAnimationFrame(() => {
          raf = 0;
          recheck();
        });
      }),
    ];
    document.addEventListener('visibilitychange', recheck);
    window.addEventListener('focus', recheck);
    return () => {
      offs.forEach((off) => off());
      cancelAnimationFrame(raf);
      document.removeEventListener('visibilitychange', recheck);
      window.removeEventListener('focus', recheck);
    };
  }, [convId, wrap]);

  return (s) => {
    scroll.current = s;
    check();
  };
}
