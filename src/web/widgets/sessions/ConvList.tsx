import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Avatar, Badge, Empty, RowButton, Time } from '@luoli/ui/controls';
import { ReadFailed } from '../../components/ReadFailed';
import { colorOf } from '@luoli/ui/chat';
import { DUR_VANISH, EASE_OUT } from '@luoli/ui/easing';
import { motionOn as motionNow, useMotionOn } from '@luoli/ui/motion';
import { morphStore } from '../../shell/morph';
import { db } from '../../model/db';
import type { LinkPhase } from '../../model/link';
import { useBusRev } from '../../model/rev';
import { status } from '../../model/status';
import { convsLoaded } from './conv-rules';
import { useAssistantName } from '../../model/who';
import type { Conversation, ConvKind } from '../../model/types';
import { ConvName } from '../../components/ConvName';
import { convNameOf, spokenName } from '../../model/conv-kind';

/* 会话的列表：全屏「会话」的左栏、桌面上「会话」卡片的左边用同一种行（库的两行的行：头像 34、标题、最后一条的预览、右边时间和未读数）。
   一行的写法在 ConvRowButton；全屏里的列表（ConvList，全屏左栏用）另外带新条目进入、删除收起、顺序变了位移的动画。 */
/** 列表里显示的会话：取到过就是手上的（连不上时也是，顶栏说过了，这里不另写），没取到过是空的。
    取到过没有看数据统计在不在（数据层整批换进来时它和会话一起到，见 sync.ts 的 applyReset） */
const loaded = (phase: LinkPhase): boolean => convsLoaded(phase, db.today !== null);
export const convsOf = (phase: LinkPhase): Conversation[] => (loaded(phase) ? db.sorted() : []);

/** 列表没有内容时显示什么：第一次取还没到（加载中）、第一次取就连不上（读取失败，带「重试」）、确实没有会话（none：现状一句、下一步一句，不写时是全部会话的那一句）。
    取到过以后连不上不换成提示：列表留着 */
export function emptyOf(
  phase: LinkPhase,
  flat?: boolean,
  none: { title: string; text: string } = {
    title: '尚无会话',
    text: '群里有人发言后，会话会出现在这里',
  },
) {
  if (!loaded(phase)) {
    if (phase === 'loading') return <Empty flat={flat} title="加载中…" />;
    return <ReadFailed flat={flat} title="会话读取失败" />;
  }
  return (
    <Empty flat={flat} title={none.title}>
      {none.text}
    </Empty>
  );
}

/** 头像：有图是会话那一行里的图（群的头像、私聊对方的头像），没有的时候命令行会话是 >_，别的是标题的第一个字。颜色按会话 id 定 */
function ConvAvatar({ conv, size }: { conv: Conversation; size: 22 | 34 }) {
  return (
    <Avatar
      size={size}
      name={convNameOf(conv.title, conv.kind)}
      src={conv.avatar}
      mark={conv.kind === 'cli' ? '>_' : undefined}
      color={colorOf(conv.id)}
      aria-hidden="true"
    />
  );
}

/** 同上，只有会话的编号和名称的地方（「此刻」的左栏、任务的左栏、数据统计的排行）：头像按编号从会话列表里取，会话那一行变了（头像换了、没了）跟着变 */
export function ConvIdAvatar({
  convId,
  name,
  kind,
  size,
}: {
  convId: string;
  name: string;
  /** 会话列表里没有这个会话时按它算（任务带着的种类） */
  kind?: ConvKind;
  size: 22 | 28 | 34;
}) {
  useBusRev(['conv:update', 'conv:add', 'data:reset']);
  const conv = db.conv(convId);
  return (
    <Avatar
      size={size}
      name={convNameOf(name, conv?.kind ?? kind)}
      src={conv?.avatar}
      mark={conv?.kind === 'cli' ? '>_' : undefined}
      color={colorOf(convId)}
      aria-hidden="true"
    />
  );
}

/** 一行：整行是按钮。右边正在回复、出错时写「回复中」「出错」，别的是最后一条消息的时间；未读数是徽标 */
export function ConvRowButton({
  conv,
  className,
  selected,
  onClick,
  onDoubleClick,
}: {
  conv: Conversation;
  className?: string;
  selected?: boolean;
  onClick: () => void;
  onDoubleClick?: () => void;
}) {
  useAssistantName(); // 助手的名字变了，预览里的名字跟着变
  const n = conv.unread;
  const last = db.previewOf(conv) || '尚无消息';
  const st = status.conv.get(conv.id);
  return (
    <RowButton
      className={'conv-row' + (className ? ' ' + className : '')}
      data-conv={conv.id}
      selected={selected}
      aria-label={`${spokenName(conv.title, conv.kind)}，${n ? n + ' 条新消息，' : ''}${last}`}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      lead={<ConvAvatar conv={conv} size={34} />}
      title={<ConvName title={conv.title} kind={conv.kind} />}
      sub={conv.last?.event ? <span className="conv-event">{last}</span> : last}
      side={
        <>
          {st ? (
            <span className="ll-row-meta" data-tone={st.state === 'error' ? 'err' : 'run'}>
              {st.state === 'error' ? '出错' : '回复中'}
            </span>
          ) : (
            <Time className="ll-row-meta" value={Date.parse(conv.lastAt)} />
          )}
          <Badge>{n ? (n > 99 ? '99+' : String(n)) : ''}</Badge>
        </>
      }
    />
  );
}

/* 全屏窗口在放大的过程中，列表行的 layout 投影会让整个窗口每帧重新栅格（第一次进全屏的头 400 ms 掉到 12–20 ms 一帧）。
   所以挂载在全屏形变里的列表先不开 layout，形变结束后再开；平时（桌面、形变之外挂载）照常开 */
function useLayoutAfterMorph(motionOn: boolean) {
  const [lateOn, setLateOn] = useState(() => !document.body.classList.contains('fs-open'));
  useEffect(() => {
    if (lateOn) return;
    let seen = false;
    const check = () => {
      const busy = morphStore.get().list.some((m) => !m.dead);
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
   行里读的是数据层的当前值，行自己不订阅，父组件重渲染时一起重画。放在栏的滚动区（库的 ColScroll）里，是库的 RowList 的样子（字对在栏的线上、底往外多出 10） */
export function ConvList({
  convs,
  selectedId,
  onPick,
  label,
  empty,
}: {
  convs: Conversation[];
  selectedId?: string | null;
  onPick: (id: string) => void;
  label: string;
  empty?: React.ReactNode;
}) {
  const motionOn = useMotionOn();
  const layoutOn = useLayoutAfterMorph(motionOn);
  return (
    <div className="ll-row-list conv-list" role="list" aria-label={label}>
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
            <ConvRowButton
              conv={c}
              selected={selectedId === undefined ? undefined : c.id === selectedId}
              onClick={() => onPick(c.id)}
            />
          </motion.div>
        ))}
      </AnimatePresence>
      {!convs.length && empty}
    </div>
  );
}
/* 有新用户消息进来的行，整行亮一下（1.4 秒，强调色的底和外圈淡出）；全屏列表、桌面卡片里的行都一样。
   到时间要摘掉 is-lit：屏幕外的行浏览器跳过不画（sessions.css），它上面的动画等画出来才开始，类一直挂着的话，过了多久滚到它都会亮，像刚来的消息。
   定时器比动画（sessions.css 的 1.4 秒）稍长一点：动画从下一帧起算，掐着点摘会少最后一两帧 */
const LIT_MS = 1500;
const litTimers = new WeakMap<Element, ReturnType<typeof setTimeout>>();
export function lightUp(convId: string) {
  if (!motionNow()) return;
  for (const b of document.querySelectorAll(`.conv-row[data-conv="${convId}"]`)) {
    b.classList.remove('is-lit');
    void (b as HTMLElement).offsetWidth;
    b.classList.add('is-lit');
    clearTimeout(litTimers.get(b));
    litTimers.set(
      b,
      setTimeout(() => b.classList.remove('is-lit'), LIT_MS),
    );
  }
}
