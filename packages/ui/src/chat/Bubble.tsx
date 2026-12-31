import { memo, useLayoutEffect, useMemo, useRef } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { softSteps } from '../easing';
import { IconAlert } from '../icons';
import { motionOn } from '../motion';
import { Album } from './Album';
import { attachBubbleFrame } from './bubble-frame';
import { ChatTime } from './ChatTime';
import { FilesBlock } from './Files';
import { Hl } from './Hl';
import { useLabels } from './labels';
import type { ChatLabels } from './labels';
import { Markdown } from './Markdown';
import { openMark, openPlan, slotOf } from './open-groups';
import type { OpenPlan } from './open-groups';
import { Pic } from './Pic';
import { ChatQuotes } from './Quote';
import { segmentsOf } from './segments';
import type { Segment } from './segments';
import { Steps } from './Steps';
import type { OpenAt } from './Steps';
import { Typed } from './Typed';
import type {
  ChatEnded,
  ChatLive,
  ChatOpenRequest,
  ChatPart,
  ChatQuote,
  ChatRole,
  ChatSide,
} from './types';

/* 一条消息：名字和时间一行，下面照先后一段一段排（segments.ts）。只有字有气泡，图片、文件、过程都直接落在页面上。
   - 角色（role）定气泡的底：别人、自己、助手；助手靠左（side="start"）时没有气泡，字落在左线上；
   - 助手的字按 Markdown 画，live 时最后一段逐字出；别人的保留原样的换行，只做高亮；
   - 外面的容器须是纵向的 flex：靠哪边用的是 align-self；一条占多宽由 --ll-msg-max 定 */

/** 点开一张图：算出它在哪一组、第几张，把整组交给用的项目。小图按 data-ll-open 找，不在页面上了是 null */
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

function Images({
  items,
  L,
  openAt,
}: {
  items: Extract<Segment, { kind: 'images' }>['items'];
  L: ChatLabels;
  openAt?: OpenAt;
}) {
  const photos = items.filter(({ p }) => !p.sticker);
  if (photos.length > 1)
    return (
      <>
        <Album
          files={photos.map(({ p }) => ({
            kind: 'image',
            name: p.name ?? '',
            meta: '',
            src: p.info?.src,
          }))}
          L={L}
          openAt={openAt && ((i) => openAt(slotOf(photos[i]!.at)))}
        />
        {items.length > photos.length && (
          <Images items={items.filter(({ p }) => p.sticker)} L={L} openAt={openAt} />
        )}
      </>
    );
  return items.map(({ p, at }) => {
    const o = openAt?.(slotOf(at));
    return (
      <Pic
        key={at}
        info={p.info}
        name={p.name}
        sticker={p.sticker}
        motion={p.info?.motion}
        labels={L}
        onOpen={o?.open}
        openMark={o?.mark}
      />
    );
  });
}

function Words({
  items,
  md,
  live,
  liveAt,
  quotes,
  L,
}: {
  items: Extract<Segment, { kind: 'text' }>['items'];
  /** 按 Markdown 画（助手的）；否则原样显示 */
  md: boolean;
  live?: ChatLive;
  /** 逐字出的是第几块 */
  liveAt: number;
  quotes?: ReactNode;
  L: ChatLabels;
}) {
  /* 出完以后也留着：折行的办法一换，前面的行会跳 */
  const flowed = useRef(false);
  if (live) flowed.current = true;
  return (
    <div className="ll-bubble" data-live={flowed.current ? '' : undefined}>
      {quotes}
      {items.map(({ p, at }) => (
        <div className="ll-msg-text" key={at}>
          {live && at === liveAt ? (
            <Typed
              streamId={live.streamId}
              text={p.text}
              streaming={live.streaming}
              lingerUntil={live.lingerUntil}
              onRevealed={live.onRevealed}
              labels={L}
            />
          ) : md ? (
            <Markdown text={p.text} labels={L} />
          ) : (
            <Hl text={p.text} hits />
          )}
        </div>
      ))}
    </div>
  );
}

function useBubbleFrame() {
  const frame = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (frame.current && inner.current) return attachBubbleFrame(frame.current, inner.current);
  }, []);
  return { frame, inner };
}

function Meta({ name, at }: { name?: string; at?: number | Date }) {
  if (!name && at === undefined) return null;
  return (
    <div className="ll-msg-meta">
      {name && <b>{name}</b>}
      {at !== undefined && <ChatTime at={at} />}
    </div>
  );
}

/* 自己发的从输入框那里上来，路上每一刻都落在整数个设备像素上 */
const SELF_RISE = 46;
const selfRise = () =>
  ({ '--ll-msg-rise': `${SELF_RISE}px`, '--ll-msg-ease': softSteps(SELF_RISE) }) as CSSProperties;

export interface ChatBubbleProps {
  /** 角色：定气泡的底 */
  role: ChatRole;
  /** 靠哪边 */
  side: ChatSide;
  /** 说话的人；不写就没有名字（只有两个人的对话） */
  name?: string;
  /** 时间：只写几点，停上去看完整的年月日时分秒 */
  at?: number | Date;
  /** 排队中：生成中又发的，还没被回复看到，气泡下面多一行小字 */
  queued?: boolean;
  parts: ChatPart[];
  /** 气泡里最上面的引用行：转发自哪里、回复了哪一条 */
  quotes?: ChatQuote[];
  live?: ChatLive;
  aborted?: boolean;
  failed?: boolean;
  /** 出错的原因，一句话；放不下截断，停上去看全 */
  failReason?: string;
  /** 中止的标记文字 */
  abortMark: string;
  /** 刚出现：放出现动画 */
  isNew: boolean;
  /** 最下面的一行（出错时的钮） */
  below?: ReactNode;
  labels?: Partial<ChatLabels>;
  /** 点开看大图：给了，能看的图就是按钮，点了交出整组图、点的是第几张和取各张小图元素的办法 */
  onOpenImage?: (req: ChatOpenRequest) => void;
}

export const ChatBubble = memo(function ChatBubble({
  role,
  side,
  name,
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
  labels,
  onOpenImage,
}: ChatBubbleProps) {
  const L = useLabels(labels);
  const root = useRef<HTMLDivElement>(null);
  const plan = useMemo(() => (onOpenImage ? openPlan(parts) : null), [onOpenImage, parts]);
  const openAt = plan && onOpenImage ? makeOpenAt(plan, root, onOpenImage) : undefined;
  const { frame, inner } = useBubbleFrame();
  const md = role === 'assistant';
  const ended: ChatEnded = failed ? 'fail' : aborted ? 'abort' : null;
  const segs = segmentsOf(parts);
  const liveAt = live ? parts.findLastIndex((p) => p.kind === 'text' && !!p.text) : -1;
  const quote = quotes?.length ? <ChatQuotes quotes={quotes} /> : null;
  const quoted = segs.find((s) => s.kind === 'text');
  const why = failed ? failReason?.trim() : undefined;
  return (
    <div
      className="ll-msg"
      ref={root}
      data-role={role}
      data-side={side}
      data-new={isNew && motionOn() ? '' : undefined}
      data-live={live?.streaming ? '' : undefined}
      style={role === 'self' && isNew ? selfRise() : undefined}
    >
      <Meta name={name} at={at} />
      <div className="ll-msg-body" ref={frame}>
        <div className="ll-msg-in" ref={inner}>
          {quote && !quoted && <div className="ll-bubble">{quote}</div>}
          {segs.map((s, i) => {
            const key = s.kind + s.at;
            switch (s.kind) {
              case 'steps':
                return (
                  <Steps
                    key={key}
                    items={s.items}
                    streaming={!!live?.streaming && i === segs.length - 1}
                    ended={ended}
                    L={L}
                    openAt={openAt}
                  />
                );
              case 'text':
                return (
                  <Words
                    key={key}
                    items={s.items}
                    md={md}
                    live={s.items.some((t) => t.at === liveAt) ? live : undefined}
                    liveAt={liveAt}
                    quotes={s === quoted ? quote : null}
                    L={L}
                  />
                );
              case 'images':
                return <Images key={key} items={s.items} L={L} openAt={openAt} />;
              case 'files':
                return (
                  <FilesBlock
                    key={key}
                    groups={s.p.groups}
                    unsent={s.p.unsent}
                    L={L}
                    caption={s.p.caption && <Hl text={s.p.caption} hits={false} plain />}
                    opener={openAt && ((g, f) => openAt(slotOf(s.at, g, f)))}
                  />
                );
              case 'node':
                return (
                  <div className="ll-msg-node" key={key}>
                    {s.p.node}
                  </div>
                );
            }
          })}
          {queued && (
            <span className="ll-msg-queued" title={L.queuedTip}>
              {L.queued}
            </span>
          )}
          {(aborted || failed) && (
            <span className="ll-mark">{failed ? L.failedMark : abortMark}</span>
          )}
          {why && (
            <span className="ll-mark-why" title={L.failedReason + why}>
              <IconAlert />
              <span>
                {L.failedReason}
                {why}
              </span>
            </span>
          )}
          {below && <div className="ll-msg-below">{below}</div>}
        </div>
      </div>
    </div>
  );
});

/** 「正在回复」：还没有内容时的三个点 */
export function ChatTyping({
  role = 'assistant',
  side,
  name,
  at,
  labels,
}: {
  role?: ChatRole;
  side: ChatSide;
  name?: string;
  at?: number | Date;
  labels?: Partial<ChatLabels>;
}) {
  const L = useLabels(labels);
  return (
    <div className="ll-msg" data-role={role} data-side={side} data-typing="">
      <Meta name={name} at={at} />
      <div className="ll-msg-in">
        <div className="ll-bubble">
          <span className="ll-typing" role="img" aria-label={L.typing}>
            <i />
            <i />
            <i />
          </span>
        </div>
      </div>
    </div>
  );
}
