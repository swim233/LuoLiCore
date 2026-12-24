import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button, Empty, IconButton, Notice, Row, RowList, Seg } from '@luoli/ui/controls';
import { Input, Textarea } from '@luoli/ui/forms';
import { IconChevronRight, IconEdit, IconTrash } from '@luoli/ui/icons';
import { ConfirmDialog } from '@luoli/ui/overlay';
import type { Memory, MemoryBackup } from '../../../server/types';
import { focusWhenShown } from '../../components/focus-when-shown';
import { KindTag } from '../../components/ConvName';
import { Unbroken } from '../../components/Unbroken';
import { escHooks } from '../../lib/dev-slot';
import { convNameOf } from '../../model/conv-kind';
import { db } from '../../model/db';
import { useLinkPhase } from '../../model/link';
import {
  addMemory,
  listKey,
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
  DEFAULT_LIMITS,
  MERGE_LABEL,
  MERGING_LABEL,
  OFF_NOTICE,
  OUTDATED_NOTICE,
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
  editorOf,
  fullText,
  groupUpdatedText,
  labelOf,
  maxCharsOf,
  memoryOn,
  refText,
  sameContent,
  sharedClearDescription,
  sharedClearTitle,
} from '../../model/memory-rules';
import { useSharing, watchSharing } from '../../model/memory-sharing';
import { placesText } from '../../model/memory-sharing-rules';
import { useSettings } from '../../model/settings';
import { openDetail, viewGroup } from '../../model/settings-nav';
import { openFull } from '../../state/actions';
import { pickConv } from '../sessions/sessionsState';
import { pickTab } from './related-state';
import { useAssistantName } from '../../model/who';
import { GHOST_MS, addGhost, dropGhost, placeGhosts, pruneGhosts } from './ghost-rules';
import type { Ghost } from './ghost-rules';
import { revealBy } from './related-rules';
import {
  clearRestoreErrors,
  emptyMemories,
  mergeNow,
  removeMemory,
  restoreBackup,
} from './memory-actions';

/* 右栏「记忆」页的整套（ADR-0019）：条数和「合并往事」「清空」、分段选择（「记忆」「最近的改动」）、能滚的列表、底部的新增，竖着排；样式在 styles/related.css。
   - 数据和操作在 model/memory.ts：这一页开着时取列表、洛璃改了以后跟着变；这里只管画和把按键交给它；
   - 一条（库的 Row）：编号、内容、小字（谁写的、什么时候、改过的写谁什么时候更新）；右边「修改」「删除」两个淡淡的图标钮一直在；
   - 往事（合并成的较早事件的概要，每个会话至多一条）排在列表最上面，样子同别的条，编号的位置写「往事」，修改、删除、撤销都一样，字数上限另算；「清空」连它一起清；
   - 修改：这一行变成多行输入框，回车保存、Shift+回车换行、Esc 放弃（只放弃这次修改）；字数自己数（整理以后的码点数），超过上限不能保存、不截断输入；
     失焦不保存也不放弃；同时只改一条，换到别的条时这一条改过字的草稿留着；改过字而那一条在别处变了，框下面提醒，「保存」照常能点；
   - 删除：马上删（提示条带「撤销」）；这一行变成同样高的一行淡淡的「已删除 #编号」，留到鼠标移开它或过了 4 秒（ghost-rules.ts），连着删几条手不用挪；
   - 开关关着（设置里的 LUOLI_MEMORY）时顶上一条提示，记忆照常能看、能改；连不上核心服务时按钮不能点，已有的内容留着（连接的状态顶栏说过了，这里不再写）；
   - 「合并往事」：点了发请求，核心服务马上回「已开始」，之后按钮写「合并中…」（以核心服务说的「正在合并」为准，含定时的合并；按会话记着，关掉再开还在），
     结果由 merge_end 事件告知，本页点的那一次才有底部的提示条；列表靠洛璃服务推的 memory 事件刷新；
   - 清空前的确认框、「撤销」的提示条在页面之上（确认框是模态的，提示条在页面底部）。 */

type View = 'memories' | 'backups';

const LIST = '.rl-scroll';

/** 让一个元素整个落在列表的可见范围里（列表是这一页里的滚动区；不用 scrollIntoView，那会把外面的容器也带着滚）。下一帧再量，返回取消的函数。
    onlyInView：它整个在可见范围外面时不滚 */
function reveal(el: HTMLElement | null, onlyInView = false): () => void {
  const id = requestAnimationFrame(() => {
    const sc = el?.closest<HTMLElement>(LIST);
    if (!el || !sc) return;
    const cs = getComputedStyle(sc);
    const pad = {
      top: parseFloat(cs.paddingTop) || 0,
      bottom: parseFloat(cs.paddingBottom) || 0,
    };
    const by = revealBy(el.getBoundingClientRect(), sc.getBoundingClientRect(), pad, onlyInView);
    if (by) sc.scrollTop += by;
  });
  return () => cancelAnimationFrame(id);
}

/** 修改框关掉、一条被删以后，焦点不能掉到页面上：放回这一行的按钮，行已经没了就放回列表（list 是列表那一层，要在关之前量好） */
function focusAction(list: HTMLElement | null, ref: string, which: 'edit' | 'delete') {
  requestAnimationFrame(() => {
    const row = list?.querySelector<HTMLElement>(`[data-ref="${ref}"]`);
    const btn = row?.querySelector<HTMLElement>(`[data-act="${which}"]`);
    (btn ?? list)?.focus({ preventScroll: true });
  });
}

/* 编号的位置：普通的写编号（等宽小字），往事写「往事」（两个汉字用界面的字体，等宽字体里它们之间会空出一截） */
function Id({ m }: { m: Pick<Memory, 'ref' | 'digest'> }) {
  return (
    <span className="rl-id" data-digest={m.digest ? '' : undefined}>
      {labelOf(m)}
    </span>
  );
}

/* ---------- 一条的修改 ---------- */
function RowEditor({ convId, m, down }: { convId: string; m: Memory; down: boolean }) {
  const draft = useMemory((s) => s.editDrafts[convId]?.[m.ref]);
  const maxChars = useMemory((s) =>
    maxCharsOf(m, s.lists[listKey(s, convId)]?.limits ?? DEFAULT_LIMITS),
  );
  const failure = useMemory((s) => s.errors[opKey(convId, 'update', m.ref)]);
  const busy = useMemory((s) => !!s.busy[opKey(convId, 'update', m.ref)]);
  const { text, outdated } = editorOf(draft, m);
  const live = checkMemory(text, maxChars);
  const bad = live ? checkText(live, maxChars) : null;
  const over = live?.code === 'too-long';
  /* 修改框开了、打字长高了：它整个要看得见。框里的字换了、提醒出没了也可能是别处的改动引起的：人翻去别处看、
     修改框整个不在眼前时，不把列表拉回来（焦点这时还在框里，不能照焦点判断）。本人打字的那一次在 onChange 里露出来 */
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => reveal(box.current), []);
  useEffect(() => reveal(box.current, true), [text, outdated]);
  /* 修改框一关，焦点不能掉到页面上：放回这一行的「修改」按钮（保存要等接口，回来时修改框已经没了，所以列表先量好） */
  const quit = () => {
    const list = box.current?.closest<HTMLElement>(LIST) ?? null;
    stopEdit(convId, m.ref, true);
    focusAction(list, m.ref, 'edit');
  };
  const save = async () => {
    // 连不上时回车也不悄悄什么都不做：数据层报「未保存：核心服务未响应」，写在修改框下面
    if (busy) return;
    if (sameContent(text, m)) return quit();
    const list = box.current?.closest<HTMLElement>(LIST) ?? null;
    const res = await updateMemory(convId, m.ref, text);
    if (res?.ok) focusAction(list, m.ref, 'edit');
  };
  const problem = bad ?? failure ?? null;
  return (
    <div
      className="rl-edit"
      role="listitem"
      data-ref={m.ref}
      data-busy={busy ? '' : undefined}
      aria-busy={busy || undefined}
      ref={box}
    >
      <Id m={m} />
      <div className="rl-edit-main">
        <Textarea
          autoFocus
          minRows={2}
          maxRows={8}
          value={text}
          invalid={!!problem}
          readOnly={busy || down}
          aria-label={`修改 ${labelOf(m)}`}
          onChange={(e) => {
            setEditDraft(convId, m.ref, e.target.value);
            // 下一帧才量，那时框已经照新的字长好了
            reveal(box.current);
          }}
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
        <div className="rl-edit-foot">
          <span className="rl-err" role="alert">
            {problem}
          </span>
          <span className="rl-cnt" data-over={over ? '' : undefined}>
            {charsText(text, maxChars)}
          </span>
          <Button variant="ghost" disabled={busy} onClick={quit}>
            放弃
          </Button>
          <Button
            variant="primary"
            disabled={!!bad || busy}
            aria-disabled={down || undefined}
            onClick={() => {
              if (!down) void save();
            }}
          >
            保存
          </Button>
        </div>
        {outdated && (
          <div className="rl-err" role="alert">
            {OUTDATED_NOTICE}
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------- 小字后面接在哪个会话里新增的 ---------- */
function Origin({ text, origin, convId }: { text: string; origin: string; convId: string }) {
  if (origin === convId) return <>{`${text} · 此会话`}</>;
  const conv = db.conv(origin);
  if (!conv) return <>{text}</>;
  const name = convNameOf(conv.title, conv.kind);
  return (
    <span className="ms-sub">
      <span className="ms-by">{text} ·</span>
      <span className="ms-from">
        <KindTag kind={conv.kind} title={conv.title} />
        <span className="ms-name" title={name}>
          {name}
        </span>
      </span>
    </span>
  );
}

/* ---------- 一条 ---------- */
function MemRow({
  convId,
  m,
  down,
  onDelete,
}: {
  convId: string;
  m: Memory;
  down: boolean;
  onDelete: (m: Memory, row: HTMLElement) => void;
}) {
  const assistant = useAssistantName();
  /* 合并后的那份里，每条写明在哪个会话里新增的（往事不写） */
  const shared = useMemory((s) => !!s.shared[convId]);
  const busy = useMemory(
    (s) => !!s.busy[opKey(convId, 'delete', m.ref)] || !!s.busy[opKey(convId, 'update', m.ref)],
  );
  const failure = useMemory((s) => s.errors[opKey(convId, 'delete', m.ref)]);
  const note = useRef<HTMLSpanElement>(null);
  // 没删成：红字写在这一行下面，要看得见
  useEffect(() => (failure ? reveal(note.current) : undefined), [failure]);
  return (
    <Row
      wrap
      role="listitem"
      className="rl-row"
      data-ref={m.ref}
      data-busy={busy ? '' : undefined}
      aria-busy={busy || undefined}
      lead={<Id m={m} />}
      title={m.content}
      sub={
        shared && !m.digest && m.origin ? (
          <Origin text={byline(m, assistant)} origin={m.origin} convId={convId} />
        ) : (
          byline(m, assistant)
        )
      }
      actions={
        <>
          <IconButton
            size="sm"
            data-act="edit"
            aria-label={`修改 ${labelOf(m)}`}
            title="修改"
            disabled={busy}
            aria-disabled={down || undefined}
            onClick={() => {
              if (!down) startEdit(convId, m.ref, m.content);
            }}
          >
            <IconEdit />
          </IconButton>
          <IconButton
            size="sm"
            edge="end"
            data-act="delete"
            aria-label={`删除 ${labelOf(m)}`}
            title="删除"
            disabled={busy}
            aria-disabled={down || undefined}
            onClick={(e) => {
              if (!down) onDelete(m, e.currentTarget.closest<HTMLElement>('.ll-row')!);
            }}
          >
            <IconTrash />
          </IconButton>
        </>
      }
    >
      {failure && (
        <span className="rl-row-err ll-row-full" role="alert" ref={note}>
          {failure}
        </span>
      )}
    </Row>
  );
}

/* ---------- 来自群聊 ---------- */
/** 「在群聊中查看」：换到那个群的会话、右栏停在「记忆」，焦点落到它那一页能聚焦的第一处 */
function goGroup(id: string) {
  pickConv(id);
  pickTab('sessions', 'memory');
  openFull('sessions', { convId: id });
  focusWhenShown(() => {
    const page = document.querySelector(`.rl-page[data-memory-of="${CSS.escape(id)}"]`);
    // 列表读出来以前页面上还没有顶上的按钮
    if (!page?.querySelector('.rl-top button, .ll-empty button')) return null;
    return page.querySelector<HTMLElement>(
      'button:not(:disabled), input:not(:disabled), [tabindex="0"]',
    );
  });
}

/* 群名和内容是别人写的，只当普通文字画 */
function FromGroups({ groups }: { groups: MemoryList['groups'] }) {
  return (
    <div className="ms-groups">
      <h3 className="ms-groups-h">来自群聊</h3>
      <RowList role="list" aria-label="来自群聊">
        {groups.map((g, i) => (
          <Row
            wrap
            key={`${i}-${g.conversationId}`}
            role="listitem"
            className="rl-row"
            lead={<span className="rl-id" />}
            title={g.content}
            sub={
              <span className="ms-sub">
                <span className="ms-from">
                  <KindTag kind="group" title={g.title} />
                  <span className="ms-name" title={g.title}>
                    {g.title}
                  </span>
                </span>
                <span className="ms-by">· {groupUpdatedText(g.updatedAt)}</span>
              </span>
            }
            actions={
              <IconButton
                size="sm"
                edge="end"
                aria-label="在群聊中查看"
                title="在群聊中查看"
                onClick={() => goGroup(g.conversationId)}
              >
                <IconChevronRight />
              </IconButton>
            }
          />
        ))}
      </RowList>
    </div>
  );
}

/* ---------- 删掉的占位 ---------- */
function GhostRow({ ghost, onLeave }: { ghost: Ghost; onLeave: () => void }) {
  return (
    <div
      className="rl-ghost"
      role="listitem"
      style={{ height: ghost.height }}
      onPointerLeave={onLeave}
    >
      <span>{ghost.digest ? '已删除往事' : `已删除 ${refText(ghost.ref)}`}</span>
    </div>
  );
}

/* ---------- 最近的改动里的一条 ---------- */
function BackupRow({
  convId,
  b,
  memories,
  digest,
  down,
}: {
  convId: string;
  b: MemoryBackup;
  memories: readonly Memory[];
  digest: Memory | undefined;
  down: boolean;
}) {
  const busy = useMemory((s) => !!s.busy[opKey(convId, 'restore', b.id)]);
  const failure = useMemory((s) => s.errors[opKey(convId, 'restore', b.id)]);
  const current = currentOf(b, memories, digest);
  const note = useRef<HTMLSpanElement>(null);
  useEffect(() => (failure ? reveal(note.current) : undefined), [failure]);
  return (
    <Row
      wrap
      role="listitem"
      className="rl-row rl-bk"
      data-backup={b.id}
      data-busy={busy ? '' : undefined}
      aria-busy={busy || undefined}
      lead={<Id m={b.memory} />}
      title={b.memory.content}
      sub={
        <>
          <span>{backupTitle(b)}</span>
          {current && <span className="rl-bk-now">{current}</span>}
        </>
      }
      side={
        <Button
          size="sm"
          disabled={busy}
          aria-disabled={down || undefined}
          aria-label={`恢复 ${labelOf(b.memory)}`}
          onClick={() => {
            if (!down) void restoreBackup(convId, b.id);
          }}
        >
          恢复
        </Button>
      }
    >
      {failure && (
        <span className="rl-row-err ll-row-full" role="alert" ref={note}>
          {failure}
        </span>
      )}
    </Row>
  );
}

/** 删掉的占位：删的时候先记下（接口没回来，行还在，不画），回来了才画；留 GHOST_MS 毫秒，鼠标移开也收 */
function useGhosts(refs: readonly string[]) {
  const [ghosts, setGhosts] = useState<Ghost[]>([]);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const t = timers.current;
    return () => t.forEach((id) => clearTimeout(id));
  }, []);
  // 删掉又撤销、这一条回来了：占位没用了
  const key = refs.join(',');
  useEffect(() => {
    setGhosts((g) => {
      const next = pruneGhosts(g, key ? key.split(',') : []);
      return next.length === g.length ? g : next;
    });
  }, [key]);
  const drop = (ref: string) => {
    clearTimeout(timers.current.get(ref));
    timers.current.delete(ref);
    setGhosts((g) => dropGhost(g, ref));
  };
  return {
    ghosts,
    hold: (ghost: Ghost) => setGhosts((g) => addGhost(g, ghost)),
    done: (ref: string) => {
      setGhosts((g) => g.map((x) => (x.ref === ref ? { ...x, done: true } : x)));
      timers.current.set(
        ref,
        setTimeout(() => drop(ref), GHOST_MS),
      );
    },
    drop,
  };
}

/* ---------- 列表（它自己就是滚动区） ---------- */
function Rows({
  convId,
  list,
  view,
  down,
  scroller,
}: {
  convId: string;
  list: MemoryList;
  view: View;
  down: boolean;
  scroller: React.RefObject<HTMLDivElement | null>;
}) {
  const editing = useMemory((s) => s.editing[convId]);
  const isMem = view === 'memories';
  // 往事排在最上面，同普通的一条一样可以删、留占位
  const all = list.digest ? [list.digest, ...list.memories] : list.memories;
  const ghosts = useGhosts(all.map((m) => m.ref));
  const slots = placeGhosts(all, ghosts.ghosts);
  // 删掉的占位还在时不算空（它们收掉以后才出「尚无记忆」）
  const empty = isMem ? slots.length === 0 : !list.backups.length;
  // 切「记忆」「最近的改动」：列表回到顶上，不带着上一页的滚动位置
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [view, scroller]);
  const onDelete = (m: Memory, row: HTMLElement) => {
    const at = slots.findIndex((s) => s.kind === 'item' && s.item.ref === m.ref);
    const prev = slots[at - 1];
    const after = prev ? (prev.kind === 'item' ? prev.item.ref : prev.ghost.ref) : null;
    ghosts.hold({
      ref: m.ref,
      ...(m.digest ? { digest: true as const } : {}),
      after,
      height: row.getBoundingClientRect().height,
      done: false,
    });
    // 删掉了：这一行换成占位，焦点放回列表；没删成：这一行还在，焦点放回按钮
    const btn = row.querySelector<HTMLElement>('[data-act="delete"]');
    void removeMemory(convId, m.ref, !!m.digest).then((gone) => {
      if (gone) ghosts.done(m.ref);
      else ghosts.drop(m.ref);
      requestAnimationFrame(() => (gone ? scroller.current : btn)?.focus({ preventScroll: true }));
    });
  };
  return (
    <div className="ll-col-scroll rl-scroll" tabIndex={-1} ref={scroller}>
      {empty && <Empty title={isMem ? '尚无记忆' : '尚无改动'} />}
      {!empty && (
        <RowList role="list" aria-label={isMem ? '记忆' : '最近的改动'}>
          {isMem &&
            slots.map((s) =>
              s.kind === 'ghost' ? (
                <GhostRow
                  key={'g-' + s.ghost.ref}
                  ghost={s.ghost}
                  onLeave={() => ghosts.drop(s.ghost.ref)}
                />
              ) : editing === s.item.ref ? (
                <RowEditor key={s.item.ref} convId={convId} m={s.item} down={down} />
              ) : (
                <MemRow
                  key={s.item.ref}
                  convId={convId}
                  m={s.item}
                  down={down}
                  onDelete={onDelete}
                />
              ),
            )}
          {!isMem &&
            list.backups.map((b) => (
              <BackupRow
                key={b.id}
                convId={convId}
                b={b}
                memories={list.memories}
                digest={list.digest}
                down={down}
              />
            ))}
        </RowList>
      )}
      {isMem && list.groups.length > 0 && <FromGroups groups={list.groups} />}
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
    <div className="rl-add">
      <div className="rl-add-row">
        <Input
          ref={input}
          value={text}
          onValueChange={(v) => setAddDraft(convId, v)}
          disabled={full}
          readOnly={busy}
          invalid={!!problem}
          placeholder={full ? fullText(list.limits) : '手写一条新的记忆'}
          aria-label="新增记忆"
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void submit();
            }
          }}
        />
        <Button
          variant="primary"
          size="lg"
          disabled={!can}
          aria-disabled={down || undefined}
          onClick={() => {
            if (!down) void submit();
          }}
        >
          新增
        </Button>
      </div>
      {problem && (
        <div className="rl-err" role="alert">
          {problem}
        </div>
      )}
    </div>
  );
}

/** 「前往设置」：设置 → 工具与服务 → 记忆 */
function goSharing() {
  viewGroup('tools');
  openDetail({ t: 'tool', id: 'memory' });
  openFull('settings');
  // 落到「合并」一节的钮上；钮不能点或没有时落到这一栏能聚焦的第一处。状态取到以前两样都还没有
  focusWhenShown(() => {
    const section = document.querySelector('.ms-root');
    if (!section?.querySelector('.set-rows, .ms-failed')) return null;
    const usable = 'button:not(:disabled), input:not(:disabled), [tabindex="0"]';
    return (
      section.querySelector<HTMLElement>('.set-rows button:not(:disabled)') ??
      section.closest('[aria-label="详情"]')?.querySelector<HTMLElement>(usable)
    );
  });
}

/* ---------- 这一页 ---------- */
export function MemoryTab({ convId, hue }: { convId: string; hue?: string }) {
  const key = useMemory((s) => listKey(s, convId));
  const list = useMemory((s) => s.lists[key]);
  const editing = useMemory((s) => s.editing[convId]);
  const sharingStatus = useSharing((s) => s.status);
  const settings = useSettings();
  const down = useLinkPhase() === 'down';
  const assistant = useAssistantName();
  const [view, setView] = useState<View>('memories');
  const [asking, setAsking] = useState(false);
  const scroller = useRef<HTMLDivElement | null>(null);
  const count = list?.memories.length ?? 0;
  const hasDigest = !!list?.digest;
  // 在合并：核心服务说的（含定时的合并），或者本页的请求在路上
  const merging = useMemory(
    (s) => !!s.merging[listKey(s, convId)] || !!s.busy[opKey(convId, 'merge')],
  );
  const shared = !!list?.limits.shared;
  const withPrivate = !!sharingStatus?.owner?.joined;
  /* 主用户自己的会话（网页、CLI、所有者的私聊）还没合并时提示一句 */
  const conv = db.conv(convId);
  const mainUser =
    !!sharingStatus &&
    !!conv &&
    (conv.kind === 'web' ||
      conv.kind === 'cli' ||
      (conv.kind === 'private' && conv.platformConversationId === sharingStatus.owner?.userId));
  /* 确认框里的话按问的那一刻的样子写（框收起的动画里别跟着变） */
  const lastAsk = useRef({ count: 0, digest: false, shared: false, withPrivate: false });
  if (asking) lastAsk.current = { count, digest: hasDigest, shared, withPrivate };
  useEffect(() => watchMemories(convId), [convId]);
  useEffect(() => watchSharing(), [convId]);
  /* 离开「最近的改动」（切回去、这一页关了）把没成功的恢复的原因清掉 */
  const backupIds = useRef<number[]>([]);
  backupIds.current = list?.backups.map((b) => b.id) ?? [];
  useEffect(() => () => clearRestoreErrors(convId, backupIds.current), [convId, view]);
  /* Esc：有一条在修改时先放弃这次修改（焦点在输入框里时输入框自己处理，不会传到这里；焦点在别处时这里接着），然后才轮到别的（外壳的「还原」） */
  useEffect(() => {
    if (!editing) return;
    const hook = (): boolean => {
      stopEdit(convId, editing, true);
      return true;
    };
    escHooks.push(hook);
    return () => {
      const at = escHooks.indexOf(hook);
      if (at >= 0) escHooks.splice(at, 1);
    };
  }, [convId, editing]);
  const ready = list?.load === 'ready';
  const on = memoryOn(settings.items.LUOLI_MEMORY);
  const mem = view === 'memories';
  return (
    <div className="rl-page" data-memory-of={convId}>
      <div className="rl-top">
        {ready && (
          <>
            <span className="rl-count">
              {countText(count, list.limits.perConversation)}
              {shared && sharingStatus?.joined && (
                <span className="ms-shared">{placesText(sharingStatus)} 已合并</span>
              )}
            </span>
            <div className="rl-top-acts">
              {/* 合并中和连不上核心服务一样：样子同禁用、焦点留着、点了不起作用（原生 disabled 会让带着焦点的钮丢焦点） */}
              <Button
                variant="ghost"
                size="sm"
                aria-disabled={down || merging || undefined}
                aria-busy={merging || undefined}
                onClick={() => {
                  if (!down && !merging) void mergeNow(convId);
                }}
              >
                {merging ? MERGING_LABEL : MERGE_LABEL}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={!count && !hasDigest}
                aria-disabled={down || undefined}
                onClick={() => {
                  if (!down) setAsking(true);
                }}
              >
                清空
              </Button>
            </div>
          </>
        )}
      </div>
      <div className="rl-seg">
        <Seg<View>
          label="记忆"
          value={view}
          onPick={setView}
          items={[
            ['memories', '记忆'],
            ['backups', backupsLabel(list?.backups.length ?? 0)],
          ]}
        />
      </div>
      {!on && (
        <Notice role="status" className="rl-note">
          {OFF_NOTICE}
        </Notice>
      )}
      {mainUser && !sharingStatus.joined && (
        <Notice role="status" className="rl-note">
          <span className="ms-hint">
            各会话的记忆尚未合并
            <Button size="xs" onClick={goSharing}>
              前往设置
            </Button>
          </span>
        </Notice>
      )}
      {ready ? (
        <Rows
          key={'rows-' + key}
          convId={convId}
          list={list}
          view={view}
          down={down}
          scroller={scroller}
        />
      ) : (
        <div className="ll-col-scroll rl-scroll">
          {list?.load === 'error' && !down ? (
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
          ) : (
            !down && <Empty title="加载中…" />
          )}
        </div>
      )}
      {ready && mem && (
        <Add
          key={'add-' + convId}
          convId={convId}
          list={list}
          down={down}
          onAdded={() =>
            requestAnimationFrame(() => {
              const sc = scroller.current;
              if (!sc) return;
              /* 没画过的行高度是估的，照它算出来的底会差一截、看不到新的这一条：先让每一行都画一帧（量到的高浏览器会记住），再滚 */
              sc.dataset.whole = '';
              // 新的一条在「记忆」列表末尾；后面还有「来自群聊」时滚到列表的底，不滚到整页的底
              const rows = sc.querySelector('[role="list"]');
              const below = sc.querySelector('.ms-groups');
              const top =
                rows && below
                  ? sc.scrollTop +
                    rows.getBoundingClientRect().bottom -
                    sc.getBoundingClientRect().bottom +
                    (parseFloat(getComputedStyle(sc).paddingBottom) || 0)
                  : sc.scrollHeight;
              sc.scrollTo({ top, behavior: 'smooth' });
              requestAnimationFrame(() => requestAnimationFrame(() => delete sc.dataset.whole));
            })
          }
        />
      )}
      {ready && !mem && <p className="rl-foot">{backupNote(list.limits.backupDays, assistant)}</p>}
      {/* 确认框的窗体自己定了光的颜色（hue：这个部件此刻的颜色，由用的地方给），不继承窗口的（它落在页面的最外层） */}
      <ConfirmDialog
        hue={hue}
        open={asking}
        onOpenChange={(o) => {
          if (!o) setAsking(false);
        }}
        title={lastAsk.current.shared ? sharedClearTitle : clearTitle}
        description={
          lastAsk.current.shared ? (
            <Unbroken
              text={sharedClearDescription(
                lastAsk.current.count,
                lastAsk.current.digest,
                lastAsk.current.withPrivate,
              )}
            />
          ) : (
            clearDescription(lastAsk.current.count, lastAsk.current.digest)
          )
        }
        confirmLabel="清空"
        cancelLabel="返回"
        tone="danger"
        onConfirm={() => void emptyMemories(convId)}
      />
    </div>
  );
}
