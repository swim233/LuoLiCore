import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button, IconButton, Spinner } from '@luoli/ui/controls';
import { Composer, ComposerSend } from '@luoli/ui/forms';
import { IconImage } from '@luoli/ui/icons';
import { useLinkPhase } from '../../model/link';
import { useBusRev } from '../../model/rev';
import { useAssistantName } from '../../model/who';
import { Atts } from './Atts';
import {
  abortChat,
  addFiles,
  creatingReq,
  isBusy,
  isBusyElsewhere,
  removeAtt,
  sendChat,
} from './chatCore';
import { draftChanged, draftKey, draftOf, endComposition, IMAGE_TYPES } from './chatState';
import { startComposing } from './composing';

/* 网页会话和新对话的输入区。样式在 styles/chat.css（.ci-*）
   - 生成中也能发，核心服务把它排队；框空着时发送钮是「中止」，Esc 也中止；
   - 发出去的是按下发送那一刻的文字和图片，之后加的、改的留在框里；没发成时原来的放回来，接在现在的前面；
   - 新对话的第一句核心服务还没收下时不能再发，收下后框里的内容带到新会话；
   - 断线时不能发，已经打的字和图留着；
   - 发出后框的高度可能先留着，等发出的消息进了时间线再缩，见 chatCore 的 holdInput；
   - 草稿按会话存在 chatState 里 */

/** 这个会话在回复，但不是这个标签页发的（别的标签页、任务触发的）：看不到逐字的过程，写一行「正在回复」带「中止」 */
function ReplyingBar({ convId }: { convId: string | null }) {
  const luoli = useAssistantName();
  useBusRev(['reply:info', 'chat:flight']);
  if (!isBusyElsewhere(convId)) return null;
  return (
    <div className="ci-live" role="status">
      <Spinner />
      <span>{luoli}正在回复…</span>
      <Button size="xs" onClick={() => void abortChat(convId)}>
        中止
      </Button>
    </div>
  );
}

export function ChatInput({
  convId,
  id,
}: {
  convId: string | null;
  /** 输入框的 id，「新对话」靠它把焦点放进去 */
  id: string;
}) {
  const luoli = useAssistantName();
  const down = useLinkPhase() === 'down';
  const key = draftKey(convId);
  useBusRev(['chat:draft', 'chat:flight', 'reply:info']);
  const d = draftOf(key);
  const text = d.text;
  const busy = isBusy(convId);
  const [drop, setDrop] = useState(false);
  const ta = useRef<HTMLTextAreaElement>(null);
  const atts = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const hasContent = !!text.trim() || d.atts.length > 0;
  // 别处发的回复，「中止」在上面那一行里（ReplyingBar）
  const stop = busy && !hasContent && !isBusyElsewhere(convId);
  // 新对话的第一句还没得到回应：框里的内容这时发不出去
  const waiting = convId === null && !!creatingReq() && hasContent;
  const blocked = down || d.sending || waiting;
  /* 发出前的高度：发出以后到新消息进时间线之前留着（chatCore 的 holdInput） */
  const taH = useRef(0);
  const attsH = useRef(0);
  const barH = useRef(0);
  const root = useRef<HTMLDivElement>(null);
  const measure = () => {
    const t = ta.current;
    taH.current = t ? parseFloat(t.style.height) || t.offsetHeight : 0;
    attsH.current = atts.current?.offsetHeight ?? 0;
    barH.current = root.current?.querySelector<HTMLElement>(':scope > .ci-live')?.offsetHeight ?? 0;
  };
  useLayoutEffect(() => {
    if (!d.hold) measure();
  });
  /* 这个输入框在组词中：这期间要改框里的字得等组完（见 composing.ts）。失焦、卸载时也算结束，免得一直不改 */
  const composing = useRef(false);
  const settle = () => {
    if (!composing.current) return;
    composing.current = false;
    endComposition();
  };
  useEffect(
    () => () => {
      if (composing.current) endComposition();
    },
    [],
  );
  const send = () => {
    settle();
    // 读草稿而不是这次渲染的字：刚结束组词时，发出去过的那句可能才从草稿里去掉
    const now = draftOf(key);
    if (blocked || (!now.text.trim() && !now.atts.length)) return;
    measure();
    void sendChat(convId, now.text);
  };
  const abort = () => void abortChat(convId);
  const uploading = d.atts.some((a) => a.state === 'uploading');
  const hint = down
    ? '与核心服务的连接中断'
    : (d.note?.text ??
      (d.sending || waiting
        ? uploading
          ? '上传中'
          : '发送中'
        : busy
          ? hasContent
            ? '生成中 · 发出的会排队 · Esc 中止'
            : '生成中 · Esc 中止'
          : 'Enter 发送 · Shift+Enter 换行 · 可粘贴或拖入图片'));
  return (
    <div
      ref={root}
      className="ci"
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
      <ReplyingBar convId={convId} />
      {d.hold && barH.current > 0 && !isBusyElsewhere(convId) && (
        <div aria-hidden style={{ height: barH.current }} />
      )}
      <Composer
        ref={ta}
        id={id}
        value={text}
        minHeight={d.hold ? taH.current : undefined}
        placeholder={`和${luoli}说点什么…`}
        aria-label={`给${luoli}的消息`}
        onChange={(e) => {
          draftOf(key).text = e.target.value;
          // 不在组词的输入：万一没收到结束的事件，这里补上
          if (!(e.nativeEvent as InputEvent).isComposing) settle();
          draftChanged();
        }}
        onCompositionStart={() => {
          composing.current = true;
          startComposing();
        }}
        onCompositionEnd={(e) => {
          if (!composing.current) return;
          // 组完以后的最终值：最后一次 onChange 和这个事件的先后不靠得住
          draftOf(key).text = e.currentTarget.value;
          settle();
        }}
        onBlur={settle}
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
        leading={
          <>
            <IconButton
              size="lg"
              aria-label="添加图片"
              title="添加图片"
              onClick={() => picker.current?.click()}
            >
              <IconImage />
            </IconButton>
            <input
              ref={picker}
              type="file"
              accept={IMAGE_TYPES.join()}
              multiple
              hidden
              onChange={(e) => {
                addFiles(key, [...(e.target.files ?? [])]);
                e.target.value = '';
                ta.current?.focus({ preventScroll: true });
              }}
            />
          </>
        }
        attachments={
          d.atts.length > 0 ? (
            <Atts
              ref={atts}
              atts={d.atts}
              onRemove={(att) => {
                removeAtt(key, att);
                ta.current?.focus({ preventScroll: true });
              }}
            />
          ) : d.hold && attsH.current > 0 ? (
            <div aria-hidden style={{ height: attsH.current }} />
          ) : undefined
        }
        hint={
          <span
            className="ci-hint"
            data-on={busy || down || d.note || d.sending ? '' : undefined}
            data-err={down || d.note?.err ? '' : undefined}
            role={down || d.note ? 'status' : undefined}
            title={d.note?.text}
          >
            {hint}
          </span>
        }
        action={
          <ComposerSend
            state={stop ? 'stop' : hasContent ? 'ready' : undefined}
            aria-label={stop ? '中止' : '发送'}
            aria-disabled={blocked}
            title={
              waiting
                ? undefined
                : stop
                  ? '中止生成（Esc）'
                  : busy
                    ? '发送：排在当前回复后面（Enter）'
                    : '发送（Enter）'
            }
            onClick={() => {
              if (down || d.sending) return;
              if (stop) abort();
              else {
                send();
                /* 这颗钮马上变成「中止」，焦点留在上面的话再按一下就停了 */
                ta.current?.focus({ preventScroll: true });
              }
            }}
          />
        }
      />
    </div>
  );
}
