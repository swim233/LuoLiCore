import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button, Empty, IconButton } from '@luoli/ui/controls';
import { IconMore } from '@luoli/ui/icons';
import { ConfirmDialog, Menu, MenuContent, MenuItem, MenuTrigger } from '@luoli/ui/overlay';
import { focusWhenShown } from '../../components/focus-when-shown';
import { Unbroken } from '../../components/Unbroken';
import { escHooks } from '../../lib/dev-slot';
import { db } from '../../model/db';
import { useLinkPhase } from '../../model/link';
import {
  listKey,
  opKey,
  retryMemories,
  stopEdit,
  useMemory,
  watchMemories,
} from '../../model/memory';
import {
  backupsLabel,
  clearDescription,
  clearTitle,
  countText,
  memoryOn,
  MERGE_LABEL,
  MERGING_LABEL,
  OFF_NOTICE,
  sharedClearDescription,
  sharedClearTitle,
} from '../../model/memory-rules';
import { useSharing, watchSharing } from '../../model/memory-sharing';
import { placesText } from '../../model/memory-sharing-rules';
import { useSettings } from '../../model/settings';
import { openDetail, viewGroup } from '../../model/settings-nav';
import { openFull } from '../../state/actions';
import { Backups } from './Backups';
import { clearRestoreErrors, emptyMemories, mergeNow } from './memory-actions';
import { focusIfLost, followNew } from './mem-dom';
import { MemoryAdd } from './MemoryAdd';
import { LateEmpty } from './LateEmpty';
import { MemoryList } from './MemoryList';

/* 会话资料的「记忆」（ADR-0019）：上面一行是「记忆」「最近的改动」、条数和「更多」（合并往事、清空），中间能滚的列表，下面手写一条新的。
   数据和操作在 model/memory.ts，开着时取列表、洛璃改了以后跟着变。样式在 styles/related.css */

type View = 'memories' | 'backups';

/** 「前往设置」：设置 → 工具与服务 → 记忆，焦点落到「合并」一节的钮上；钮不能点或没有时落到这一栏能聚焦的第一处 */
function goSharing() {
  viewGroup('tools');
  openDetail({ t: 'tool', id: 'memory' });
  openFull('settings');
  focusWhenShown(() => {
    const section = document.querySelector('.ms-root');
    if (!section?.querySelector('.set-rows, .ms-failed')) return null;
    const usable = 'button:not(:disabled), input:not(:disabled), [tabindex="0"]';
    return (
      section.querySelector<HTMLElement>('.set-rows button:not(:disabled)') ??
      section.closest('.set-page')?.querySelector<HTMLElement>(usable)
    );
  });
}

function Note({ text, onGo }: { text: string; onGo?: () => void }) {
  return (
    <p className="rl-note" role="status">
      {text}
      {onGo && (
        <Button variant="link" onClick={onGo}>
          前往设置
        </Button>
      )}
    </p>
  );
}

/** 过了 ms 还是 true 才算：一下就做完的，钮不变样子 */
function useSlow(on: boolean, ms: number) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!on) return setSlow(false);
    const t = setTimeout(() => setSlow(true), ms);
    return () => clearTimeout(t);
  }, [on, ms]);
  return on && slow;
}

/** 「更多」：合并往事、清空。合并时这里写「合并中…」，焦点跟着换过去再换回来 */
function More({
  merging,
  down,
  empty,
  onMerge,
  onClear,
  ref,
}: {
  merging: boolean;
  down: boolean;
  /** 没有能清空的 */
  empty: boolean;
  onMerge: () => void;
  onClear: () => void;
  ref: React.RefObject<HTMLButtonElement | null>;
}) {
  const busy = useSlow(merging, 300);
  const label = useRef<HTMLSpanElement>(null);
  const held = useRef(false);
  const was = useRef(busy);
  if (was.current !== busy) {
    was.current = busy;
    const at = document.activeElement;
    held.current = !!at && (at === ref.current || at === label.current);
  }
  useLayoutEffect(() => {
    if (held.current) (busy ? label : ref).current?.focus({ preventScroll: true });
    held.current = false;
  }, [busy, ref]);
  if (busy)
    return (
      <span className="rl-merging" role="status" tabIndex={-1} ref={label}>
        {MERGING_LABEL}
      </span>
    );
  return (
    <Menu>
      <MenuTrigger
        ref={ref}
        render={
          <IconButton size="sm" edge="end" aria-label="更多" title="更多">
            <IconMore />
          </IconButton>
        }
      />
      <MenuContent align="end">
        <MenuItem disabled={down || merging} onClick={onMerge}>
          {MERGE_LABEL}
        </MenuItem>
        <MenuItem tone="danger" disabled={down || empty} onClick={onClear}>
          清空
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}

export function MemoryTab({ convId }: { convId: string }) {
  const key = useMemory((s) => listKey(s, convId));
  const list = useMemory((s) => s.lists[key]);
  const editing = useMemory((s) => s.editing[convId]);
  const sharing = useSharing((s) => s.status);
  const settings = useSettings();
  const down = useLinkPhase() === 'down';
  const [view, setView] = useState<View>('memories');
  const [asking, setAsking] = useState(false);
  /* 在「记忆」和「最近的改动」之间换过，换来的那一页淡入 */
  const [turned, setTurned] = useState(false);
  /* 已经画出来过的那一页 */
  const page = key + view;
  const drawn = useRef('');
  useEffect(() => {
    drawn.current = page;
  }, [page]);
  const late = drawn.current === page;
  const scroller = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const count = list?.memories.length ?? 0;
  const digest = !!list?.digest;
  // 核心服务说的（含定时的合并），或者这一页的请求在路上
  const merging = useMemory(
    (s) => !!s.merging[listKey(s, convId)] || !!s.busy[opKey(convId, 'merge')],
  );
  const shared = !!list?.limits.shared;
  const withPrivate = !!sharing?.owner?.joined;
  /* 主用户自己的会话（网页、CLI、所有者的私聊）还没合并时提示一句 */
  const conv = db.conv(convId);
  const mainUser =
    !!sharing &&
    !!conv &&
    (conv.kind === 'web' ||
      conv.kind === 'cli' ||
      (conv.kind === 'private' && conv.platformConversationId === sharing.owner?.userId));
  /* 确认框里的话按问的那一刻写，框收起的路上别跟着变 */
  const asked = useRef({ count: 0, digest: false, shared: false, withPrivate: false });
  if (asking) asked.current = { count, digest, shared, withPrivate };

  useEffect(() => watchMemories(convId), [convId]);
  useEffect(() => watchSharing(), [convId]);
  /* 离开「最近的改动」时把没恢复成的原因清掉 */
  const backupIds = useRef<number[]>([]);
  backupIds.current = list?.backups.map((b) => b.id) ?? [];
  useEffect(() => () => clearRestoreErrors(convId, backupIds.current), [convId, view]);
  /* Esc 先放弃正在改的那一条，再轮到别的。焦点在框里时框自己处理，不会传到这里 */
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
  const shut = !memoryOn(settings.items.LUOLI_MEMORY);
  const { count: n, digest: withDigest } = asked.current;
  const places = shared && sharing?.joined ? `${placesText(sharing)} 已合并 · ` : undefined;
  const total = list && countText(count, list.limits.perConversation);
  return (
    <div className="rl-page" data-memory-of={convId} data-down={down ? '' : undefined}>
      {/* 读取失败时只有那一句 */}
      {list?.load !== 'error' && (
        <div className="rl-bar">
          <div className="rl-views" role="group" aria-label="记忆">
            {(
              [
                ['memories', '记忆'],
                ['backups', backupsLabel(list?.backups.length ?? 0)],
              ] as const
            ).map(([v, name]) => (
              <button
                key={v}
                type="button"
                aria-pressed={view === v}
                onClick={() => {
                  setView(v);
                  if (v !== view) setTurned(true);
                  if (scroller.current) scroller.current.scrollTop = 0;
                }}
              >
                {name}
              </button>
            ))}
          </div>
          {ready && (
            <>
              <span className="rl-cnt" title={places && places + total}>
                {places && <span>{places}</span>}
                <span>{total}</span>
              </span>
              <More
                ref={more}
                merging={merging}
                down={down}
                empty={!count && !digest}
                onMerge={() => void mergeNow(convId)}
                onClear={() => setAsking(true)}
              />
            </>
          )}
        </div>
      )}
      {shut && <Note text={OFF_NOTICE} />}
      {mainUser && !sharing.joined && <Note text="各会话的记忆尚未合并" onGo={goSharing} />}
      <div className="rl-scroll">
        <div className="rl-list ll-scrollbar" tabIndex={-1} ref={scroller}>
          <div className="rl-in" key={page} data-turned={turned ? '' : undefined}>
            {ready ? (
              view === 'memories' ? (
                <MemoryList
                  convId={convId}
                  list={list}
                  down={down}
                  scroller={scroller}
                  late={late}
                />
              ) : list.backups.length ? (
                <Backups convId={convId} list={list} down={down} />
              ) : (
                <LateEmpty late={late} title="尚无改动" />
              )
            ) : list?.load === 'error' && !down ? (
              <LateEmpty
                late={late}
                title="记忆读取失败"
                action={
                  <Button size="sm" onClick={() => retryMemories(convId)}>
                    重试
                  </Button>
                }
              >
                {list.error}
              </LateEmpty>
            ) : (
              !down && <Empty className="rl-wait" title="加载中…" />
            )}
          </div>
        </div>
      </div>
      {ready && view === 'memories' && (
        <MemoryAdd
          key={'add-' + convId}
          convId={convId}
          list={list}
          down={down}
          onAdded={() => followNew(scroller.current!)}
        />
      )}
      <ConfirmDialog
        open={asking}
        onOpenChange={(o) => {
          if (o) return;
          setAsking(false);
          /* 打开它的菜单已经收了，焦点给「更多」 */
          focusWhenShown(() => more.current);
        }}
        title={asked.current.shared ? sharedClearTitle : clearTitle}
        description={
          asked.current.shared ? (
            <Unbroken text={sharedClearDescription(n, withDigest, asked.current.withPrivate)} />
          ) : (
            clearDescription(n, withDigest)
          )
        }
        confirmLabel="清空"
        cancelLabel="返回"
        tone="danger"
        onConfirm={() => void emptyMemories(convId, () => focusIfLost(() => more.current))}
      />
    </div>
  );
}
