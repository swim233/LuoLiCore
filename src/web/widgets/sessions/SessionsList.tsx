import { useEffect, useLayoutEffect, useState } from 'react';
import { Empty, IconButton } from '@luoli/ui/controls';
import { Input } from '@luoli/ui/forms';
import { IconPlus, IconSearch } from '@luoli/ui/icons';
import { useStore } from '@luoli/ui/store';
import { bus } from '../../model/bus';
import type { BusEventName } from '../../model/bus';
import { useLinkPhase } from '../../model/link';
import { useBusRev } from '../../model/rev';
import { closeFull } from '../../state/actions';
import { currentOf, filterConvs } from './conv-rules';
import { ConvList, convsOf, emptyOf, lightUp } from './ConvList';
import { startNewChat } from './ConvPane';
import { SEARCH_ID, listFilter } from './list-filter';
import { pickConv, recordCurrent, sessState } from './sessionsState';

const EVENTS: BusEventName[] = [
  'message',
  'conv:add',
  'conv:remove',
  'conv:update',
  'unread',
  'reply:end',
  'reply:abort',
  'reply:error',
  'status',
  'data:reset',
  'link',
];

/* 左列的会话列表，在左列的头（shell/ListHead.tsx、ConvFilter.tsx）下面滚；下面浮着搜索框和「新对话」。
   当前会话只有一个（sessionsState.ts）：页面刚打开是排在最前面、有未读的，没有未读就是最近有消息的；之后只随用户的选择变，和筛选、搜索无关：
   选中的被筛掉了，中间的对话不变，只是列表里没有选中的底。
   点一行就是换中间的对话，开着整页时一起收回去；有新的用户消息时那一行亮一下。 */
export function SessionsList() {
  useBusRev(EVENTS);
  const phase = useLinkPhase();
  const convs = convsOf(phase);
  const st = useStore(sessState, (s) => s);
  const filter = useStore(listFilter, (s) => s);
  const cur = currentOf(convs, st);
  const shown = filterConvs(convs, filter);
  const filtering = shown !== convs;
  /* 默认选出来的会话记进状态：之后别的会话来了新消息，选中的不跟着换 */
  useLayoutEffect(() => {
    recordCurrent(convs);
  });
  useEffect(
    () =>
      bus.on('message', ({ convId, row }) => {
        if (row && row.role === 'user') requestAnimationFrame(() => lightUp(convId));
      }),
    [],
  );
  return (
    <>
      <div className="ls ll-scroll">
        <ConvList
          convs={convs}
          shown={shown}
          filter={`${filter.kind} ${filter.text.trim()}`}
          selectedId={st.isNew ? null : cur}
          onPick={(id) => {
            pickConv(id);
            void closeFull();
          }}
          label="会话列表"
          empty={convs.length ? <Empty title="未找到会话" /> : emptyOf(phase)}
        />
      </div>
      <p className="sr-only" role="status">
        {filtering && convs.length ? `${shown.length} 个会话` : ''}
      </p>
      <div className="dock">
        <Search count={convs.length ? shown.length : null} />
        <IconButton
          size="lg"
          className="dock-add"
          aria-label="新对话"
          title="新对话"
          onClick={() => {
            void closeFull();
            startNewChat('chat-input');
          }}
        >
          <IconPlus />
        </IconButton>
      </div>
    </>
  );
}

/* 搜索框：只搜会话的名字，打一个字搜一次；输入法组词的途中先不搜。右端是留下几个会话。Esc 清空由左列一起管（shell/Shell.tsx） */
function Search({ count }: { count: number | null }) {
  const word = useStore(listFilter, (s) => s.text);
  const [typing, setTyping] = useState<string | null>(null);
  return (
    <Input
      id={SEARCH_ID}
      className="dock-find"
      aria-label="搜索会话"
      placeholder="搜索会话"
      autoComplete="off"
      spellCheck={false}
      leading={<IconSearch />}
      trailing={count === null ? undefined : `${count} 个`}
      clearable
      clearLabel="清空搜索"
      value={typing ?? word}
      onValueChange={(text) => (typing === null ? listFilter.set({ text }) : setTyping(text))}
      onCompositionStart={() => setTyping(word)}
      onCompositionEnd={(e) => {
        setTyping(null);
        listFilter.set({ text: e.currentTarget.value });
      }}
    />
  );
}
