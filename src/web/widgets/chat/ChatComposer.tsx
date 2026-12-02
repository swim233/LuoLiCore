import { useEffect, useRef, useState } from 'react';
import { Thumb } from '../../components/Thumb';
import { Button, Spinner } from '@luoli/ui/controls';
import { useBusRev } from '../../model/rev';
import { useAssistantName } from '../../model/who';
import { abortChat, addFiles, isBusy, isBusyElsewhere, removeAtt, sendChat } from './chatCore';
import { draftChanged, draftKey, draftOf } from './chatState';

/** 输入框上方的一行「洛璃正在回复…」加「中止」：这个会话在回复，但不是这个标签页发的请求（别的标签页发的、任务到点触发的），
    这里收不到它的流，看不到逐字的过程；回复写进历史后这一行消失，回复照常出现。中止走服务的中止接口（同时取消排队的补回复） */
export function ReplyingBar({ convId }: { convId: string | null }) {
  const luoli = useAssistantName();
  useBusRev(['reply:info', 'chat:flight']);
  if (!isBusyElsewhere(convId)) return null;
  return (
    <div className="chat-live" role="status" data-no-open>
      <Spinner className="spin" />
      <span>{luoli}正在回复…</span>
      <Button size="xs" onClick={() => void abortChat(convId)}>
        中止
      </Button>
    </div>
  );
}

/* 输入：Enter 发送、Shift+Enter 换行（输入法组词中不发送）；粘贴或拖入图片（最多 10 张、每张不超过 20 MB）；
   生成中也能发（服务把它排队，当前回复结束后再回复一次）；生成中按 Esc 或点「中止」中止并取消排队的回复 */
export function Composer({
  convId,
  fullId,
  compact,
}: {
  convId: string | null;
  fullId: string;
  /** 小形态的卡片里：紧凑的一条（单行的胶囊，不写按键的提示） */
  compact?: boolean;
}) {
  const luoli = useAssistantName();
  const key = draftKey(convId);
  useBusRev(['chat:draft', 'chat:flight', 'reply:info']);
  const d = draftOf(key);
  const text = d.text;
  const busy = isBusy(convId);
  const [drop, setDrop] = useState(false);
  const ta = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ta.current;
    if (el) {
      el.style.height = 'auto';
      el.style.height = Math.min(140, el.scrollHeight) + 'px';
    }
  }, [text]);
  /* 待发的图片是横着的一行：鼠标滚轮竖着滚时也横着走（能滚的时候才接管，滚到头了让页面接着滚）。
     这一行带 data-native-wheel：全局的滚轮缓动（@luoli/ui/scroll 的 installWheel）不处理它里面的滚轮，留给这里 */
  const attsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = attsRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      const max = el.scrollWidth - el.clientWidth;
      if (
        max <= 0 ||
        (e.deltaY < 0 && el.scrollLeft <= 0) ||
        (e.deltaY > 0 && el.scrollLeft >= max)
      )
        return;
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);
  const hasContent = !!text.trim() || d.atts.length > 0;
  // 输入框空着、在生成时发送键是「中止」。不是这个标签页发的请求（别的标签页、任务到点触发的）时，输入框上方已经有「正在回复」那一行带「中止」（ReplyingBar），
  // 这里不再重复，发送键照常
  const stop = busy && !hasContent && !isBusyElsewhere(convId);
  const canSend = hasContent && !d.sending;
  const send = () => {
    if (canSend) void sendChat(convId, text);
  };
  const abort = () => void abortChat(convId);
  const uploading = d.atts.some((a) => a.state === 'uploading');
  return (
    <div
      className={'chat-in' + (compact ? ' is-sm' : '') + (drop ? ' is-drop' : '')}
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
          className={'chat-note' + (d.note.err ? ' is-err' : '')}
          role="status"
          title={d.note.text}
        >
          {d.note.text}
        </div>
      )}
      <div className="chat-atts" ref={attsRef} data-native-wheel="">
        {d.atts.map((a) => (
          <span
            className={'att' + (a.state === 'failed' ? ' is-bad' : '')}
            key={a.id}
            title={a.state === 'failed' ? `${a.name}：${a.error ?? '上传失败'}` : a.name}
          >
            <Thumb part={{ blob: a.url, name: a.name }} w={56} h={56} />
            {a.state === 'uploading' && (
              <span className="att-state" aria-label="上传中">
                <Spinner className="spin" />
              </span>
            )}
            {a.state === 'failed' && (
              <span className="att-state is-bad" aria-label="上传失败">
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
      <div className="chat-row">
        <textarea
          ref={ta}
          className="chat-ta"
          rows={1}
          id={fullId}
          placeholder={`和${luoli}说点什么…`}
          aria-label={`给${luoli}的消息`}
          value={text}
          onChange={(e) => {
            draftOf(key).text = e.target.value;
            draftChanged();
          }}
          onKeyDown={(e) => {
            if (
              e.key === 'Enter' &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing &&
              e.keyCode !== 229
            ) {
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
            const fs = [...(e.clipboardData?.files || [])].filter((f) =>
              f.type.startsWith('image/'),
            );
            if (fs.length) {
              e.preventDefault();
              addFiles(key, fs);
            }
          }}
        />
        <Button
          variant={stop ? 'danger' : 'primary'}
          size={compact ? 'sm' : undefined}
          className="chat-send"
          disabled={d.sending}
          title={
            stop ? '中止生成（Esc）' : busy ? '发送：排在当前回复后面（Enter）' : '发送（Enter）'
          }
          onClick={() => {
            if (stop) abort();
            else send();
          }}
        >
          {d.sending ? (uploading ? '上传中' : '发送中') : stop ? '中止' : '发送'}
        </Button>
      </div>
      <div className="chat-hint">
        <span className="chat-hint-keys">Enter 发送 · Shift+Enter 换行 · 可以粘贴或拖入图片</span>
        {busy && (
          <span className="chat-hint-busy">
            {hasContent ? '生成中 · 发出的会排队 · Esc 中止' : '生成中 · Esc 中止'}
          </span>
        )}
      </div>
    </div>
  );
}
