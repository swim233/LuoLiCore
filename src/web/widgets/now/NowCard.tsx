import { useLayoutEffect, useState } from 'react';
import { Dot, Empty, Tab, TabList, Tabs } from '@luoli/ui/controls';
import { Pane } from '@luoli/ui/scroll';
import { ReadFailed } from '../../components/ReadFailed';
import { WorkerBlock } from '../../components/worker/WorkerList';
import { useNow } from '../../lib/now';
import { lastReplyText, recentReply, relTime } from '../../lib/util';
import { convNameOf } from '../../model/conv-kind';
import { db } from '../../model/db';
import { loadViewOf, useLinkPhase } from '../../model/link';
import type { LinkPhase } from '../../model/link';
import { nowModel } from '../../model/nowModel';
import { lastOnlineText, STATE_TEXT, STATE_TONE, status, useStatus } from '../../model/status';
import type { Snap } from '../../model/status';
import { useAssistantName } from '../../model/who';
import { convsLoaded } from '../sessions/conv-rules';
import { sessionFor, sessKey, useNowSessions } from './hooks';
import { Terminal } from './Terminal';

/** 取到过数据没有：没取到时卡片里写加载中、读取失败，标题旁边不写状态 */
export const nowLoad = (phase: LinkPhase) =>
  loadViewOf(phase, convsLoaded(phase, db.today !== null));

function NowEmpty() {
  const name = useAssistantName();
  const view = nowLoad(useLinkPhase());
  if (view !== 'data')
    return (
      <div className="now-empty ll-pane-sc">
        {view === 'failed' ? (
          <ReadFailed flat title="此刻读取失败" />
        ) : (
          <Empty flat title="加载中…" />
        )}
      </div>
    );
  return (
    <div className="now-empty ll-pane-sc">
      <Empty flat title={status.online ? '空闲中' : `${name}离线了`}>
        {status.online
          ? `有人触发${name}时，这里会实时显示该会话的对话`
          : '连上 Telegram 后，这里会实时显示进行中的对话'}
      </Empty>
    </div>
  );
}

/** 卡片标题旁的小字：现在是什么状态、在哪个会话 */
export function nowLine(snap: Snap): string {
  if (snap.state === 'offline') return '连不上 Telegram · ' + lastOnlineText();
  if (snap.count >= 2)
    return snap.count + ' 个会话在回复：' + snap.list.map((x) => x.title).join('、');
  if (snap.count === 1) {
    const text = snap.state === 'tool' ? '调用 ' + (snap.tool || '工具') : STATE_TEXT[snap.state];
    return `${text} · ${snap.list[0].title}`;
  }
  if (status.lastReplyAt) {
    // 上次回复由服务告诉面板（启动时从数据库取，之后每次回复结束时更新）
    const last = db.conv(status.lastReplyConv);
    const title = last && convNameOf(last.title, last.kind);
    return !title
      ? lastReplyText(status.lastReplyAt)
      : recentReply(status.lastReplyAt)
        ? `刚刚回复过 · ${title}`
        : `上次回复 · ${title} · ${relTime(status.lastReplyAt)}`;
  }
  return '空闲中';
}

/** 卡片里正看着的会话：展开成整页时带过去（Now.tsx 的 openWith） */
let shown: string | null = null;
export const shownConv = () => shown ?? undefined;

/* 「此刻」的卡片：正在回复的会话的终端（空闲时是最近结束的那个）；两个以上会话在回复时上面多一行会话标签，有 worker 时再多一块。样式在 styles/now-card.css */
export function NowCard() {
  useStatus();
  useNowSessions();
  useNow(30_000);
  const [sel, setSel] = useState<string | null>(null);
  const list = nowModel.list();
  const active = list.filter((x) => x.active);
  const cur = list.length
    ? sel && list.some((x) => x.convId === sel)
      ? sel
      : (active.at(-1) ?? list.at(-1)!).convId
    : (nowModel.last?.convId ?? null);
  useLayoutEffect(() => {
    shown = cur;
  }, [cur]);
  const s = sessionFor(cur);
  return (
    <>
      {list.length >= 2 && (
        <Tabs value={cur} onValueChange={(v) => setSel(String(v))}>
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
      <WorkerBlock where="pop" current={cur} />
      <Pane className="now-pane">
        {s ? <Terminal key={sessKey(s)} session={s} /> : <NowEmpty />}
      </Pane>
    </>
  );
}
