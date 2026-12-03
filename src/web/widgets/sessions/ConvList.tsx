import { memo } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useState } from 'react';
import { Badge, Empty, RowButton } from '@luoli/ui/controls';
import { DUR_VANISH, EASE_OUT } from '@luoli/ui/easing';
import { motionOn as motionNow, useMotionOn } from '@luoli/ui/motion';
import { morphStore } from '../../shell/morph';
import { fmtShort } from '../../lib/util';
import { db } from '../../model/db';
import type { LinkPhase } from '../../model/link';
import { status } from '../../model/status';
import { useAssistantName } from '../../model/who';
import { useGlide } from '@luoli/ui/scroll';
import type { Conversation, ConvKind } from '../../model/types';

/* 会话行：左边 34px 的圆角方块图标，中间标题和最近一条消息预览，右边时间和未读数 */
export const KIND_TEXT: Record<ConvKind, string> = {
  group: '群',
  private: '私',
  cli: '>_',
  web: '网',
  other: '·',
};
export const KIND_LABEL: Record<ConvKind, string> = {
  group: 'Telegram 群',
  private: 'Telegram 私聊',
  cli: 'CLI',
  web: '网页',
  other: '其他',
};

/** 列表没有内容时显示什么：加载中、连不上服务、确实没有会话 */
export function emptyOf(phase: LinkPhase) {
  if (phase === 'loading') return <Empty title="加载中…" />;
  if (phase === 'down') return <Empty title="与核心服务的连接中断">自动重连中</Empty>;
  return <Empty title="还没有会话">群里有人发言后，会话会出现在这里</Empty>;
}

/** 会话右边那一格写什么：正在回复、出错时是「回复中…」「出错」（tone 说是哪种），别的是最后一条消息的时间 */
export function sideOf(conv: Conversation): { text: string; tone?: 'run' | 'err' } {
  const st = status.conv.get(conv.id);
  if (st)
    return st.state === 'error' ? { text: '出错', tone: 'err' } : { text: '回复中…', tone: 'run' };
  return { text: fmtShort(Date.parse(conv.lastAt)) };
}

const ConvRow = memo(function ConvRow({
  conv,
  selected,
  rev,
  dim,
  onPick,
}: {
  conv: Conversation;
  selected?: boolean;
  rev: number;
  dim?: boolean;
  onPick: (id: string) => void;
}) {
  void rev;
  useAssistantName(); // 助手的名字变了，预览里的名字跟着变
  const n = conv.unread;
  const last = db.previewOf(conv) || '还没有消息';
  const st = status.conv.get(conv.id);
  const { text: time } = sideOf(conv);
  return (
    <RowButton
      className={'conv-item' + (n > 0 ? ' has-new' : '') + (dim ? ' w-q' : '')}
      selected={selected}
      aria-label={`${conv.title}，${n ? n + ' 条新消息，' : ''}${last}`}
      onClick={() => onPick(conv.id)}
      lead={
        <span className="conv-ico" data-p={conv.kind} aria-hidden="true">
          {KIND_TEXT[conv.kind] || '群'}
        </span>
      }
      title={conv.title}
      sub={conv.last?.event ? <span className="is-event">{last}</span> : last}
      side={
        <>
          <span
            className="ll-row-meta"
            style={
              st
                ? { color: st.state === 'error' ? 'var(--ll-danger)' : 'var(--ll-star)' }
                : undefined
            }
          >
            {time}
          </span>
          <Badge>{n ? (n > 99 ? '99+' : String(n)) : ''}</Badge>
        </>
      }
    />
  );
});

/* 全屏窗口在放大的过程中，列表行的 layout 投影会让整个窗口每帧重新栅格（第一次进全屏的头 400 ms 掉到 12–20 ms 一帧）。
   所以挂载在全屏形变里的列表先不开 layout，形变结束后再开；平时（桌面、形变之外挂载）照常开 */
function useLayoutAfterMorph(motionOn: boolean) {
  const [lateOn, setLateOn] = useState(() => !document.body.classList.contains('fs-open'));
  useEffect(() => {
    if (lateOn) return;
    let seen = false;
    const check = () => {
      const busy = morphStore.get().list.some((m) => !m.dead && m.host === 'fs');
      if (busy) seen = true;
      else if (seen) {
        off();
        setLateOn(true);
      }
    };
    const off = morphStore.subscribe(check);
    const t = setTimeout(() => {
      off();
      setLateOn(true);
    }, 1500);
    return () => {
      off();
      clearTimeout(t);
    };
  }, [lateOn]);
  return motionOn && lateOn;
}

/* 列表：新条目进入（高度 0 → 实际高度、淡入、从左 −16px 滑入，420 ms）；删掉的条目收起（高度 → 0、淡出、向右 16px，320 ms ease-in）；
   顺序变了位移 FLIP 420 ms；首次渲染和动画关掉时无动画。
   列表自己是窗格的滚动区（.ll-pane-sc）；悬停时一块高亮跟着鼠标从一行滑到另一行（@luoli/ui/scroll 的 useGlide） */
export function ConvList({
  convs,
  selectedId,
  onPick,
  rev,
  label,
  empty,
  dim,
}: {
  convs: Conversation[];
  selectedId?: string | null;
  onPick: (id: string) => void;
  rev: number;
  label: string;
  empty?: React.ReactNode;
  /** 桌面卡片里：行平时暗一点，卡片入场时变亮（外壳的 .w-q） */
  dim?: boolean;
}) {
  const motionOn = useMotionOn();
  const layoutOn = useLayoutAfterMorph(motionOn);
  const g = useGlide('.conv-item');
  return (
    <div
      className="list ll-pane-sc"
      role="list"
      aria-label={label}
      ref={(el) => {
        g.list.current = el;
      }}
    >
      <i className="ll-glide" ref={(el) => void (g.glide.current = el)} aria-hidden="true" />
      <AnimatePresence initial={false}>
        {convs.map((c) => (
          <motion.div
            key={c.id}
            layout={layoutOn ? 'position' : false}
            className="li-wrap"
            role="listitem"
            data-id={c.id}
            initial={motionOn && !db.bulk.has(c.id) ? { height: 0, opacity: 0, x: -16 } : false}
            animate={{ height: 'auto', opacity: 1, x: 0 }}
            exit={
              motionOn
                ? {
                    height: 0,
                    opacity: 0,
                    x: 16,
                    transition: { duration: DUR_VANISH / 1000, ease: 'easeIn' },
                  }
                : { opacity: 0, transition: { duration: 0 } }
            }
            transition={{
              duration: 0.42,
              ease: EASE_OUT,
              layout: { duration: 0.42, ease: EASE_OUT },
            }}
          >
            <ConvRow
              conv={c}
              selected={selectedId === undefined ? undefined : c.id === selectedId}
              rev={rev}
              dim={dim}
              onPick={onPick}
            />
          </motion.div>
        ))}
      </AnimatePresence>
      {!convs.length && empty}
    </div>
  );
}
/* 有新用户消息进来的行，整行亮一下（1.4 秒，金色底和外圈淡出）；桌面卡片里的格子、小形态的三行也一样（SessionsCard.tsx 的 data-conv） */
export function lightUp(convId: string) {
  if (!motionNow()) return;
  for (const b of document.querySelectorAll(
    `.li-wrap[data-id="${convId}"] > .conv-item, .sc-lit[data-conv="${convId}"]`,
  )) {
    b.classList.remove('is-lit');
    void (b as HTMLElement).offsetWidth;
    b.classList.add('is-lit');
  }
}
