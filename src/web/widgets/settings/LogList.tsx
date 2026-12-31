import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import { SOFT, softSteps } from '@luoli/ui/easing';
import { IconChevronDown } from '@luoli/ui/icons';
import { VirtualLog } from '@luoli/ui/scroll';
import type { LogItem, ScrollState } from '@luoli/ui/scroll';
import type { LogLine } from '../../../server/types';
import { jumpToBottom } from '../../components/JumpDown';
import { jumpShown } from '../../components/jump-rules';
import { SLOW } from '../../lib/debug';
import { buildRows, dayTitle, parseLine } from '../../model/log-rules';
import type { LogEntry } from '../../model/log-rules';
import { loadOlderLogs, useLogs } from '../../model/logs';
import { useBusRev } from '../../model/rev';
import { closeDetail } from '../../model/settings-nav';
import { holdFocus, passFocus } from './focus';
import { slotsOf } from './log-rows';
import type { LogSlot } from './log-rows';
import { GroupRow, LineRow } from './LogRow';

/* 日志的列表（库的长列表）：一天一张卡片，最新的在最下面。停在最底下时跟着走，往上翻着时不动，下面写「N 条新日志」 */

/* 列表里各条的高，和 styles/logs.css 一样 */
const ROW = 36;
const MARK = 36;
const DAY = 56;

const parsed = new WeakMap<LogLine, LogEntry>();
const entryOf = (l: LogLine) => {
  let e = parsed.get(l);
  if (!e) parsed.set(l, (e = parseLine(l)));
  return e;
};

/** 「回到最新」出来以后，离底这么近才收走：刚过三分之一屏就收的话，点了它自己先没了 */
const NEAR_END = 24;

/** 长列表的滚动区 */
const scrollerOf = (wrap: HTMLElement | null) => wrap?.querySelector<HTMLElement>('.ll-vlog');
/** 浮在列表上面的筛选和列名有多高 */
const topOf = (sc: HTMLElement) =>
  sc.closest('.log')?.querySelector<HTMLElement>('.log-top')?.offsetHeight ?? 0;

/** 卡片露出不到这么多就不算在看它 */
const PEEK = 18;
/** 列名下面正看着哪一天；那天的日期还露着时是空的 */
function dayInView(sc: HTMLElement): string {
  const line = sc.getBoundingClientRect().top + topOf(sc);
  for (const el of sc.querySelectorAll<HTMLElement>('[data-key]')) {
    if (el.getBoundingClientRect().bottom - PEEK <= line) continue;
    const box = el.firstElementChild as HTMLElement | null;
    const title = box?.querySelector('h3')?.getBoundingClientRect();
    if (title && (title.top + title.bottom) / 2 > line) return '';
    return box?.dataset.day ?? '';
  }
  return '';
}

/**
 * 展开、收起时点的那一行在屏幕上不动，上面别的行正在收起也一样；展开的东西放不下时整块往上让，直到看得全。
 * 用户自己一滚就不管了。下面留得比滚到底时多一点：正好贴着底的话，长列表会接着跟新来的，把正看着的推走
 */
const SPARE = 24;
function useKeepRow() {
  const held = useRef<{ row: HTMLElement; y: number; whole: boolean; until: number } | null>(null);
  const topY = (el: Element) => el.getBoundingClientRect().top;
  return {
    hold: (row: HTMLElement) => {
      held.current = {
        row,
        y: topY(row),
        whole: row.getAttribute('aria-expanded') === 'false',
        until: performance.now() + SOFT.ms * SLOW + 200,
      };
    },
    drop: () => {
      held.current = null;
    },
    keep: (sc: HTMLElement | null | undefined) => {
      const h = held.current;
      if (!h || !sc) return;
      if (!h.row.isConnected || performance.now() > h.until) {
        held.current = null;
        return;
      }
      sc.scrollTop += topY(h.row) - h.y;
      const box = sc.getBoundingClientRect();
      const high = topY(h.row) - box.top - topOf(sc) - 6;
      const low = h.row.parentElement!.getBoundingClientRect().bottom + SPARE - box.bottom;
      const by = high < 0 ? high : h.whole && low > 0 ? Math.min(low, high) : 0;
      if (!by) return;
      sc.scrollTop += by;
      h.y = topY(h.row);
    },
  };
}

/** 取回更早的那一下，长列表会把正看着的几行拿掉、马上再画出来：焦点在其中一行上的，画出来以后还给它 */
function useRefocus(wrap: RefObject<HTMLElement | null>, before: number | null) {
  const was = useRef(before);
  const back = useRef<string | null>(null);
  if (was.current !== before) {
    was.current = before;
    const at = document.activeElement?.closest<HTMLElement>('.log-wrap [data-key]');
    back.current = at?.dataset.key ?? null;
  }
  return () => {
    const key = back.current;
    if (key === null) return;
    if (document.activeElement !== document.body) {
      back.current = null;
      return;
    }
    const row = wrap.current?.querySelector<HTMLElement>(
      `[data-key="${CSS.escape(key)}"] .log-row`,
    );
    if (!row) return;
    back.current = null;
    row.focus({ preventScroll: true });
  };
}

/** 往上翻取更早的，写在列表的最上面 */
function TopMark() {
  const s = useLogs();
  if (s.before === null)
    return s.replyId === null ? (
      <p className="log-mark">已到最早的日志</p>
    ) : (
      <p className="log-gap" />
    );
  return (
    <p className="log-mark" role="status">
      {s.older === 'loading' && '加载中…'}
      {s.older === 'error' && (
        <>
          更早的日志读取失败
          <button
            type="button"
            className="log-link"
            onClick={(e) => {
              const list = e.currentTarget.closest('.ll-vlog');
              passFocus(e.currentTarget, () => list?.querySelector<HTMLElement>('.log-row'));
              void loadOlderLogs(true);
            }}
          >
            重试
          </button>
        </>
      )}
    </p>
  );
}

const dayText = (time: number | undefined) => (time === undefined ? undefined : dayTitle(time));

function slotItem(slot: LogSlot, first: boolean, onSpread: () => void): LogItem {
  if (slot.kind === 'day') {
    const text = dayTitle(slot.time);
    return {
      key: slot.key,
      est: first ? DAY - 24 : DAY,
      node: (
        <div className="log-day" data-first={first ? '' : undefined} data-day={text}>
          <h3>{text}</h3>
        </div>
      ),
    };
  }
  return {
    key: slot.key,
    est: ROW,
    node: (
      <div
        className="log-slice"
        data-top={slot.top ? '' : undefined}
        data-bottom={slot.bottom ? '' : undefined}
        data-day={dayText(slot.day)}
      >
        {slot.kind === 'line' ? (
          <LineRow e={slot.entry} />
        ) : (
          <GroupRow
            entries={slot.entries}
            open={slot.open}
            nested={slot.nested}
            onSpread={onSpread}
          />
        )}
      </div>
    ),
  };
}

export interface LogView {
  /** 滚过一点了：上面垫上底 */
  scrolled: boolean;
  /** 正看着哪一天（那天的日期已经滚过去了） */
  day: string;
}

export function LogList({ onView, after }: { onView: (v: LogView) => void; after?: ReactNode }) {
  const s = useLogs();
  useBusRev(['conv:add', 'conv:update', 'data:reset']);
  const wrap = useRef<HTMLDivElement>(null);
  const anchors = useRef(new Set<number>());
  const slots = useMemo(() => {
    const out = buildRows(s.lines.map(entryOf), {
      complete: s.before === null,
      replyOnly: s.replyId !== null,
      anchors: anchors.current,
      expanded: s.expanded,
    });
    anchors.current = out.anchors;
    return slotsOf(out.rows);
  }, [s.lines, s.before, s.replyId, s.expanded]);

  /* 重新取过、列表回到最底下：展开着的那一行可能已经不在了 */
  const shown = useRef(s.shown);
  useEffect(() => {
    if (shown.current === s.shown) return;
    shown.current = s.shown;
    closeDetail();
  }, [s.shown]);

  /* 新来的条数：停在最底下时来的算看过；seen 是看过的最后一行的位置 */
  const lastAt = s.lines.at(-1)?.at ?? -1;
  const follow = useRef(true);
  const seen = useRef({ shown: s.shown, last: lastAt, at: lastAt });
  if (seen.current.shown !== s.shown) {
    seen.current = { shown: s.shown, last: lastAt, at: lastAt };
    follow.current = true;
  } else if (seen.current.last !== lastAt) {
    if (follow.current) seen.current.at = lastAt;
    seen.current.last = lastAt;
  }
  const fresh = s.lines.filter((l) => l.at > seen.current.at).length;
  const [far, setFar] = useState(false);
  const [, setSeenRev] = useState(0);
  const view = useRef<LogView>({ scrolled: false, day: '' });
  const onScrollState = (st: ScrollState) => {
    follow.current = st.atBottom;
    if (st.atBottom && seen.current.at !== lastAt) {
      seen.current.at = lastAt;
      setSeenRev((n) => n + 1);
    }
    const f = jumpShown(st.fromBottom, st.viewH, st.parked) || (far && st.fromBottom >= NEAR_END);
    if (f !== far) setFar(f);
    // 不满一屏时也算快到顶：接着取，直到满一屏或到头
    if (st.nearTop) void loadOlderLogs();
    const sc = scrollerOf(wrap.current);
    if (!sc) return;
    const now = { scrolled: sc.scrollTop > 2, day: dayInView(sc) };
    if (now.scrolled === view.current.scrolled && now.day === view.current.day) return;
    view.current = now;
    onView(now);
  };

  /* 展开、收起的是列表里的几条时，长列表不再贴底：点的那一行不该被推上去 */
  const [unstick, setUnstick] = useState(0);
  const onSpread = () => {
    follow.current = false;
    setUnstick((n) => n + 1);
  };
  const { hold, drop, keep } = useKeepRow();
  const refocus = useRefocus(wrap, s.before);

  // 取回更早的以后最前面这条的键跟着换，长列表靠它知道顶上变了、把画面留在原处
  const items: LogItem[] = [{ key: `top:${s.before}`, est: MARK, loose: true, node: <TopMark /> }];
  slots.forEach((slot, i) => items.push(slotItem(slot, i === 0, onSpread)));
  if (after) items.push({ key: 'after', est: 48, node: after });
  return (
    <div
      className="log-wrap"
      ref={wrap}
      onClickCapture={(e) => {
        const row = (e.target as Element).closest<HTMLElement>('.log-row');
        if (row) hold(row);
      }}
      onWheelCapture={drop}
      onTouchMoveCapture={drop}
      onPointerDownCapture={drop}
      onKeyDownCapture={drop}
    >
      <VirtualLog
        className="log-sc"
        underHead
        label="日志"
        items={items}
        resetKey={String(s.shown)}
        gap={0}
        unstickKey={unstick}
        onScrollState={onScrollState}
        onRowsMoved={() => keep(scrollerOf(wrap.current))}
        onPositioned={refocus}
      />
      <Jump
        shown={far || fresh > 0}
        fresh={fresh}
        onClick={(btn) => {
          const sc = scrollerOf(wrap.current);
          if (!sc) return;
          const give = holdFocus(btn, () =>
            [...sc.querySelectorAll<HTMLElement>('.log-row')].at(-1),
          );
          jumpToBottom(sc, { onEnd: give });
        }}
      />
    </div>
  );
}

/** 往上翻以后出来，点了回到最底下；这时来了新的，写几条。正在淡掉时字不变，不然先缩成一个圆再没 */
function Jump({
  shown,
  fresh,
  onClick,
}: {
  shown: boolean;
  fresh: number;
  onClick: (btn: HTMLElement) => void;
}) {
  const count = useRef(0);
  if (shown) count.current = fresh;
  const n = count.current;
  return (
    <button
      type="button"
      className="log-jump"
      data-on={shown ? '' : undefined}
      inert={!shown}
      title="回到最新"
      aria-label={n ? undefined : '回到最新'}
      style={{ '--jump-ease': softSteps(12) }}
      onClick={(e) => onClick(e.currentTarget)}
    >
      <IconChevronDown />
      {n > 0 && <span>{n} 条新日志</span>}
    </button>
  );
}
