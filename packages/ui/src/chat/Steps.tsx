import { useEffect, useLayoutEffect, useRef } from 'react';
import type { SVGProps } from 'react';
import { Chevron, Fold, Spinner } from '../controls';
import { IconX } from '../icons';
import { motionOn } from '../motion';
import { isSliding, maxScrollTop, SLIDE_FOLLOW_TAU, sliderOf } from '../slide';
import { WHEEL_EVENT, wheelDir } from '../wheel';
import type { ChatLabels } from './labels';
import { slotOf } from './open-groups';
import type { OpenSpot } from './open-groups';
import { Pic } from './Pic';
import { stepsFailed, stepsLine, stepsLive } from './segments';
import type { At, StepPart } from './segments';
import type { ChatEnded, ChatPart } from './types';

/* 过程：连着的思考和工具调用收成一行（写什么见 segments.ts），点开是左边一条竖线，思考的字、每次调用各一行，调用的那一行再点开看参数和结果。
   从头到尾是同一个 <details>：进行中点开的，做完以后还开着，里面的滚动位置也留着 */

type Think = Extract<ChatPart, { kind: 'think' }>;
type Tool = Extract<ChatPart, { kind: 'tool' }>;
export type OpenAt = (slot: string) => OpenSpot | undefined;

const secs = (ms: number) => (ms / 1000).toFixed(1) + 's';
const MAX_INPUT = 1000;
function prettyInput(input: unknown) {
  const s = typeof input === 'string' ? input : (JSON.stringify(input, null, 2) ?? '');
  return s.length > MAX_INPUT ? s.slice(0, MAX_INPUT) + '…' : s;
}

const IconThink = (props: SVGProps<SVGSVGElement>) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true" {...props}>
    <path
      strokeWidth={1.75}
      strokeLinejoin="round"
      d="M12 4c.6 4.7 3.3 7.4 8 8-4.7.6-7.4 3.3-8 8-.6-4.7-3.3-7.4-8-8 4.7-.6 7.4-3.3 8-8z"
    />
  </svg>
);

/* 思考的字：高度有上限、自己滚。还在想时停在底部就跟着滑到最新，往上翻了就不拉回来 */
const NEAR_BOTTOM = 24;
function ThinkText({ text, follow }: { text: string; follow: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);
  /* 滚轮往上：马上不再跟（比第一帧的滚动事件早） */
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const on = (e: Event) => {
      if ((e as CustomEvent<{ dy: number }>).detail.dy < 0) stuck.current = false;
    };
    el.addEventListener(WHEEL_EVENT, on);
    return () => el.removeEventListener(WHEEL_EVENT, on);
  }, []);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!follow || !el || !stuck.current) return;
    if (motionOn()) sliderOf(el).to(() => maxScrollTop(el), { kind: 'exp', tau: SLIDE_FOLLOW_TAU });
    else el.scrollTop = el.scrollHeight;
  }, [text, follow]);
  return (
    <div
      className="ll-think ll-scrollbar"
      ref={ref}
      onScroll={(e) => {
        const el = e.currentTarget;
        if (isSliding(el)) return;
        stuck.current =
          wheelDir(el) < 0 ? false : el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM;
      }}
    >
      {text}
    </div>
  );
}

function ToolState({ p, ended, L }: { p: Tool; ended: boolean; L: ChatLabels }) {
  if (p.skipped) return null;
  if (p.state === 'running') return ended ? <span>…</span> : <Spinner />;
  const time = p.ms === undefined ? '' : secs(p.ms);
  if (p.state === 'ok') return <span>{time}</span>;
  return (
    <span className="ll-step-bad">
      <IconX />
      {time || L.errorShort}
    </span>
  );
}

function ToolStep({
  p,
  at,
  ended,
  L,
  openAt,
}: {
  p: Tool;
  at: number;
  ended: boolean;
  L: ChatLabels;
  openAt?: OpenAt;
}) {
  const running = p.state === 'running';
  return (
    <Fold
      className="ll-step"
      headClassName="ll-step-head"
      head={
        <>
          <span className="ll-step-name">{p.name}</span>
          <span className="ll-step-sum">{p.label}</span>
          <span className="ll-step-end">
            <ToolState p={p} ended={ended} L={L} />
            <Chevron edge="end" />
          </span>
        </>
      }
    >
      <div className="ll-step-body">
        <small>{L.params}</small>
        <pre className="ll-io ll-scrollbar">{prettyInput(p.input) || L.noParams}</pre>
        {p.state === 'ok' && (
          <>
            <small>{L.result(p.chars ?? 0, !!p.truncated)}</small>
            {p.outText && <pre className="ll-io ll-scrollbar">{p.outText}</pre>}
            {p.images.length > 0 && (
              <div className="ll-step-pics">
                {p.images.map((info, i) => {
                  const o = openAt?.(slotOf(at, i));
                  return (
                    <Pic
                      key={i}
                      info={info}
                      box={200}
                      labels={L}
                      onOpen={o?.open}
                      openMark={o?.mark}
                    />
                  );
                })}
              </div>
            )}
          </>
        )}
        {p.state === 'error' && (
          <>
            <small data-bad="">{L.error}</small>
            <pre className="ll-io ll-scrollbar" data-bad="">
              {p.errorText || L.noErrorText}
            </pre>
          </>
        )}
        {running && <small>{ended ? L.callUnfinished : L.calling}</small>}
      </div>
    </Fold>
  );
}

export function Steps({
  items,
  streaming,
  ended,
  L,
  openAt,
}: {
  items: At<StepPart>[];
  /** 消息还在往下出，而且这是最后一段 */
  streaming: boolean;
  ended: ChatEnded;
  L: ChatLabels;
  openAt?: OpenAt;
}) {
  const steps = items.map((s) => s.p);
  const live = stepsLive(steps, streaming, ended);
  const line = stepsLine(steps, { live, ended, L });
  const failed = stepsFailed(steps);
  return (
    <Fold
      className="ll-steps"
      headClassName="ll-steps-head"
      data-run={line.running ? '' : undefined}
      onToggle={(e) => {
        /* 正在想的时候点开，直接看最新的 */
        const el = e.currentTarget;
        if (!live || !el.open || e.target !== el) return;
        const think = [...el.querySelectorAll<HTMLElement>('.ll-think')].at(-1);
        if (!think) return;
        sliderOf(think).cancel();
        think.scrollTop = think.scrollHeight;
      }}
      head={
        <>
          <IconThink />
          <span className="ll-steps-text">{line.text}</span>
          {failed > 0 && <span className="ll-steps-bad">{L.failedSteps(failed)}</span>}
          <Chevron edge="end" />
        </>
      }
    >
      <div className="ll-steps-in">
        {items.map(({ p, at }) =>
          p.kind === 'tool' ? (
            <ToolStep key={at} p={p} at={at} ended={!!ended} L={L} openAt={openAt} />
          ) : (
            p.text.trim() && <ThinkText key={at} text={p.text} follow={(p as Think).streaming} />
          ),
        )}
      </div>
    </Fold>
  );
}
