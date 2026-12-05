import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { Button, Empty, IconButton, Notice, Row, Seg } from '@luoli/ui/controls';
import { Input, Textarea } from '@luoli/ui/forms';
import { IconEdit, IconTrash } from '@luoli/ui/icons';
import { ConfirmDialog } from '@luoli/ui/overlay';
import { useGlide } from '@luoli/ui/scroll';
import type { Memory, MemoryBackup } from '../../../server/types';
import { useLinkPhase } from '../../model/link';
import {
  addMemory,
  opKey,
  retryMemories,
  setAddDraft,
  setEditDraft,
  startEdit,
  stopEdit,
  updateMemory,
  useMemory,
  watchMemories,
} from '../../model/memory';
import type { MemoryList } from '../../model/memory';
import {
  OFF_NOTICE,
  backupNote,
  backupTitle,
  backupsLabel,
  byline,
  charsText,
  checkMemory,
  checkText,
  clearDescription,
  clearTitle,
  countText,
  currentOf,
  memoryOn,
  refText,
  sameContent,
} from '../../model/memory-rules';
import { useSettings } from '../../model/settings';
import { useAssistantName } from '../../model/who';
import { getDef, hueOf } from '../../state/desk';
import { clearRestoreErrors, emptyMemories, removeMemory, restoreBackup } from './memory-actions';

/* 记忆弹出框里的整套（ADR-0019）：头（分段选择「记忆」「最近的改动」、条数、「清空」）、能滚的列表、底部的新增，竖着排；样式在 styles/memory.css。
   - 数据和操作在 model/memory.ts：弹出框开着时取列表、洛璃改了以后跟着变；这里只管画和把按键交给它；
   - 一条：编号、内容、小字（谁写的、什么时候、改过的写谁什么时候更新）；鼠标移上去、键盘焦点在行里时右边出「修改」「删除」（触屏一直在）；
   - 修改：这一行变成多行输入框，回车保存、Shift+回车换行、Esc 放弃（只放弃这次修改，不关弹出框）；字数自己数（整理以后的码点数），超过上限不能保存、不截断输入；
     失焦不保存也不放弃；同时只改一条，换到别的条时这一条的草稿留着；
   - 开关关着（设置里的 LUOLI_MEMORY）时头下面一条提示，记忆照常能看、能改；连不上核心服务时顶上一条提示、按钮不能点，已有的内容留着；
   - 清空前的确认框、「撤销」的提示条在弹出框外面（确认框是模态的，提示条在页面底部），入口那边不把点它们当成点在弹出框外面（MemoryEntry.tsx）。 */

type Tab = 'memories' | 'backups';

/* ---------- 一条的修改 ---------- */
function RowEditor({ convId, m, down }: { convId: string; m: Memory; down: boolean }) {
  const draft = useMemory((s) => s.editDrafts[convId]?.[m.ref]);
  const maxChars = useMemory((s) => s.lists[convId]?.limits.maxChars) ?? 200;
  const failure = useMemory((s) => s.errors[opKey(convId, 'update', m.ref)]);
  const busy = useMemory((s) => !!s.busy[opKey(convId, 'update', m.ref)]);
  const text = draft ?? m.content;
  const live = checkMemory(text, maxChars);
  const bad = live ? checkText(live, maxChars) : null;
  const over = live?.code === 'too-long';
  /* 修改框开了、长高了：它整个要看得见 */
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => reveal(box.current), [text]);
  /* 修改框一关，焦点不能掉到页面上：放回这一行的「修改」按钮（保存要等接口，回来时修改框已经没了，所以列表先量好） */
  const quit = () => {
    const list = box.current?.closest<HTMLElement>('.mem-sc') ?? null;
    stopEdit(convId, m.ref, true);
    focusAction(list, m.ref, 'edit');
  };
  const save = async () => {
    // 连不上时回车也不悄悄什么都不做：数据层报「未保存：核心服务未响应」，写在修改框下面
    if (busy) return;
    if (sameContent(text, m)) return quit();
    const list = box.current?.closest<HTMLElement>('.mem-sc') ?? null;
    const res = await updateMemory(convId, m.ref, text);
    if (res?.ok) focusAction(list, m.ref, 'edit');
  };
  const problem = bad ?? failure ?? null;
  return (
    <div
      className="mem-edit"
      role="listitem"
      data-ref={m.ref}
      data-busy={busy ? '' : undefined}
      aria-busy={busy || undefined}
      ref={box}
    >
      <span className="mem-id">{refText(m.ref)}</span>
      <div className="mem-edit-main">
        <Textarea
          autoFocus
          minRows={2}
          maxRows={8}
          value={text}
          invalid={!!problem}
          readOnly={busy || down}
          aria-label={`修改 ${refText(m.ref)}`}
          onChange={(e) => setEditDraft(convId, m.ref, e.target.value)}
          onFocus={(e) => {
            const t = e.currentTarget;
            t.setSelectionRange(t.value.length, t.value.length);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void save();
            } else if (e.key === 'Escape') {
              e.stopPropagation();
              quit();
            }
          }}
        />
        <div className="mem-edit-foot">
          <span className="mem-err" role="alert">
            {problem}
          </span>
          <span className="mem-cnt" data-over={over ? '' : undefined}>
            {charsText(text, maxChars)}
          </span>
          <Button variant="ghost" size="xs" disabled={busy} onClick={quit}>
            放弃
          </Button>
          <Button
            variant="primary"
            size="xs"
            disabled={!!bad || busy || down}
            onClick={() => void save()}
          >
            保存
          </Button>
        </div>
      </div>
    </div>
  );
}

/** 让一个元素整个落在列表的可见范围里（列表是弹出框里的滚动区；不用 scrollIntoView，那会把外面的容器也带着滚）。下一帧再量，返回取消的函数 */
function reveal(el: HTMLElement | null): () => void {
  const id = requestAnimationFrame(() => {
    const sc = el?.closest<HTMLElement>('.mem-sc');
    if (!el || !sc) return;
    const r = el.getBoundingClientRect();
    const c = sc.getBoundingClientRect();
    const cs = getComputedStyle(sc);
    const top = c.top + (parseFloat(cs.paddingTop) || 0);
    const bot = c.bottom - (parseFloat(cs.paddingBottom) || 0);
    if (r.bottom > bot) sc.scrollTop += r.bottom - bot + 8;
    else if (r.top < top) sc.scrollTop -= top - r.top + 8;
  });
  return () => cancelAnimationFrame(id);
}

/** 修改框关掉、一条被删以后，焦点不能掉到页面上：放回这一行的按钮，行已经没了就放回列表（list 是列表那一层，要在关之前量好） */
function focusAction(list: HTMLElement | null, ref: string, which: 'edit' | 'delete') {
  focusSoon(() => {
    const row = list?.querySelector<HTMLElement>(`.mem-row[data-ref="${ref}"]`);
    const btn = row?.querySelector<HTMLElement>(`[data-act="${which}"]`);
    (btn ?? list)?.focus({ preventScroll: true });
  });
}

/** 焦点放回去要等两帧：修改框、被删的那一行一卸掉，Base UI 在下一帧自己把焦点收回弹出框本身，再晚一帧放才留得住 */
function focusSoon(fn: () => void) {
  requestAnimationFrame(() => requestAnimationFrame(fn));
}

/* ---------- 一条 ---------- */
function MemRow({ convId, m, down }: { convId: string; m: Memory; down: boolean }) {
  const assistant = useAssistantName();
  const busy = useMemory(
    (s) => !!s.busy[opKey(convId, 'delete', m.ref)] || !!s.busy[opKey(convId, 'update', m.ref)],
  );
  const failure = useMemory((s) => s.errors[opKey(convId, 'delete', m.ref)]);
  const off = busy || down;
  const note = useRef<HTMLSpanElement>(null);
  // 没删成：红字写在这一行下面，要看得见
  useEffect(() => (failure ? reveal(note.current) : undefined), [failure]);
  return (
    <Row
      wrap
      role="listitem"
      className="mem-row"
      data-ref={m.ref}
      data-busy={busy ? '' : undefined}
      aria-busy={busy || undefined}
      lead={<span className="mem-id">{refText(m.ref)}</span>}
      title={m.content}
      sub={byline(m, assistant)}
    >
      <span className="mem-acts">
        <IconButton
          data-act="edit"
          aria-label={`修改 ${refText(m.ref)}`}
          title="修改"
          disabled={off}
          onClick={() => startEdit(convId, m.ref, m.content)}
        >
          <IconEdit />
        </IconButton>
        <IconButton
          data-act="delete"
          aria-label={`删除 ${refText(m.ref)}`}
          title="删除"
          disabled={off}
          onClick={(e) => {
            const btn = e.currentTarget;
            const list = btn.closest<HTMLElement>('.mem-sc');
            // 删掉了：这一行没了，焦点放回列表；没删成：这一行还在，焦点放回按钮
            void removeMemory(convId, m.ref).then((gone) =>
              focusSoon(() => (gone ? list : btn)?.focus({ preventScroll: true })),
            );
          }}
        >
          <IconTrash />
        </IconButton>
      </span>
      {failure && (
        <span className="mem-row-err ll-row-full" role="alert" ref={note}>
          {failure}
        </span>
      )}
    </Row>
  );
}

/* ---------- 最近的改动里的一条 ---------- */
function BackupRow({
  convId,
  b,
  memories,
  down,
}: {
  convId: string;
  b: MemoryBackup;
  memories: readonly Memory[];
  down: boolean;
}) {
  const busy = useMemory((s) => !!s.busy[opKey(convId, 'restore', b.id)]);
  const failure = useMemory((s) => s.errors[opKey(convId, 'restore', b.id)]);
  const current = currentOf(b, memories);
  const note = useRef<HTMLSpanElement>(null);
  useEffect(() => (failure ? reveal(note.current) : undefined), [failure]);
  return (
    <Row
      wrap
      role="listitem"
      className="mem-row mem-bk"
      data-backup={b.id}
      data-busy={busy ? '' : undefined}
      aria-busy={busy || undefined}
      lead={<span className="mem-id">{refText(b.memory.ref)}</span>}
      title={b.memory.content}
      sub={
        <>
          <span>{backupTitle(b)}</span>
          {current && <span className="mem-bk-now">{current}</span>}
        </>
      }
      side={
        <Button
          size="xs"
          disabled={busy || down}
          aria-label={`恢复 ${refText(b.memory.ref)}`}
          onClick={() => void restoreBackup(convId, b.id)}
        >
          恢复
        </Button>
      }
    >
      {failure && (
        <span className="mem-row-err ll-row-full" role="alert" ref={note}>
          {failure}
        </span>
      )}
    </Row>
  );
}

/* ---------- 列表（它自己就是滚动区） ---------- */
function Rows({
  convId,
  list,
  tab,
  down,
  scroller,
}: {
  convId: string;
  list: MemoryList;
  tab: Tab;
  down: boolean;
  scroller: RefObject<HTMLDivElement | null>;
}) {
  const g = useGlide('.mem-row');
  const editing = useMemory((s) => s.editing[convId]);
  const isMem = tab === 'memories';
  const empty = isMem ? !list.memories.length : !list.backups.length;
  // 切「记忆」「最近的改动」：列表回到顶上，不带着上一页的滚动位置
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [tab, scroller]);
  return (
    <div
      className="mem-sc"
      tabIndex={-1}
      ref={(node) => {
        scroller.current = node;
        g.list.current = node;
      }}
    >
      <i className="ll-glide" ref={g.glide} aria-hidden="true" />
      {empty && <Empty title={isMem ? '尚无记忆' : '尚无改动'} />}
      {!empty && (
        <div className="mem-list" role="list" aria-label={isMem ? '记忆' : '最近的改动'}>
          {isMem &&
            list.memories.map((m) =>
              editing === m.ref ? (
                <RowEditor key={m.ref} convId={convId} m={m} down={down} />
              ) : (
                <MemRow key={m.ref} convId={convId} m={m} down={down} />
              ),
            )}
          {!isMem &&
            list.backups.map((b) => (
              <BackupRow key={b.id} convId={convId} b={b} memories={list.memories} down={down} />
            ))}
        </div>
      )}
    </div>
  );
}

/* ---------- 底部：手写一条新的 ---------- */
function Add({
  convId,
  list,
  down,
  onAdded,
}: {
  convId: string;
  list: MemoryList;
  down: boolean;
  onAdded: () => void;
}) {
  const text = useMemory((s) => s.addDrafts[convId]) ?? '';
  const failure = useMemory((s) => s.errors[opKey(convId, 'add')]);
  const busy = useMemory((s) => !!s.busy[opKey(convId, 'add')]);
  const input = useRef<HTMLInputElement>(null);
  const { perConversation, maxChars } = list.limits;
  const full = list.memories.length >= perConversation;
  const live = text.trim() ? checkMemory(text, maxChars) : null;
  const bad = live ? checkText(live, maxChars) : null;
  const can = !full && !!text.trim() && !bad && !busy;
  const submit = async () => {
    // 连不上时回车也不悄悄什么都不做：数据层报「未保存：核心服务未响应」，写在输入框下面（按钮在连不上时不能点）
    if (!can) return;
    const res = await addMemory(convId, text);
    if (res?.ok) {
      onAdded();
      input.current?.focus({ preventScroll: true });
    }
  };
  const problem = bad ?? failure ?? null;
  return (
    <div className="mem-add">
      <div className="mem-add-row">
        <Input
          ref={input}
          value={text}
          onValueChange={(v) => setAddDraft(convId, v)}
          disabled={full}
          readOnly={busy}
          invalid={!!problem}
          placeholder={full ? '此会话的记忆已达上限' : '手写一条新的记忆'}
          aria-label="新增记忆"
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void submit();
            }
          }}
        />
        <Button variant="primary" size="lg" disabled={!can || down} onClick={() => void submit()}>
          新增
        </Button>
      </div>
      {problem && (
        <div className="mem-err" role="alert">
          {problem}
        </div>
      )}
    </div>
  );
}

/* ---------- 弹出框里的整套 ---------- */
/** 会话部件此刻的光的颜色（桌面上的卡片、全屏都一样，和核心服务的连接断了时是灰蓝，和别的光面一致）；部件还没注册时不给，用库的默认。
    组件跟着连接的状态重画（useLinkPhase），断开、恢复时这里重新取 */
function sessionsHue(): string | undefined {
  const def = getDef('sessions');
  return def ? hueOf(def) : undefined;
}

export function MemoryPanel({ convId, ask }: { convId: string; ask: RefObject<boolean> }) {
  const list = useMemory((s) => s.lists[convId]);
  const settings = useSettings();
  const down = useLinkPhase() === 'down';
  const assistant = useAssistantName();
  const [tab, setTab] = useState<Tab>('memories');
  const [asking, setAsking] = useState(false);
  const scroller = useRef<HTMLDivElement | null>(null);
  const count = list?.memories.length ?? 0;
  const lastCount = useRef(0);
  if (asking) lastCount.current = count;
  useEffect(() => watchMemories(convId), [convId]);
  /* 离开「最近的改动」（切回去、弹出框关了）把没成功的恢复的原因清掉 */
  const backupIds = useRef<number[]>([]);
  backupIds.current = list?.backups.map((b) => b.id) ?? [];
  useEffect(() => () => clearRestoreErrors(convId, backupIds.current), [convId, tab]);
  const ready = list?.load === 'ready';
  const on = memoryOn(settings.items.LUOLI_MEMORY);
  const closeAsk = () => {
    setAsking(false);
    // 确认框关掉前后还有几个事件在路上（焦点回来、点击落地）：晚一点再放开，免得弹出框被它们关掉
    setTimeout(() => {
      ask.current = false;
    }, 250);
  };
  const body = ready ? (
    <Rows convId={convId} list={list} tab={tab} down={down} scroller={scroller} />
  ) : list?.load === 'error' && !down ? (
    <div className="mem-sc">
      <Empty
        title="记忆读取失败"
        action={
          <Button size="sm" onClick={() => retryMemories(convId)}>
            重试
          </Button>
        }
      >
        {list.error && <div>{list.error}</div>}
      </Empty>
    </div>
  ) : (
    <div className="mem-sc">{!down && <Empty title="加载中…" />}</div>
  );
  return (
    <div className="mem-flow">
      <div className="mem-head">
        <Seg<Tab>
          label="记忆"
          value={tab}
          onPick={setTab}
          items={[
            ['memories', '记忆'],
            ['backups', backupsLabel(list?.backups.length ?? 0)],
          ]}
        />
        {ready && tab === 'memories' && (
          <>
            <span className="mem-count">{countText(count, list.limits.perConversation)}</span>
            <Button
              variant="ghost"
              size="xs"
              className="mem-clear"
              disabled={!count || down}
              onClick={() => {
                ask.current = true;
                setAsking(true);
              }}
            >
              清空
            </Button>
          </>
        )}
      </div>
      {!on && (
        <Notice role="status" className="mem-note">
          {OFF_NOTICE}
        </Notice>
      )}
      {down && (
        <Notice tone="danger" role="status" className="mem-note">
          与核心服务的连接中断
        </Notice>
      )}
      {body}
      {ready && tab === 'memories' && (
        <Add
          key={convId}
          convId={convId}
          list={list}
          down={down}
          onAdded={() =>
            requestAnimationFrame(() =>
              scroller.current?.scrollTo({
                top: scroller.current.scrollHeight,
                behavior: 'smooth',
              }),
            )
          }
        />
      )}
      {ready && tab === 'backups' && (
        <p className="mem-foot">{backupNote(list.limits.backupDays, assistant)}</p>
      )}
      {/* 确认框的窗体自己定了光的颜色，不继承会话窗口的（它的 Portal 还落在会话卡片的 DOM 里）：光的颜色取会话部件的颜色，由这里交给它 */}
      <ConfirmDialog
        hue={sessionsHue()}
        open={asking}
        onOpenChange={(o) => {
          if (!o) closeAsk();
        }}
        title={clearTitle}
        description={clearDescription(lastCount.current)}
        confirmLabel="清空"
        cancelLabel="返回"
        tone="danger"
        onConfirm={() => void emptyMemories(convId)}
      />
    </div>
  );
}
