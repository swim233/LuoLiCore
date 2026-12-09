import { Fragment, useEffect, useRef, useState } from 'react';
import { Button, Empty, IconButton, formatTime } from '@luoli/ui/controls';
import { IconChevronDown, IconChevronUp, IconPlus } from '@luoli/ui/icons';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@luoli/ui/overlay';
import { useStore } from '@luoli/ui/store';
import { RetryButton } from '../../components/ReadFailed';
import { openFresh } from '../../lib/fresh';
import type { Fresh } from '../../lib/fresh';
import { useClipTop } from '../../lib/clip-top';
import { usePushUp } from '../../lib/push-up';
import { bus } from '../../model/bus';
import { db } from '../../model/db';
import { useLinkPhase } from '../../model/link';
import { useBusRev } from '../../model/rev';
import { getSource } from '../../model/source';
import { creatingReq, startedFrom } from './chatCore';
import { chatCur, chatState, newWebConv, switchTo, webConvs } from './chatState';
import { ChatInput } from './ChatInput';
import { chatItems, emptyItem, startedItems } from './items';

/* 「对话」在桌面上的卡片（右边两列、上面两行）：第一行是当前网页对话的标题加一个向下的箭头（点了出菜单选别的对话，最下面是「新对话」），
   中间是最近的消息（贴着底往上排，不能滚，上边缘淡出），下面是输入区（ChatInput.tsx，和全屏同一个：提示行、「发送」，回复中换成「中止」）。样式在 styles/card-chat.css、chat.css。
   - 消息的画法和全屏的对话是同一份（items.tsx）：自己的在右、洛璃的在左，正在输出的回复逐字出来，「排队中」、出错的标记和「重试」；
   - 发送、中止、排队、贴图、拖图的规矩同全屏的对话（chatCore.ts），发出后不进全屏；
   - 打了一半的字存在 chatState 的草稿里（按对话分），卡片和全屏共用，所以带得过去；
   - 点「新对话」（标题栏右边）不建会话，发出第一句才建。 */

/** 标题栏右边的「新对话」钮：新建一个对话并把焦点放进输入框 */
export function NewChatButton() {
  return (
    <IconButton
      size="sm"
      edge="end"
      title="新对话"
      aria-label="新对话"
      onClick={() => {
        newWebConv();
        setTimeout(() => document.getElementById('chat-input')?.focus());
      }}
    >
      <IconPlus />
    </IconButton>
  );
}

function Note({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="dk-chat-note">
      <Empty flat title={title}>
        {children}
      </Empty>
    </div>
  );
}

/* 消息：贴着底往上排。已有对话取它的历史（打开时取最近一批），新对话（还没建）发出第一句以后、服务回应之前先显示发出的那条 */
function ChatMessages({ convId }: { convId: string | null }) {
  useBusRev([
    'message',
    'conv:messages',
    'conv:update',
    'conv:remove',
    'chat:flight',
    'reply:info',
    'data:reset',
    'link',
  ]);
  useStore(chatState, (s) => s.creating);
  const phase = useLinkPhase();
  const conv = convId ? db.conv(convId) : undefined;
  const info = convId ? db.msgInfo.get(convId) : undefined;
  const hasInfo = !!info;
  /* 打开对话：取最近一批消息。重新连上服务（数据整批换了）后重新取 */
  useEffect(() => {
    if (convId && conv && phase === 'ready') getSource().openConversation(convId);
  }, [convId, !!conv, phase, hasInfo]);
  const resetKey = convId ? (info ? `${convId}:${info.token}` : null) : 'new';
  const seen = useRef<Fresh>(openFresh(null, [], 0));
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const rows = convId && info?.state === 'ready' ? db.msgs(convId) : [];
  usePushUp(list, convId ?? 'new', rows.length);
  useClipTop(box, list, 40);
  let items;
  if (!convId) {
    const req = creatingReq();
    items = req ? startedItems(req) : [emptyItem()];
  } else {
    if (!conv) return <Note title="没有选中的对话" />;
    // 刚从新对话发出第一句、切过来，消息还没取到：先显示发出的那句和它的回复
    const started = !info || info.state === 'loading' ? startedFrom(convId) : undefined;
    if (started) items = startedItems(started);
    else if (phase === 'down' && info?.state !== 'ready')
      return (
        <Note title="这个对话的消息没取到">
          <RetryButton />
        </Note>
      );
    else if (!info || info.state === 'loading') return <Note title="加载中…" />;
    else if (info.state === 'error')
      return (
        <Note title="这个对话的消息没取到">
          <Button size="sm" onClick={() => getSource().openConversation(convId)}>
            重试
          </Button>
        </Note>
      );
    else items = chatItems(convId, db.msgs(convId), info.hasMore, resetKey, seen);
  }
  return (
    <div className="dk-chat-log" role="log" aria-live="polite" aria-label="对话" ref={box}>
      <div className="dk-chat-list" ref={list}>
        {items.map((it) => (
          <Fragment key={it.key}>{it.node}</Fragment>
        ))}
      </div>
    </div>
  );
}

export function ChatCard() {
  useBusRev(['chat:switch', 'conv:add', 'conv:update', 'conv:remove', 'data:reset', 'message']);
  useStore(chatState, (s) => s.cur + (s.isNew ? '*' : ''));
  const cur = chatCur();
  const c = db.conv(cur);
  const [menu, setMenu] = useState(false);
  useEffect(() => {
    if (!menu) return;
    return bus.on('chat:switch', () => setMenu(false));
  }, [menu]);
  /* 选会话的菜单留在卡片里（库的 Menu 的 container），跟着卡片走 */
  const [card, setCard] = useState<HTMLElement | null>(null);
  const convs = webConvs();
  return (
    <div className="dk-chat">
      <div className="dk-chat-title">
        <Menu open={menu} onOpenChange={setMenu}>
          <MenuTrigger
            className="dk-chat-pick"
            ref={(el: HTMLButtonElement | null) => {
              const w = el ? el.closest<HTMLElement>('.w-card') : null;
              setCard((p) => (p === w ? p : w));
            }}
            title="切换对话"
          >
            <span className="dk-chat-pick-t">{c ? c.title : '新对话'}</span>
            {menu ? <IconChevronUp /> : <IconChevronDown />}
          </MenuTrigger>
          <MenuContent container={card}>
            {convs.map((x) => (
              <MenuItem
                key={x.id}
                current={x.id === cur}
                hint={formatTime(db.lastAt(x.id))}
                onClick={() => switchTo(x.id)}
              >
                {x.title}
              </MenuItem>
            ))}
            <MenuItem onClick={() => newWebConv()}>＋ 新对话</MenuItem>
          </MenuContent>
        </Menu>
      </div>
      <ChatMessages convId={cur} />
      <ChatInput convId={cur} id="chat-input" className="dk-chat-in" />
    </div>
  );
}
