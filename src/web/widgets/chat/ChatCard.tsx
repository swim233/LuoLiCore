import { Fragment, useEffect, useRef, useState } from 'react';
import { Button, Empty, IconButton, Spinner } from '@luoli/ui/controls';
import { Composer } from '@luoli/ui/forms';
import { IconChevronDown, IconChevronUp, IconPlus } from '@luoli/ui/icons';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@luoli/ui/overlay';
import { useStore } from '@luoli/ui/store';
import { Thumb } from '../../components/Thumb';
import { openFresh } from '../../lib/fresh';
import type { Fresh } from '../../lib/fresh';
import { useClipTop } from '../../lib/clip-top';
import { usePushUp } from '../../lib/push-up';
import { fmtShort } from '../../lib/util';
import { bus } from '../../model/bus';
import { db } from '../../model/db';
import { useLinkPhase } from '../../model/link';
import { useBusRev } from '../../model/rev';
import { getSource } from '../../model/source';
import { useAssistantName } from '../../model/who';
import {
  abortChat,
  addFiles,
  creatingReq,
  isBusy,
  isBusyElsewhere,
  removeAtt,
  sendChat,
  startedFrom,
} from './chatCore';
import {
  draftChanged,
  draftKey,
  draftOf,
  chatCur,
  chatState,
  newWebConv,
  switchTo,
  webConvs,
} from './chatState';
import { ReplyingBar } from './ChatComposer';
import { chatItems, emptyItem, startedItems } from './items';
import { useAttsWheel } from './useAttsWheel';

/* 「对话」在桌面上的卡片（右边两列、上面两行）：第一行是当前网页对话的标题加一个向下的箭头（点了出菜单选别的对话，最下面是「新对话」），
   中间是最近的消息（贴着底往上排，不能滚，上边缘淡出），下面是输入区（库的 Composer：提示行、「发送」，回复中换成「中止」）。样式在 styles/card-chat.css。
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
      return <Note title="与核心服务的连接中断">自动重连中</Note>;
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

/* 输入区：Enter 发送、Shift+Enter 换行（输入法组词中不发送）；粘贴或拖入图片（最多 10 张、每张不超过 20 MB）；
   生成中也能发（服务把它排队，当前回复结束后再回复一次）；生成中按 Esc 或点「中止」中止并取消排队的回复 */
function ChatInput({ convId }: { convId: string | null }) {
  const luoli = useAssistantName();
  const key = draftKey(convId);
  useBusRev(['chat:draft', 'chat:flight', 'reply:info']);
  const d = draftOf(key);
  const text = d.text;
  const busy = isBusy(convId);
  const [drop, setDrop] = useState(false);
  const ta = useRef<HTMLTextAreaElement>(null);
  const atts = useRef<HTMLDivElement>(null);
  useAttsWheel(atts, d.atts.length > 0);
  const hasContent = !!text.trim() || d.atts.length > 0;
  // 输入框空着、在生成时发送键是「中止」。不是这个标签页发的请求（别的标签页、任务到点触发的）时，输入框上方已经有「正在回复」那一行带「中止」（ReplyingBar），
  // 这里不再重复，发送键照常
  const stop = busy && !hasContent && !isBusyElsewhere(convId);
  const send = () => {
    if (hasContent && !d.sending) void sendChat(convId, text);
  };
  const abort = () => void abortChat(convId);
  const uploading = d.atts.some((a) => a.state === 'uploading');
  return (
    <div
      className="dk-chat-in"
      data-drop={drop ? '' : undefined}
      data-no-open
      onDragOver={(e) => {
        if ([...e.dataTransfer.types].includes('Files')) {
          e.preventDefault();
          setDrop(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrop(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setDrop(false);
        addFiles(key, [...e.dataTransfer.files]);
      }}
    >
      {d.note && (
        <div
          className="dk-chat-warn"
          data-err={d.note.err ? '' : undefined}
          role="status"
          title={d.note.text}
        >
          {d.note.text}
        </div>
      )}
      <Composer
        ref={ta}
        id="chat-input"
        value={text}
        placeholder={`和${luoli}说点什么…`}
        aria-label={`给${luoli}的消息`}
        onChange={(e) => {
          draftOf(key).text = e.target.value;
          draftChanged();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
            e.preventDefault();
            send();
          } else if (e.key === 'Escape' && busy) {
            e.preventDefault();
            e.stopPropagation();
            e.nativeEvent.stopImmediatePropagation();
            abort();
          }
        }}
        onPaste={(e) => {
          const fs = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
          if (fs.length) {
            e.preventDefault();
            addFiles(key, fs);
          }
        }}
        attachments={
          d.atts.length > 0 ? (
            <div className="dk-chat-atts" ref={atts} data-native-wheel="">
              {d.atts.map((a) => (
                <span
                  className="dk-att"
                  data-bad={a.state === 'failed' ? '' : undefined}
                  key={a.id}
                  title={a.state === 'failed' ? `${a.name}：${a.error ?? '上传失败'}` : a.name}
                >
                  <Thumb part={{ blob: a.url, name: a.name }} w={56} h={56} />
                  {a.state === 'uploading' && (
                    <span className="dk-att-state" aria-label="上传中">
                      <Spinner />
                    </span>
                  )}
                  {a.state === 'failed' && (
                    <span className="dk-att-state" data-bad="" aria-label="上传失败">
                      !
                    </span>
                  )}
                  <button
                    type="button"
                    title="移除这张图片"
                    aria-label={'移除图片 ' + a.name}
                    onClick={() => {
                      removeAtt(key, a.id);
                      ta.current?.focus();
                    }}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          ) : undefined
        }
        hint={
          <>
            Enter 发送 · Shift+Enter 换行 · 可以粘贴或拖入图片
            {busy && (
              <span className="dk-chat-busy">
                {hasContent ? '生成中 · 发出的会排队 · Esc 中止' : '生成中 · Esc 中止'}
              </span>
            )}
          </>
        }
        action={
          <Button
            variant={stop ? 'danger' : 'primary'}
            disabled={d.sending}
            title={
              stop ? '中止生成（Esc）' : busy ? '发送：排在当前回复后面（Enter）' : '发送（Enter）'
            }
            onClick={() => (stop ? abort() : send())}
          >
            {d.sending ? (uploading ? '上传中' : '发送中') : stop ? '中止' : '发送'}
          </Button>
        }
      />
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
                hint={fmtShort(db.lastAt(x.id))}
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
      <ReplyingBar convId={cur} />
      <ChatInput convId={cur} />
    </div>
  );
}
