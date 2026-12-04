import { useEffect, useRef, useState } from 'react';
import type { ComponentProps } from 'react';
import { Popover, PopoverButton, PopoverContent } from '@luoli/ui/overlay';
import { db } from '../../model/db';
import { entryAction, entryLabel } from '../../model/memory-rules';
import { useBusRev } from '../../model/rev';
import { TaskChip } from '../tasks/TaskChip';
import type { WidgetHandle } from '../types';
import { MemoryPanel } from './MemoryPanel';
import { layoutOf } from './card-rules';

/* 时间线头部的记忆入口（ADR-0019）：「14 条记忆」（没有记忆时「记忆」），点开是弹出框，里面是 MemoryPanel。
   做法同 widgets/tasks/TaskChip.tsx：库的下拉钮和弹出框（长开），container 设成所在的窗口，换了会话就关掉，形变、拖动时的副本里浮层由外壳去掉；
   条数来自会话行（SSE 的 memory 事件改它），不等列表取回来；连接中断时照旧显示上一次的。
   - 弹出框不被自己的操作关掉：点底部提示条里的「撤销」、点清空的确认框、焦点进它们里面，Base UI 都会当成点在（或焦点移到）弹出框外面而要关，这里拦下：
     点的是提示条（.ll-toaster）或确认框（.ll-dialog-portal）、或者确认框开着（ask）时不关；别的点在外面、按 Esc 照常关（确认框开着时 Esc 只关确认框）；
   - 矮的窗口：会话卡片排成「宽而矮」（layoutOf 给的 side：2×1、通栏）时弹出框放不下，点入口不开弹出框，直接进全屏（选中这个会话），
     形变结束以后在全屏里把弹出框打开（FullParams.memory，autoOpen）；窄屏、触屏点会话本来就进全屏，入口在全屏的头部，照常。 */

/** 从弹出框外面「点」「焦点移到」的元素里，哪些算弹出框自己的（提示条、确认框；带 data-keep-popover 的也算，开发模式的演示控制面板用它，
    好在弹出框开着时点「洛璃新增一条」之类的按钮看它跟着变） */
const OWN = '.ll-toaster, .ll-dialog-portal, [data-keep-popover]';

function insideOwn(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(OWN) !== null;
}

type Place = 'win' | 'full';
type Details = Parameters<NonNullable<ComponentProps<typeof Popover>['onOpenChange']>>[1];

export function MemoryEntry({
  convId,
  place,
  handle,
  autoOpen,
}: {
  convId: string;
  place: Place;
  handle?: WidgetHandle;
  /** 全屏里：这是「矮的窗口里点了入口」带来的，形变结束以后打开弹出框（只打开一次） */
  autoOpen?: boolean;
}) {
  useBusRev(['memory:update', 'conv:update', 'data:reset', 'link']);
  const count = db.conv(convId)?.memories ?? 0;
  const [open, setOpen] = useState(false);
  const [card, setCard] = useState<HTMLElement | null>(null);
  const btn = useRef<HTMLButtonElement | null>(null);
  /** 清空的确认框开着（MemoryPanel 管，这里只看） */
  const ask = useRef(false);
  useEffect(() => setOpen(false), [convId]);
  /* 矮的窗口点入口进了全屏：等全屏的形变走完再打开。只做一次：之后在全屏里换会话、换回来不再自己打开 */
  const consumed = useRef(false);
  useEffect(() => {
    if (!autoOpen || !handle || consumed.current) return;
    consumed.current = true;
    let off: (() => void) | undefined;
    // 部件视图挂上时形变要么还没建要么就在眼前：下一拍再问
    const t = setTimeout(() => {
      off = handle.afterMorph(() => setOpen(true));
    }, 0);
    return () => {
      clearTimeout(t);
      off?.();
    };
  }, [autoOpen, handle]);
  const onOpenChange = (next: boolean, details: Details) => {
    if (next) {
      if (details.reason === 'trigger-press' && place === 'win' && handle) {
        const win = btn.current?.closest<HTMLElement>('.sess-win');
        const layout = win ? layoutOf('large', win.offsetWidth, win.offsetHeight) : null;
        if (entryAction(place, layout) === 'fullscreen') {
          details.cancel?.();
          handle.openFull('sessions', { convId, memory: true });
          return;
        }
      }
      setOpen(true);
      return;
    }
    // 关：确认框开着时什么都不关；点的、焦点移到的是提示条、确认框也不关
    const to =
      details.event instanceof FocusEvent
        ? (details.event.relatedTarget ?? details.event.target)
        : details.event?.target;
    if (
      ask.current ||
      ((details.reason === 'outside-press' || details.reason === 'focus-out') && insideOwn(to))
    ) {
      details.cancel?.();
      return;
    }
    setOpen(false);
  };
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverButton
        size="xs"
        ref={(el: HTMLButtonElement | null) => {
          btn.current = el;
          const c = el ? el.closest<HTMLElement>('.w-card') : null;
          setCard((p) => (p === c ? p : c));
        }}
        title="此会话的记忆"
      >
        {entryLabel(count)}
      </PopoverButton>
      <PopoverContent container={card} align="end" className="mem-pop" aria-label="此会话的记忆">
        <MemoryPanel convId={convId} ask={ask} />
      </PopoverContent>
    </Popover>
  );
}

/** 时间线头部右边的两个入口：记忆、任务数（没有进行中的任务时只有记忆） */
export function MemoryChips({
  convId,
  place,
  handle,
  autoOpen,
}: {
  convId: string;
  place: Place;
  handle?: WidgetHandle;
  autoOpen?: boolean;
}) {
  return (
    <span className="mem-chips">
      <MemoryEntry convId={convId} place={place} handle={handle} autoOpen={autoOpen} />
      <TaskChip convId={convId} />
    </span>
  );
}
