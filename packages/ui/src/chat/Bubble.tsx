import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { Chevron, Fold, Spinner, Tag, Time } from '../controls';
import { motionOn } from '../motion';
import { isSliding, maxScrollTop, SLIDE_FOLLOW_TAU, sliderOf } from '../slide';
import { WHEEL_EVENT, wheelDir } from '../wheel';
import { attachBubbleFrame } from './bubble-frame';
import { colorOf } from './colors';
import { FilesBlock } from './Files';
import { Hl } from './Hl';
import { useLabels } from './labels';
import type { ChatLabels } from './labels';
import { Markdown } from './Markdown';
import { openMark, openPlan, slotOf } from './open-groups';
import type { OpenPlan, OpenSpot } from './open-groups';
import { Pic } from './Pic';
import { ChatQuotes } from './Quote';
import { Typed } from './Typed';
import type {
  ChatEnded,
  ChatGlass,
  ChatLive,
  ChatOpenRequest,
  ChatPart,
  ChatQuote,
  ChatRole,
  ChatSide,
} from './types';

/* 聊天气泡：按段的先后画。思考、工具调用、文字各是一块，连着的图片并成一排。
   - 思考：折叠，写「思考了 N 秒」（消息里记了才有，以前的消息写「思考过程」），展开是思考的内容；
   - 工具调用：折叠，一行是工具名加一句话（part.label：给界面看的一句话，没有就是参数的前一截，由用的项目算好），右边是状态（转圈、✓ 0.8s、× 0.8s）；
     展开是参数、结果的开头与总长度、结果里的图片，出错时是错误说明；
   - 文字：助手的回复按 Markdown 画（Markdown.tsx），别人发的消息保留原样的文字和换行、只做高亮（网址是能点的链接）；
     live 时最后一段文字逐字落下（自己这一处正在出的回复），出完以后换成静态的；
   - 她发出的文件（files）：相册、图片、视频、音频、文档卡片、没保存的卡片，说明文字、没发出去的几个，见 Files.tsx；
   角色（role）：other 别人、self 自己、assistant 助手，决定底色和名字的颜色（other、self 的名字颜色取自 colorKey）；
   靠哪边（side）：start 靠左、end 靠右，靠近说话人的那个下角收尖。角色和靠哪边分开，各用的地方自己说（面板里网页会话中助手在左、别的会话里在右）。
   外面的容器须是纵向的 flex（display: flex; flex-direction: column）：外框靠 align-self 靠边（side="end" 时是 align-self: flex-end），别的排法靠不了边；
   quotes：气泡里最上面的引用行（转发自、回复了哪一条，见 Quote.tsx），不给就没有这一行；
   failReason：出错的回复，在「回复出错中断」的标记下面多一行小字「原因：」加这句话（用的项目写好的，库不认识错误是什么、从哪来）；
   放不下截成一行、悬停看全，不撑宽气泡；不给、或者不是出错的回复就没有这一行；
   写死的话（排队中、思考中……）都能经 labels 换，见 labels.ts。 */
const fmtMs = (ms: number) => (ms / 1000).toFixed(1) + 's';

/** 点开看大图：气泡里某个位置（open-groups.ts 的 slotOf）的图怎么开；这个位置不是能点的图、气泡没给 onOpenImage 是 undefined */
type OpenAt = (slot: string) => OpenSpot | undefined;

/** 点开一张图：算出它在哪一组、第几张，把整组、点的是第几张、取某张小图元素的办法交给用的项目。小图按 data-ll-open 找（找不到、已经不在页面上是 null） */
function makeOpenAt(
  plan: OpenPlan,
  root: { current: HTMLElement | null },
  onOpenImage: (req: ChatOpenRequest) => void,
): OpenAt {
  return (slot) => {
    const at = plan.at.get(slot);
    if (!at) return undefined;
    const [group, index] = at;
    return {
      mark: openMark(group, index),
      open: () =>
        onOpenImage({
          images: plan.groups[group]!,
          index,
          thumb: (i) => {
            const el = root.current?.querySelector<HTMLElement>(
              `[data-ll-open="${openMark(group, i)}"]`,
            );
            return el?.isConnected ? el : null;
          },
        }),
    };
  };
}

/** 工具参数的全文（太长截短） */
function prettyInput(input: unknown) {
  const s = typeof input === 'string' ? input : (JSON.stringify(input, null, 2) ?? '');
  return s.length > 1000 ? s.slice(0, 1000) + '…' : s;
}

/* 思考的内容：高度有上限、自己滚动。思考中（follow）展开着时，停在它的底部就跟着滑到最新（不是跳），往上翻了就不拉回来 */
const NEAR_BOTTOM = 24;
function ThinkBody({ text, follow }: { text: string; follow: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);
  /* 用户的滚轮缓动往上滚：马上不再跟着（同步的事件，比第一帧的滚动事件早） */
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
      className="ll-cfold-body ll-inset"
      data-size="sm"
      ref={ref}
      onScroll={(e) => {
        const el = e.currentTarget;
        // 自己在滑的时候离底部还远，不算用户往上翻了
        if (isSliding(el)) return;
        stuck.current =
          wheelDir(el) < 0 ? false : el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM;
      }}
    >
      {text}
    </div>
  );
}

function ThinkFold({
  p,
  ended,
  L,
}: {
  p: Extract<ChatPart, { kind: 'think' }>;
  ended: ChatEnded;
  L: ChatLabels;
}) {
  // 消息已经结束（中止、出错）还停在「思考中」的，写明是怎么断的
  if (p.streaming && ended)
    return (
      <div className="ll-cfold" data-kind="think">
        <Tag tone="accent" className="ll-cfold-tag">
          {ended === 'fail' ? L.thinkBroken : L.thinkAborted}
        </Tag>
      </div>
    );
  if (!p.streaming && !p.text.trim()) return null;
  /* 思考中和思考结束是同一个 <details>：思考中点开了，结束后仍是打开的，里面的内容和滚动位置也接着用，只有标题换成「思考了 N 秒」。
     思考中的内容随流增长；刚展开时（思考中）跳到底部 */
  return (
    <Fold
      className="ll-cfold"
      data-kind="think"
      onToggle={(e) => {
        const body = e.currentTarget.querySelector<HTMLElement>('.ll-cfold-body');
        if (p.streaming && e.currentTarget.open && body) {
          sliderOf(body).cancel();
          body.scrollTop = body.scrollHeight;
        }
      }}
      head={
        <Tag tone="accent">
          {p.streaming ? L.thinking : p.sec ? L.thought(p.sec) : L.thoughtPlain}
          <Chevron edge="end" />
        </Tag>
      }
    >
      {p.text.trim() && <ThinkBody text={p.text} follow={p.streaming} />}
    </Fold>
  );
}

function ToolFold({
  p,
  ended,
  L,
  at,
}: {
  p: Extract<ChatPart, { kind: 'tool' }>;
  ended: boolean;
  L: ChatLabels;
  /** 这一行结果里第几张图怎么点开 */
  at?: (image: number) => OpenSpot | undefined;
}) {
  const running = p.state === 'running';
  const err = p.state === 'error';
  const done = p.state === 'ok';
  return (
    <Fold
      className="ll-cfold"
      data-kind="tool"
      head={
        <>
          <span>{`◇ ${p.name}${p.label ? ' · ' + p.label : ''}`}</span>
          {p.skipped ? null : running ? (
            ended ? (
              <span>…</span>
            ) : (
              <Spinner className="ll-cfold-spin" />
            )
          ) : (
            <span className={err ? 'll-cfold-bad' : 'll-cfold-ok'}>
              {err ? '×' : '✓'}
              {p.ms !== undefined ? (
                <>
                  {' '}
                  <span className="ll-cfold-ms">{fmtMs(p.ms)}</span>
                </>
              ) : err ? (
                ' ' + L.errorShort
              ) : (
                ''
              )}
            </span>
          )}
          <Chevron edge="end" />
        </>
      }
    >
      <div className="ll-cfold-body ll-inset" data-size="sm">
        <div className="ll-cfold-k">{L.params}</div>
        <pre className="ll-cfold-pre">{prettyInput(p.input) || L.noParams}</pre>
        {done && (
          <>
            <div className="ll-cfold-k">{L.result(p.chars ?? 0, !!p.truncated)}</div>
            {p.outText && <pre className="ll-cfold-pre">{p.outText}</pre>}
            {p.images.length > 0 && (
              <div className="ll-msg-imgs" data-out="">
                {p.images.map((info, i) => {
                  const o = at?.(i);
                  return <Pic key={i} info={info} labels={L} onOpen={o?.open} openMark={o?.mark} />;
                })}
              </div>
            )}
          </>
        )}
        {err && (
          <>
            <div className="ll-cfold-k" data-bad="">
              {L.error}
            </div>
            <pre className="ll-cfold-pre">{p.errorText || L.noErrorText}</pre>
          </>
        )}
        {running && <div>{ended ? L.callUnfinished : L.calling}</div>}
      </div>
    </Fold>
  );
}

function Blocks({
  parts,
  hits,
  md,
  live,
  ended,
  L,
  openAt,
}: {
  parts: ChatPart[];
  hits: boolean;
  /** 文字按 Markdown 画（助手的回复）；否则原样显示 */
  md: boolean;
  live?: ChatLive;
  /** 这条消息已经结束的方式：中止、出错；还在进行或正常结束为 null */
  ended: ChatEnded;
  L: ChatLabels;
  openAt?: OpenAt;
}) {
  const blocks: ReactNode[] = [];
  let imgs: { p: Extract<ChatPart, { kind: 'image' }>; at: number }[] = [];
  const flush = () => {
    if (!imgs.length) return;
    const group = imgs;
    imgs = [];
    blocks.push(
      <div className="ll-msg-imgs" key={'i' + blocks.length}>
        {group.map(({ p: f, at }, j) => {
          const o = openAt?.(slotOf(at));
          return (
            <Pic
              key={j}
              info={f.info}
              name={f.name}
              sticker={f.sticker}
              motion={f.info?.motion}
              labels={L}
              onOpen={o?.open}
              openMark={o?.mark}
            />
          );
        })}
      </div>,
    );
  };
  // 逐字出的是最后一段文字
  let liveAt = -1;
  if (live) parts.forEach((p, i) => p.kind === 'text' && p.text && (liveAt = i));
  parts.forEach((p, i) => {
    if (p.kind === 'image') {
      imgs.push({ p, at: i });
      return;
    }
    flush();
    // 她发出的文件：说明文字是纯文字（不按 Markdown），只有网址能点，别的高亮（数字、引号、@提及、提到她）都没有
    if (p.kind === 'files') {
      blocks.push(
        <FilesBlock
          key={i}
          groups={p.groups}
          unsent={p.unsent}
          L={L}
          caption={p.caption ? <Hl text={p.caption} hits={false} plain /> : undefined}
          opener={openAt && ((g, f) => openAt(slotOf(i, g, f)))}
        />,
      );
      return;
    }
    if (p.kind === 'node') {
      blocks.push(<Fragment key={i}>{p.node}</Fragment>);
      return;
    }
    if (p.kind === 'think') blocks.push(<ThinkFold p={p} ended={ended} L={L} key={i} />);
    else if (p.kind === 'tool')
      blocks.push(
        <ToolFold
          p={p}
          ended={!!ended}
          L={L}
          key={i}
          at={openAt && ((k) => openAt(slotOf(i, k)))}
        />,
      );
    else if (p.text) {
      blocks.push(
        i === liveAt && live ? (
          <div className="ll-msg-text" key={i}>
            <Typed
              streamId={live.streamId}
              text={p.text}
              streaming={live.streaming}
              lingerUntil={live.lingerUntil}
              onRevealed={live.onRevealed}
              labels={L}
            />
          </div>
        ) : (
          <div className="ll-msg-text" key={i}>
            {md ? (
              <Markdown text={p.text} hits={hits} labels={L} />
            ) : (
              <Hl text={p.text} hits={hits} />
            )}
          </div>
        ),
      );
    }
  });
  flush();
  return <>{blocks}</>;
}

/* 气泡的外框与里面的内容分两层（外框的补间见 bubble-frame.ts）。平时 .ll-bubble-in 只是个普通的块 */
function useBubbleFrame() {
  const frame = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const f = frame.current,
      c = inner.current;
    if (f && c) return attachBubbleFrame(f, c);
  }, []);
  return { frame, inner };
}

/* 毛玻璃：气泡自己实时模糊（backdrop-filter，.ll-bubble[data-blur]），气泡后面的星空被糊开。
   glass 是个可选的槽：用的项目有别的做法时传进来，blur: false 就不模糊，layer 是垫在气泡里第一个子元素位置的一层（见 types.ts 的 ChatGlass）。
   实时模糊有个限制：气泡的祖先（背景那层以内、气泡以外）带 opacity < 1、filter、mask、clip-path 之类时，气泡拿不到它外面的画面，模糊没有了，
   那层效果去掉的一瞬又突然糊上。所以气泡和它后面那层背景之间的祖先上不能有这些；要淡入淡出的话放在气泡自己身上（气泡自己的 opacity 会连它的模糊一起淡）：
   新消息的出现动画就是这样（chat.css 的 ll-msg-in-*，淡入在气泡自己身上，.ll-msg 只做位移）。 */
function glassOf(glass?: ChatGlass) {
  return { blur: glass?.blur ?? true, layer: glass?.layer };
}

export interface ChatBubbleProps {
  /** 角色：决定底色和名字的颜色 */
  role: ChatRole;
  /** 靠哪边：靠近说话人的那个下角收尖 */
  side: ChatSide;
  name: string;
  /** 名字的颜色取自它（用户 id 或名字）；助手的名字是固定的颜色，不用它 */
  colorKey?: string;
  /** 名字旁边的字：「正在回复」这类；有时间（at）就不用写 */
  label?: string;
  /** 名字旁边的时间（毫秒时间戳或 Date）：用库的 Time（带钟点：昨天写「昨天 21:05」），悬停看完整的年月日时分秒；写了就不用 label */
  at?: number | Date;
  /** 排队中：生成中又发的消息，还没被回复看到 */
  queued?: boolean;
  parts: ChatPart[];
  /** 气泡里最上面的引用行：转发自哪里、回复了哪一条（别人发的消息才有）。不给或给空就没有 */
  quotes?: ChatQuote[];
  live?: ChatLive;
  aborted?: boolean;
  failed?: boolean;
  /** 出错的原因，一句话（failed 时才显示，写在出错标记下面：「原因：」加它）；不给或是空的就没有这一行 */
  failReason?: string;
  /** 中止的标记文字 */
  abortMark: string;
  isNew: boolean;
  /** 气泡下面的东西（出错时的重试钮） */
  below?: ReactNode;
  glass?: ChatGlass;
  labels?: Partial<ChatLabels>;
  /** 点开看大图：给了，气泡里能点开的图（图片块、工具结果里的图、她发出的图片和动图；读不到的「图片已丢失」不算）就是按钮，点了调它，交出整组图、点的是第几张和取各张小图元素的办法（types.ts 的 ChatOpenRequest）；不给就不能点 */
  onOpenImage?: (req: ChatOpenRequest) => void;
}

/** 一条消息：名字与时间一行，气泡，标记，（出错时）下面的东西 */
export const ChatBubble = memo(function ChatBubble({
  role,
  side,
  name,
  colorKey,
  label,
  at,
  queued,
  parts,
  quotes,
  live,
  aborted,
  failed,
  failReason,
  abortMark,
  isNew,
  below,
  glass,
  labels,
  onOpenImage,
}: ChatBubbleProps) {
  const L = useLabels(labels);
  /* 点开看大图：给了 onOpenImage 才算每张图在哪一组；小图按 data-ll-open 在气泡根元素里找 */
  const root = useRef<HTMLDivElement>(null);
  const plan = useMemo(() => (onOpenImage ? openPlan(parts) : null), [onOpenImage, parts]);
  const openAt = plan && onOpenImage ? makeOpenAt(plan, root, onOpenImage) : undefined;
  const { blur, layer } = glassOf(glass);
  const isA = role === 'assistant';
  const ended: ChatEnded = failed ? 'fail' : aborted ? 'abort' : null;
  const { frame, inner } = useBubbleFrame();
  const quoted = !!quotes?.length;
  const why = failed ? failReason?.trim() : undefined;
  return (
    <div
      className="ll-msg"
      ref={root}
      data-role={role}
      data-side={side}
      data-blur={blur ? '' : undefined}
      data-new={isNew && motionOn() ? '' : undefined}
      style={!isA ? ({ '--ll-msg-who': colorOf(colorKey ?? '') } as CSSProperties) : undefined}
    >
      <div className="ll-msg-meta">
        <b>{name}</b>
        {queued ? (
          <Tag title={L.queuedTip}>{L.queued}</Tag>
        ) : at !== undefined ? (
          <Time clock value={at} />
        ) : (
          <time>{label}</time>
        )}
      </div>
      <div
        className="ll-bubble"
        data-blur={blur ? '' : undefined}
        data-quoted={quoted ? '' : undefined}
        data-why={why ? '' : undefined}
        ref={frame}
      >
        {layer}
        <div className="ll-bubble-in" ref={inner}>
          {quoted && <ChatQuotes quotes={quotes} />}
          <Blocks
            parts={parts}
            hits={!isA}
            md={isA}
            live={live}
            ended={ended}
            L={L}
            openAt={openAt}
          />
          {aborted && <span className="ll-mark">{abortMark}</span>}
          {failed && (
            <span className="ll-mark" data-err="">
              {L.failedMark}
            </span>
          )}
          {why && (
            <span className="ll-mark-why" title={L.failedReason + why}>
              {L.failedReason}
              {why}
            </span>
          )}
        </div>
      </div>
      {below}
    </div>
  );
});

/** 「正在回复」：助手的气泡里三个点（和有内容的气泡一样糊）。label 是名字旁边的字（默认「正在回复」） */
export function ChatTyping({
  role = 'assistant',
  side,
  name,
  label,
  glass,
  labels,
}: {
  role?: ChatRole;
  side: ChatSide;
  name: string;
  label?: string;
  glass?: ChatGlass;
  labels?: Partial<ChatLabels>;
}) {
  const L = useLabels(labels);
  const { blur, layer } = glassOf(glass);
  return (
    <div
      className="ll-msg"
      data-role={role}
      data-side={side}
      data-blur={blur ? '' : undefined}
      data-typing=""
    >
      <div className="ll-msg-meta">
        <b>{name}</b>
        <time>{label ?? L.typing}</time>
      </div>
      <div className="ll-bubble" data-blur={blur ? '' : undefined}>
        {layer}
        <span className="ll-typing" aria-label={L.typing}>
          <i />
          <i />
          <i />
        </span>
      </div>
    </div>
  );
}
