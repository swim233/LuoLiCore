import { useRef, useState } from 'react';
import { Button, Spinner } from '@luoli/ui/controls';
import { Composer } from '@luoli/ui/forms';
import { Thumb } from '../../components/Thumb';
import { useLinkPhase } from '../../model/link';
import { useBusRev } from '../../model/rev';
import { useAssistantName } from '../../model/who';
import { abortChat, addFiles, isBusy, isBusyElsewhere, removeAtt, sendChat } from './chatCore';
import { draftChanged, draftKey, draftOf } from './chatState';
import { useAttsWheel } from './useAttsWheel';

/* 对话的输入区：全屏的对话（Chat.tsx，主栏最下面）和桌面上的对话卡片（ChatCard.tsx）用同一个，样式在 styles/chat.css（.ci-*）。
   组件库的输入区（Composer）：多行的框、提示行、「发送」；回复中提示换成「生成中 · Esc 中止」、钮换成危险的「中止」。
   - Enter 发送、Shift+Enter 换行（输入法组词中不发送）；粘贴或拖入图片（最多 10 张、每张不超过 20 MB），图排在框和提示行之间；
   - 生成中也能发（服务把它排队，当前回复结束后再回复一次）；生成中按 Esc 或点「中止」中止并取消排队的回复；
   - 连不上核心服务时不能发：钮变淡（aria-disabled，点了、回车都不发，焦点不丢），提示行写「与核心服务的连接中断」，已经打的字和图留着（连上以后接着发）；
   - 草稿（文字、图片）按对话存在 chatState 里，卡片和全屏共用，所以打了一半的字带得过去。 */

/** 输入区上面的一行「洛璃正在回复…」加「中止」：这个会话在回复，但不是这个标签页发的请求（别的标签页发的、任务到点触发的），
    这里收不到它的流，看不到逐字的过程；回复写进历史后这一行消失，回复照常出现。中止走服务的中止接口（同时取消排队的补回复） */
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
  className,
}: {
  convId: string | null;
  /** 输入框的 id（卡片和全屏各一个，「新对话」钮靠它把焦点放进去） */
  id: string;
  className?: string;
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
  useAttsWheel(atts, d.atts.length > 0);
  const hasContent = !!text.trim() || d.atts.length > 0;
  // 输入框空着、在生成时发送键是「中止」。不是这个标签页发的请求（别的标签页、任务到点触发的）时，输入区上面已经有「正在回复」那一行带「中止」（ReplyingBar），
  // 这里不再重复，发送键照常
  const stop = busy && !hasContent && !isBusyElsewhere(convId);
  const send = () => {
    if (!down && hasContent && !d.sending) void sendChat(convId, text);
  };
  const abort = () => void abortChat(convId);
  const uploading = d.atts.some((a) => a.state === 'uploading');
  return (
    <div
      className={'ci' + (className ? ' ' + className : '')}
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
      {d.note && (
        <div
          className="ci-warn"
          data-err={d.note.err ? '' : undefined}
          role="status"
          title={d.note.text}
        >
          {d.note.text}
        </div>
      )}
      <Composer
        ref={ta}
        id={id}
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
            <div className="ci-atts" ref={atts} data-native-wheel="">
              {d.atts.map((a) => (
                <span
                  className="ci-att"
                  data-bad={a.state === 'failed' ? '' : undefined}
                  key={a.id}
                  title={a.state === 'failed' ? `${a.name}：${a.error ?? '上传失败'}` : a.name}
                >
                  <Thumb part={{ blob: a.url, name: a.name }} w={56} h={56} />
                  {a.state === 'uploading' && (
                    <span className="ci-att-state" aria-label="上传中">
                      <Spinner />
                    </span>
                  )}
                  {a.state === 'failed' && (
                    <span className="ci-att-state" data-bad="" aria-label="上传失败">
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
          down
            ? '与核心服务的连接中断'
            : busy
              ? hasContent
                ? '生成中 · 发出的会排队 · Esc 中止'
                : '生成中 · Esc 中止'
              : 'Enter 发送 · Shift+Enter 换行 · 可以粘贴或拖入图片'
        }
        action={
          <Button
            variant={stop ? 'danger' : 'primary'}
            aria-disabled={down || d.sending}
            title={
              stop ? '中止生成（Esc）' : busy ? '发送：排在当前回复后面（Enter）' : '发送（Enter）'
            }
            onClick={() => {
              if (down || d.sending) return; // aria-disabled 的钮点了也不动，焦点不丢
              if (stop) abort();
              else send();
            }}
          >
            {d.sending ? (uploading ? '上传中' : '发送中') : stop ? '中止' : '发送'}
          </Button>
        }
      />
    </div>
  );
}
