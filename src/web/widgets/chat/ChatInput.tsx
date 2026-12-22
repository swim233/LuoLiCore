import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button, Spinner } from '@luoli/ui/controls';
import { Composer } from '@luoli/ui/forms';
import { Thumb } from '../../components/Thumb';
import { useLinkPhase } from '../../model/link';
import { useBusRev } from '../../model/rev';
import { useAssistantName } from '../../model/who';
import {
  abortChat,
  addFiles,
  creatingReq,
  isBusy,
  isBusyElsewhere,
  removeAtt,
  sendChat,
} from './chatCore';
import { draftChanged, draftKey, draftOf, endComposition } from './chatState';
import { startComposing } from './composing';
import { useAttsWheel } from './useAttsWheel';

/* 网页会话（和新对话）的输入区：全屏「会话」（sessions/Sessions.tsx，主栏最下面）和桌面上的「会话」卡片（sessions/SessionsCard.tsx，右边最下面）用同一个，样式在 styles/chat.css（.ci-*）。
   组件库的输入区（Composer）：多行的框、提示行、「发送」；回复中提示换成「生成中 · Esc 中止」、钮换成危险的「中止」。
   - Enter 发送、Shift+Enter 换行（输入法组词中不发送）；粘贴或拖入图片（最多 10 张、每张不超过 20 MB），图排在框和提示行之间；
   - 生成中也能发（服务把它排队，当前回复结束后再回复一次）；生成中按 Esc 或点「中止」中止并取消排队的回复；
   - 发出去的是按下发送那一刻的文字和图片，之后加的、改的留在框里；没发成时原来的放回来，接在现在的前面；
   - 例外：新对话的第一句核心服务还没收下时不能再发（框里有内容时钮写「发送中」、点不了），收下后框里的内容带到新会话；
   - 连不上核心服务时不能发：钮变淡（aria-disabled，点了、回车都不发，焦点不丢），提示行写「与核心服务的连接中断」，已经打的字和图留着（连上以后接着发）；
   - 发出以后，时间线里不会同帧多出新条目的（这个标签页已经有请求在等回复：「正在回复」画着或不画；别处在回复，输入框上面那一行也跟着没了），或带图片发出时，文字框、图片那一行、「正在回复…」那一行的高度先留着，等发出的消息进了时间线再缩（见 chatCore 的 holdInput）；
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
  // 新对话的第一句还没得到回应：框里的内容这时发不出去
  const waiting = convId === null && !!creatingReq() && hasContent;
  const blocked = down || d.sending || waiting;
  /* 发出以后到新消息进时间线之前，文字框和图片那一行留着发出前的高度（见 chatCore 的 holdInput）：每次提交后记一下，发出时再量一次。
     量排版的高度：文字框用 Composer 写进 style 的那个值，图片那一行用 offsetHeight，都不受形变期间窗口带的 transform 缩放影响 */
  const taH = useRef(0);
  const attsH = useRef(0);
  const barH = useRef(0);
  const root = useRef<HTMLDivElement>(null);
  const measure = () => {
    const t = ta.current;
    taH.current = t ? parseFloat(t.style.height) || t.offsetHeight : 0;
    attsH.current = atts.current?.parentElement?.offsetHeight ?? 0;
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
  return (
    <div
      ref={root}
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
      {d.hold && barH.current > 0 && !isBusyElsewhere(convId) && (
        <div aria-hidden style={{ height: barH.current }} />
      )}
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
                  <Thumb src={a.url} name={a.name} size={56} />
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
          ) : d.hold && attsH.current > 0 ? (
            <div aria-hidden style={{ height: attsH.current }} />
          ) : undefined
        }
        hint={
          down
            ? '与核心服务的连接中断'
            : busy
              ? hasContent && !waiting
                ? '生成中 · 发出的会排队 · Esc 中止'
                : '生成中 · Esc 中止'
              : 'Enter 发送 · Shift+Enter 换行 · 可粘贴或拖入图片'
        }
        action={
          <Button
            variant={stop ? 'danger' : 'primary'}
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
              // aria-disabled 的钮点了也不动，焦点不丢
              if (down || d.sending) return;
              if (stop) abort();
              else send();
            }}
          >
            {d.sending && uploading
              ? '上传中'
              : d.sending || waiting
                ? '发送中'
                : stop
                  ? '中止'
                  : '发送'}
          </Button>
        }
      />
    </div>
  );
}
