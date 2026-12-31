import { memo, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Avatar, Badge, Empty, RowButton, Time } from '@luoli/ui/controls';
import { ReadFailed } from '../../components/ReadFailed';
import { colorOf } from '@luoli/ui/chat';
import { motionOn } from '@luoli/ui/motion';
import { db } from '../../model/db';
import type { LinkPhase } from '../../model/link';
import { useBusRev } from '../../model/rev';
import { status } from '../../model/status';
import { convsLoaded } from './conv-rules';
import { useAssistantName } from '../../model/who';
import type { Conversation, ConvKind } from '../../model/types';
import { ConvName } from '../../components/ConvName';
import { convNameOf, spokenName } from '../../model/conv-kind';
import { SEARCH_ID } from './list-filter';
import { createListSlide } from './list-slide';

/* 会话的列表（左列）：两行的行（头像、标题、最后一条的预览、右边时间和未读数）。 */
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

/** 会话的头像，给只有编号和名称的地方用（「此刻」的左栏、任务的左栏、数据统计的排行）：有图是会话那一行里的图（群的头像、私聊对方的头像），没有的时候命令行会话是 >_，
    别的是标题的第一个字，颜色按编号定。图按编号从会话列表里取，会话那一行变了（头像换了、没了）跟着变 */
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

interface RowProps {
  id: string;
  title: string;
  kind: ConvKind;
  avatar: string | undefined;
  preview: string;
  event: boolean;
  lastAt: string;
  unread: number;
  state: 'run' | 'error' | undefined;
  selected: boolean;
  /** 被筛选、搜索挡掉了：元素留着，不占位置，换回来时不用重建 */
  hidden: boolean;
  /** 今天是哪天：跨过零点时时间的写法要变 */
  day: string;
  rows: Map<string, HTMLElement>;
  onPick: (id: string) => void;
}
/** 一行：整行是按钮。右边正在回复、出错时写「回复中」「出错」，别的是最后一条消息的时间；未读数是徽标。
    要写的都从外面传进来，没变的行不重画：会话多的时候，来一条消息、打一个字才不用重画几百行 */
const ConvRow = memo(function ConvRow(c: RowProps) {
  return (
    <div
      ref={(el) => {
        if (el) c.rows.set(c.id, el);
      }}
      className="li-wrap"
      role="listitem"
      data-id={c.id}
      data-mark=""
      data-hide={c.hidden ? '' : undefined}
    >
      <RowButton
        className="conv-row"
        data-conv={c.id}
        data-new={c.unread ? '' : undefined}
        selected={c.selected}
        aria-label={`${spokenName(c.title, c.kind)}，${c.unread ? c.unread + ' 条新消息，' : ''}${c.preview}`}
        onClick={() => c.onPick(c.id)}
        lead={
          <Avatar
            size={44}
            name={convNameOf(c.title, c.kind)}
            src={c.avatar}
            mark={c.kind === 'cli' ? '>_' : undefined}
            color={colorOf(c.id)}
            aria-hidden="true"
          />
        }
        title={<ConvName title={c.title} kind={c.kind} />}
        sub={c.event ? <span className="conv-event">{c.preview}</span> : c.preview}
        side={
          <>
            {c.state ? (
              <span className="ll-row-meta" data-tone={c.state === 'error' ? 'err' : 'run'}>
                {c.state === 'error' ? '出错' : '回复中'}
              </span>
            ) : (
              <Time className="ll-row-meta" value={Date.parse(c.lastAt)} />
            )}
            <Badge>{c.unread ? (c.unread > 99 ? '99+' : String(c.unread)) : ''}</Badge>
          </>
        }
      />
    </div>
  );
});

/* 列表：convs 是全部会话，shown 是筛选、搜索留下的（都按同一个次序）。行怎么动见 list-slide.ts，选中的底（.ls-mark）只有一块，在行之间滑。
   行里读的是数据层的当前值，父组件重渲染时一起算。 */
export function ConvList({
  convs,
  shown,
  filter,
  selectedId,
  onPick,
  label,
  empty,
}: {
  convs: readonly Conversation[];
  shown: readonly Conversation[];
  /** 现在的筛选和搜索；换了列表就回到顶上 */
  filter: string;
  selectedId: string | null;
  onPick: (id: string) => void;
  label: string;
  /** shown 是空的时显示什么 */
  empty: ReactNode;
}) {
  useAssistantName(); // 助手的名字变了，预览里的名字跟着变
  const ref = useRef<HTMLDivElement>(null);
  const rows = useRef(new Map<string, HTMLElement>()).current;
  const pick = useRef(onPick);
  pick.current = onPick;
  const [onRow] = useState(() => (id: string) => pick.current(id));

  const slide = useRef<ReturnType<typeof createListSlide> | null>(null);
  slide.current?.peek();
  useLayoutEffect(() => {
    const list = ref.current!;
    slide.current = createListSlide(list, list.closest<HTMLElement>('.ls')!);
    return () => slide.current?.dispose();
  }, []);
  const was = useRef({ filter, ids: [] as string[] });
  /** 焦点在哪一行 */
  const focusAt = useRef<string | null>(null);
  useLayoutEffect(() => {
    const ids = shown.map((c) => c.id);
    slide.current!.update(
      { ids, selected: selectedId, refiltered: was.current.filter !== filter },
      (id) => rows.get(id),
      (id) => db.bulk.has(id),
    );
    /* 焦点所在的那一行没有了：给原来那个位置上的，一行都没有就给搜索框 */
    const id = focusAt.current;
    if (id && !ids.includes(id)) {
      focusAt.current = null;
      const next = ids[Math.min(was.current.ids.indexOf(id), ids.length - 1)];
      const to = next && rows.get(next)?.querySelector<HTMLElement>('.conv-row');
      (to || document.getElementById(SEARCH_ID))?.focus({ preventScroll: true });
    }
    was.current = { filter, ids };
    if (rows.size > convs.length) {
      const all = new Set(convs.map((c) => c.id));
      for (const k of [...rows.keys()]) if (!all.has(k)) rows.delete(k);
    }
  });

  const keep = new Set(shown);
  const day = new Date().toDateString();
  return (
    <div
      ref={ref}
      className="ll-row-list conv-list"
      role="list"
      aria-label={label}
      onFocus={(e) => {
        focusAt.current = e.target.closest<HTMLElement>('.li-wrap')?.dataset.id ?? null;
      }}
      onBlur={() => (focusAt.current = null)}
    >
      <i className="ls-mark ll-ctl" data-none="" aria-hidden="true" />
      {convs.map((c) => (
        <ConvRow
          key={c.id}
          id={c.id}
          title={c.title}
          kind={c.kind}
          avatar={c.avatar}
          preview={db.previewOf(c) || '尚无消息'}
          event={!!c.last?.event}
          lastAt={c.lastAt}
          unread={c.unread}
          state={toneOf(status.conv.get(c.id)?.state)}
          selected={c.id === selectedId}
          hidden={!keep.has(c)}
          day={day}
          rows={rows}
          onPick={onRow}
        />
      ))}
      {!shown.length && empty}
    </div>
  );
}
const toneOf = (state: string | undefined) =>
  state === undefined ? undefined : state === 'error' ? 'error' : 'run';

/* 有新用户消息进来的行，整行亮一下（1.4 秒，强调色的底和外圈淡出）。
   到时间要摘掉 is-lit：屏幕外的行浏览器跳过不画（sessions.css），它上面的动画等画出来才开始，类一直挂着的话，过了多久滚到它都会亮，像刚来的消息。
   定时器比动画（sessions.css 的 1.4 秒）稍长一点：动画从下一帧起算，掐着点摘会少最后一两帧 */
const LIT_MS = 1500;
const litTimers = new WeakMap<Element, ReturnType<typeof setTimeout>>();
export function lightUp(convId: string) {
  if (!motionOn()) return;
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
