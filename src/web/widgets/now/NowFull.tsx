import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { formatTimeAt, RowButton, RowList, Title } from '@luoli/ui/controls';
import { useStore } from '@luoli/ui/store';
import { ConvName } from '../../components/ConvName';
import { WorkerBlock } from '../../components/worker/WorkerList';
import { useNow } from '../../lib/now';
import { spokenName } from '../../model/conv-kind';
import { db } from '../../model/db';
import { useLinkPhase } from '../../model/link';
import { lastActivity, nowModel } from '../../model/nowModel';
import type { Session } from '../../model/nowModel';
import { useBusRev } from '../../model/rev';
import { status, useStatus } from '../../model/status';
import { useDesk } from '../../state/desk';
import type { ViewProps } from '../types';
import { sessKey, useNowSessions } from './hooks';
import { orderSessions, pickSelected, rowStatus } from './now-list';
import { nowState, pickNowConv, setNowConv } from './nowState';
import { ConvHead, Elapsed, Face, NowEmpty, nowLoad } from './NowParts';
import { NowSide } from './NowSide';
import { foldSteps, FreshReplies, noteReplies } from './step-view';
import { Terminal } from './Terminal';

/* 「此刻」的整页：左边是各会话和它们的状态（进行中的排最前，然后是最近结束的），中间是选中那个会话的终端，右边是这次回复的详情和 worker。
   - 选中哪个：从卡片展开时带来的先用它；其余是选过的（nowState）；没选过、选中的已经不在了才选最前面的，有新的回复开始时不换；
   - 左边列哪些会话照 nowModel.all：进行中的、最近结束的、页面里留着的、服务说的上次回复所在的；
   - 没有的数写「—」；取到过以后连不上时内容留着。一个会话都没有时三栏不画，整页居中一句话 */
const EVENTS = ['conv:update', 'conv:add', 'conv:remove', 'status', 'link', 'assistant'] as const;

function SessionRow({ s, selected }: { s: Session; selected: boolean }) {
  const st = rowStatus(s, status.conv.get(s.convId), Date.now());
  const kind = db.conv(s.convId)?.kind;
  return (
    <RowButton
      data-conv={s.convId}
      selected={selected}
      aria-label={`${spokenName(s.title, kind)}，${st.text}`}
      title={<ConvName title={s.title} kind={kind} hover />}
      lead={<Face s={s} size={36} />}
      sub={
        <span className="now-sub" data-tone={st.tone} title={formatTimeAt(lastActivity(s))}>
          {st.text}
          {st.since !== undefined && (
            <>
              {' · '}
              <Elapsed since={st.since} />
            </>
          )}
        </span>
      }
      onClick={() => pickNowConv(s.convId)}
    />
  );
}

/** 真的打开了没有。外壳可能提前把整页挂好藏着，那时是假，不能改共用的状态；打开以后一直是真（收的时候不用为它重画） */
function useOpened() {
  const seen = useRef(false);
  return useDesk((d) => (seen.current ||= d.full?.id === 'now'));
}

export function NowFull({ params, handle }: ViewProps) {
  useNowSessions();
  useBusRev([...EVENTS]);
  useStatus();
  useNow(30_000);
  const phase = useLinkPhase();
  const [fresh] = useState(() => noteReplies(new Set<string>(), nowModel.list()));
  useEffect(() => nowModel.sub(() => void noteReplies(fresh, nowModel.list())), [fresh]);
  useEffect(() => () => foldSteps(nowModel.all()), []);
  const opened = useOpened();
  const cur = useStore(nowState, (x) => x.cur);
  const next = useStore(nowState, (x) => x.next);
  const list = orderSessions(nowModel.all());
  const ids = list.map((x) => x.convId);
  /* 卡片带来的会话：这一帧先照它显示，layout effect 里再写进共用的状态，之后以共用的状态为准 */
  const asked = params.convId && ids.includes(params.convId) ? params.convId : null;
  const applied = useRef<string | null>(null);
  const fromParams = asked && applied.current !== asked ? asked : null;
  const selected = pickSelected(cur, fromParams, ids);
  useLayoutEffect(() => {
    if (!opened) return;
    if (fromParams) applied.current = fromParams;
    if (selected !== cur) setNowConv(selected);
  }, [opened, fromParams, selected, cur]);
  const s = list.find((x) => x.convId === selected);
  if (nowLoad(phase) !== 'data' || !s)
    return (
      <div className="now-blank">
        <NowEmpty phase={phase} />
        <div className="now-side ll-col-scroll">
          <WorkerBlock where="side" />
        </div>
      </div>
    );
  return (
    <div className="now-cols">
      <section className="now-side ll-col-scroll" aria-label="会话">
        <Title level="sec">会话</Title>
        <RowList role="group" aria-label="有回复记录的会话">
          {list.map((x) => (
            <SessionRow key={x.convId} s={x} selected={x.convId === (next ?? s.convId)} />
          ))}
        </RowList>
      </section>
      <section className="now-mid" aria-label="终端">
        <ConvHead s={s} size={30} />
        <FreshReplies value={fresh}>
          <Terminal key={sessKey(s)} session={s} host="full" from={fromParams ? 'card' : 'full'} />
        </FreshReplies>
      </section>
      <NowSide s={s} onOpen={() => handle.openFull('sessions', { convId: s.convId })} />
    </div>
  );
}
