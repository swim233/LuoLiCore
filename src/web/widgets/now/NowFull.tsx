import { useLayoutEffect, useRef } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import {
  Button,
  Code,
  Count,
  Empty,
  RowButton,
  RowList,
  Spinner,
  Tag,
  Time,
  Title,
} from '@luoli/ui/controls';
import { Kv, KvItem } from '@luoli/ui/layout';
import { Col, ColHead, ColScroll, HeadLine } from '@luoli/ui/layout';
import { IconCheck, IconX } from '@luoli/ui/icons';
import { useStore } from '@luoli/ui/store';
import { RetryButton } from '../../components/ReadFailed';
import { useNow } from '../../lib/now';
import { db } from '../../model/db';
import { loadViewOf, useLinkPhase } from '../../model/link';
import { useBusRev } from '../../model/rev';
import { nowModel } from '../../model/nowModel';
import type { Line, Session } from '../../model/nowModel';
import { fmtElapsed } from '../../model/status-bar';
import { status, useStatus } from '../../model/status';
import { useAssistantName } from '../../model/who';
import { ConvIdAvatar } from '../sessions/ConvList';
import { LogNote } from '../sessions/LogParts';
import { convsLoaded } from '../sessions/conv-rules';
import type { ViewProps } from '../types';
import { sessKey, useNowSessions } from './hooks';
import {
  fmtClockSec,
  fmtInput,
  fmtInt,
  lastActivity,
  orderSessions,
  outcomeText,
  pickSelected,
  replyOf,
  rowStatus,
  stateLabel,
  usageLine,
} from './now-list';
import type { ReplyView } from './now-list';
import { nowState, pickNowConv } from './nowState';
import { Terminal } from './Terminal';
import { ConvName } from '../../components/ConvName';
import { spokenName } from '../../model/conv-kind';
import { skippedText, withSkipped } from '../../model/parts';
import { WorkerBlock } from '../../components/worker/WorkerList';

/* 「此刻」全屏：三栏（库的 Col）：左边各会话和它们的状态（进行中的排最前，然后是最近结束的），中间选中那个会话的终端，右边「这次回复」和「在会话中打开」。
   - 选中哪个：从小窗点「全屏」带来的先用它；其余是选过的（nowState，切到别的全屏再回来还在）；没选过、选中的已经不在了才选最前面的，有新的回复开始时不换；
   - 左栏列哪些会话照现有的规矩（nowModel.all：进行中的、最近结束的、页面里留着的、服务说的上次回复所在的会话），顺序见 now-list.ts；
   - 数据都是现有的：状态来自 status，终端的行、步数、用量、用时来自 nowModel 记下的事件和历史消息（没有的项写「—」，不编）；
   - 取到过以后连不上：内容留着；从来没取到过：主栏里写「此刻读取失败」加「重试」（或「加载中…」），三个栏头仍在（版面不变）。 */
const EVENTS = ['conv:update', 'conv:add', 'conv:remove', 'status', 'link', 'assistant'] as const;

/** 进行中的会话的用时，每 0.1 秒走一次（同顶栏的状态钮） */
function Elapsed({ since }: { since: number }) {
  useNow(100);
  return <>{fmtElapsed(Date.now() - since)}</>;
}

const SessAvatar = ({ s }: { s: Session }) => (
  <ConvIdAvatar convId={s.convId} name={s.title} size={34} />
);

function NowLeft({
  list,
  selected,
  onPick,
  show,
}: {
  list: Session[];
  selected: string | null;
  onPick: (id: string) => void;
  show: boolean;
}) {
  const now = Date.now();
  return (
    <Col side="left" aria-label="会话">
      <ColHead>
        <Title level="sec">会话</Title>
      </ColHead>
      <ColScroll style={{ '--ll-scroll-pt': '0px' } as CSSProperties}>
        {show &&
          (list.length ? (
            <RowList role="group" aria-label="有回复记录的会话">
              {list.map((s) => {
                const st = rowStatus(s, status.conv.get(s.convId), now);
                return (
                  <RowButton
                    key={s.convId}
                    className="nf-row"
                    data-conv={s.convId}
                    selected={s.convId === selected}
                    aria-label={`${spokenName(s.title, db.conv(s.convId)?.kind)}，${st.text}`}
                    onClick={() => onPick(s.convId)}
                    lead={<SessAvatar s={s} />}
                    title={<ConvName title={s.title} kind={db.conv(s.convId)?.kind} />}
                    sub={
                      <span className="nf-sub" data-tone={st.tone}>
                        {st.text}
                        {st.since !== undefined && (
                          <>
                            {' · '}
                            <Elapsed since={st.since} />
                          </>
                        )}
                      </span>
                    }
                    side={<Time className="ll-row-meta" value={lastActivity(s)} />}
                  />
                );
              })}
            </RowList>
          ) : (
            <Empty flat title="尚无回复记录" />
          ))}
      </ColScroll>
    </Col>
  );
}

/** 主栏栏头里的状态标签：进行中的靛蓝，出错的红色，别的不上色 */
function stateTag(s: Session): { text: string; tone?: 'accent' | 'danger' } {
  if (s.active) return { text: stateLabel(status.conv.get(s.convId)), tone: 'accent' };
  const text = outcomeText(s.result?.kind);
  return { text, tone: s.result?.kind === 'error' ? 'danger' : undefined };
}

function NowMain({
  s,
  view,
  phase,
}: {
  s: Session | null;
  view: ReturnType<typeof loadViewOf>;
  phase: ReturnType<typeof useLinkPhase>;
}) {
  const name = useAssistantName();
  const tag = s ? stateTag(s) : null;
  const usage = s ? usageLine(replyOf(s, Date.now()), s.active) : '';
  void phase;
  return (
    <Col side="main" aria-label="终端">
      <ColHead>
        <HeadLine>
          <Title level="page" className="lm-title">
            {s ? <ConvName title={s.title} kind={db.conv(s.convId)?.kind} hover /> : '未选择会话'}
          </Title>
          {tag && <Tag tone={tag.tone}>{tag.text}</Tag>}
          {usage && <Count>{usage}</Count>}
        </HeadLine>
      </ColHead>
      {view === 'failed' ? (
        <LogNote label="实时对话" title="此刻读取失败" action={<RetryButton />} />
      ) : view === 'loading' ? (
        <LogNote label="实时对话" title="加载中…" />
      ) : s ? (
        <Terminal key={sessKey(s)} session={s} host="col" />
      ) : status.online ? (
        <LogNote label="实时对话" title="空闲中">
          {`有人触发${name}时，这里会实时显示该会话的对话`}
        </LogNote>
      ) : (
        <LogNote label="实时对话" title={`${name}离线了`}>
          连上 Telegram 后，这里会实时显示进行中的对话
        </LogNote>
      )}
    </Col>
  );
}

const dash = '—';

/** 右栏的一项值：没有的写「—」 */
function val(v: string | number | null | undefined) {
  return v === null || v === undefined || v === '' ? dash : v;
}

/* 没有执行的那一行：右边的字长，摘要和它合占后两列，不把别的行的耗时列撑宽 */
function Tail({ skipped, children }: { skipped: boolean; children: ReactNode }) {
  return skipped ? <span className="nf-tool-rest">{children}</span> : <>{children}</>;
}

function ToolRow({ l }: { l: Line }) {
  const bad = l.ok === false;
  return (
    <div className="nf-tool" role="listitem">
      <Code title={l.toolName}>{l.rawName || l.toolName || '工具'}</Code>
      <Tail skipped={!!l.skipped}>
        <span className="nf-tool-sum" title={withSkipped(l.label ?? '', l.skipped)}>
          {l.label}
        </span>
        <span className="nf-tool-dur">
          {l.skipped ? (
            skippedText(l.skipped)
          ) : l.done ? (
            <>
              {l.ms !== undefined && `${(l.ms / 1000).toFixed(1)}s`}
              {bad ? (
                <IconX className="nf-tool-mark" data-bad="" aria-label="失败" />
              ) : (
                <IconCheck className="nf-tool-mark" aria-label="成功" />
              )}
            </>
          ) : (
            <Spinner className="nf-tool-spin" />
          )}
        </span>
      </Tail>
    </div>
  );
}

function NowRight({
  s,
  reply,
  onOpen,
  show,
}: {
  s: Session | null;
  reply: ReplyView | null;
  onOpen: () => void;
  show: boolean;
}) {
  return (
    <Col side="right" aria-label="对话详情">
      <ColHead>
        <Title level="col">对话详情</Title>
      </ColHead>
      <ColScroll>
        {show && reply && s && (
          <div className="nf-det">
            <Kv>
              <KvItem label="触发">{val(reply.trigger)}</KvItem>
              <KvItem label="开始">
                {val(reply.startAt !== null ? fmtClockSec(reply.startAt) : null)}
              </KvItem>
              <KvItem label="用时">
                {s.active && s.requestAt !== undefined ? (
                  <Elapsed since={s.requestAt} />
                ) : (
                  val(reply.durationMs !== null ? fmtElapsed(reply.durationMs) : null)
                )}
              </KvItem>
              <KvItem label="步数">{val(reply.steps)}</KvItem>
              <KvItem label="输入">{val(fmtInput(reply.usage))}</KvItem>
              <KvItem label="输出">
                {val(reply.usage?.output !== undefined ? fmtInt(reply.usage.output) : null)}
              </KvItem>
            </Kv>
            {reply.tools.length > 0 && (
              <section className="nf-tools-sec">
                <Title level="sec" count={`${reply.tools.length} 次`}>
                  工具调用
                </Title>
                <div className="nf-tools" role="list" aria-label="这次回复里的工具调用">
                  {reply.tools.map((l) => (
                    <ToolRow key={l.id} l={l} />
                  ))}
                </div>
              </section>
            )}
          </div>
        )}
      </ColScroll>
      <WorkerBlock where="side" current={s?.convId ?? null} />
      <div className="nf-foot">
        <Button aria-disabled={!s} onClick={() => s && onOpen()}>
          在会话中打开
        </Button>
      </div>
    </Col>
  );
}

export function NowFull({ params, handle }: ViewProps) {
  useNowSessions();
  useBusRev([...EVENTS]);
  useStatus();
  useNow(30_000);
  const phase = useLinkPhase();
  const view = loadViewOf(phase, convsLoaded(phase, db.today !== null));
  const st = useStore(nowState, (x) => x);
  const list = orderSessions(nowModel.all());
  const ids = list.map((x) => x.convId);
  /* 小窗点「全屏」带来的会话：这一帧先照它显示，layout effect 里再写进共用的状态，之后以共用的状态为准 */
  const asked = params.convId && ids.includes(params.convId) ? params.convId : null;
  const applied = useRef<string | null>(null);
  const fromParams = asked && applied.current !== asked ? asked : null;
  const selected = pickSelected(st.cur, fromParams, ids);
  useLayoutEffect(() => {
    if (fromParams) applied.current = fromParams;
    if (selected !== st.cur && (selected !== null || st.cur !== null)) pickNowConv(selected);
  }, [fromParams, selected, st.cur]);
  const s = list.find((x) => x.convId === selected) ?? null;
  const reply = s ? replyOf(s, Date.now()) : null;
  return (
    <>
      <NowLeft list={list} selected={selected} onPick={pickNowConv} show={view === 'data'} />
      <NowMain s={s} view={view} phase={phase} />
      <NowRight
        s={s}
        reply={reply}
        show={view === 'data'}
        onOpen={() => s && handle.openFull('sessions', { convId: s.convId })}
      />
    </>
  );
}
