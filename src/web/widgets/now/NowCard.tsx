import { useLayoutEffect } from 'react';
import { Dot, Tab, TabList, Tabs, Time } from '@luoli/ui/controls';
import { useStore } from '@luoli/ui/store';
import { WorkerBlock } from '../../components/worker/WorkerList';
import { useNow } from '../../lib/now';
import { lastReplyText, recentReply, relTime } from '../../lib/util';
import { convNameOf } from '../../model/conv-kind';
import { db } from '../../model/db';
import { useLinkPhase } from '../../model/link';
import { lastActivity, nowModel } from '../../model/nowModel';
import { lastOnlineText, STATE_TEXT, STATE_TONE, status, useStatus } from '../../model/status';
import type { Snap } from '../../model/status';
import type { FullParams } from '../types';
import { sessKey, useHeld, useNowSessions } from './hooks';
import { pickCard } from './now-list';
import { nowState, pickCardConv } from './nowState';
import { ConvHead, Elapsed, NowEmpty, nowLoad } from './NowParts';
import { Terminal } from './Terminal';

/** 卡片标题旁的小字：现在是什么状态。在哪个会话下面一行写着，下面没有那一行时（named 为真）才写在这里 */
export function nowLine(snap: Snap, named: boolean): string {
  if (snap.state === 'offline') return '无法连接 Telegram · ' + lastOnlineText();
  if (snap.count >= 2)
    return (
      snap.count + ' 个会话在回复' + (named ? '：' + snap.list.map((x) => x.title).join('、') : '')
    );
  if (snap.count === 1) {
    const text = snap.state === 'tool' ? '调用 ' + (snap.tool || '工具') : STATE_TEXT[snap.state];
    return named ? `${text} · ${snap.list[0].title}` : text;
  }
  if (status.lastReplyAt) {
    // 上次回复由服务告诉面板（启动时从数据库取，之后每次回复结束时更新）
    const last = db.conv(status.lastReplyConv);
    const title = named && last && convNameOf(last.title, last.kind);
    return !title
      ? lastReplyText(status.lastReplyAt)
      : recentReply(status.lastReplyAt)
        ? `刚刚回复过 · ${title}`
        : `上次回复 · ${title} · ${relTime(status.lastReplyAt)}`;
  }
  return '空闲中';
}

/** 卡片里看哪个会话 */
export const cardConv = () =>
  pickCard(nowState.get().card, nowModel.list(), nowModel.all(), nowModel.last?.convId ?? null);
/* 卡片里正看着的会话：画出来的那个 */
let shown: string | null = null;
/** 展开成整页时带过去 */
export const openWith = (): FullParams => (shown ? { convId: shown } : {});

/* 「此刻」的卡片：正在回复的会话的终端（空闲时是最近结束的那个，或者整页里刚看过的那个）；两个以上会话时上面多一行会话标签，
   有 worker 时下面多一块。样式在 styles/now-card.css */
export function NowCard() {
  useStatus();
  useNowSessions();
  useNow(30_000);
  const phase = useLinkPhase();
  useStore(nowState, (x) => x.card);
  /* 途中多出、少掉上面那排标签的话，下面整块都挪，飞着的字就落错地方 */
  const list = useHeld(nowModel.list());
  const cur = useHeld(cardConv());
  useLayoutEffect(() => {
    shown = cur;
  }, [cur]);
  const s = nowLoad(phase) === 'data' ? nowModel.all().find((x) => x.convId === cur) : undefined;
  return (
    <>
      {list.length >= 2 && (
        <Tabs value={cur} onValueChange={(v) => pickCardConv(String(v))}>
          <TabList className="now-tabs" aria-label="进行中的对话" activateOnFocus>
            {list.map((ss) => (
              <Tab key={ss.convId} value={ss.convId} size="sm">
                <Dot tone={STATE_TONE[status.conv.get(ss.convId)?.state ?? 'idle']} />
                {convNameOf(ss.title, db.conv(ss.convId)?.kind)}
              </Tab>
            ))}
          </TabList>
        </Tabs>
      )}
      {s ? (
        <>
          <ConvHead s={s} size={26}>
            {!s.active ? (
              <Time className="now-head-t" value={lastActivity(s)} />
            ) : (
              s.requestAt !== undefined && (
                <span className="now-head-t" data-run="">
                  <Elapsed since={s.requestAt} />
                </span>
              )
            )}
          </ConvHead>
          <Terminal key={sessKey(s)} session={s} host="card" />
        </>
      ) : (
        <div className="now-none">
          <NowEmpty phase={phase} />
        </div>
      )}
      <WorkerBlock where="card" />
    </>
  );
}
