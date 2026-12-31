import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import type { CSSProperties, RefObject } from 'react';
import { SOFT } from '@luoli/ui/easing';
import type { LogItem } from '@luoli/ui/scroll';
import { maxScrollTop } from '@luoli/ui/slide';
import { useStore } from '@luoli/ui/store';
import { eventOf } from '../../model/events';
import { authorOf, isFile } from '../../model/parts';
import type { MsgRow } from '../../model/types';
import { headOf } from './conv-rules';
import { GoneFold, GoneLine } from './Gone';
import { goneLabel, gonePositions, spanEase } from './gone-rules';
import type { GoneMember, GoneText } from './gone-rules';
import { logOf } from './ConvPane';
import { goneOpen, toggleGone } from './goneOpen';
import { estOf, gapsOf } from './row-gaps';
import type { TlRow } from './rows';

/* 时间线的最后一步：一条条排好的（rows.tsx）套上外面的框（.tl-it），定下谁带名字、各自下面空多少，移出了上下文的收成一行。
   行距算在各条里（长列表开 gapInItems），收起一条时跟着收掉 */

/* 别人移出、放回消息（面板上没人点）而人正往上翻着：看着的那条不动。长列表自己只补整条在视口上面的变化，
   移出的消息露在视口里时下面的会往上挪。这里在移出的名单变了的那次渲染里（DOM 还是旧的）记下看着的气泡，过渡的每一帧把它按回原处；
   人一动滚轮、一点按就放手。贴着底时不管（长列表保持底边不动） */
function useHoldSeen(wrap: RefObject<HTMLElement | null>, convId: string) {
  const sig = useRef<{ conv: string; ids: string } | null>(null);
  const seen = useRef<{ el: Element; top: number; until: number } | null>(null);
  useEffect(() => {
    const drop = () => {
      seen.current = null;
    };
    const events = ['wheel', 'pointerdown', 'keydown'] as const;
    for (const e of events) window.addEventListener(e, drop, { passive: true });
    return () => {
      for (const e of events) window.removeEventListener(e, drop);
    };
  }, []);
  return useRef({
    check(ids: string) {
      const last = sig.current;
      sig.current = { conv: convId, ids };
      if (!last || last.conv !== convId || last.ids === ids) return;
      const sc = wrap.current ? logOf(wrap) : null;
      if (!sc || maxScrollTop(sc) - sc.scrollTop < 80) return;
      const changed = new Set(ids.split(','));
      for (const id of last.ids.split(',')) {
        if (changed.has(id)) changed.delete(id);
        else changed.add(id);
      }
      const edge = sc.getBoundingClientRect().top;
      for (const item of sc.querySelectorAll('[data-key]')) {
        if (changed.has(item.getAttribute('data-key')!)) continue;
        const el = item.querySelector('.tl-it:not([data-shut]) .ll-msg-body');
        if (!el || el.getBoundingClientRect().top < edge) continue;
        seen.current = {
          el,
          top: el.getBoundingClientRect().top,
          until: performance.now() + SOFT.ms + 100,
        };
        return;
      }
    },
    apply() {
      const at = seen.current;
      const sc = wrap.current ? logOf(wrap) : null;
      if (!at || !sc || !at.el.isConnected || performance.now() > at.until) return;
      const d = at.el.getBoundingClientRect().top - at.top;
      // 量到的是视口像素，除以 CSS 缩放（时间线可能在缩放里）
      if (Math.abs(d) > 0.5)
        sc.scrollTop += d / ((sc as { currentCSSZoom?: number }).currentCSSZoom || 1);
    },
  }).current;
}

/* 点开、收回一组：整组是一块，从上往下露出来，字不动。各条是长列表里各自的条目，所以每一条只在露到它的那一段时间里变高：
   照它还要走的一截在整组里的起止给一条曲线（半路掉头也从眼前的样子接着走；收着时内容高也量得到） */
const SOFT_POINTS = SOFT.css.slice('linear('.length, -1).split(',').map(Number);
function curvesOf(sc: HTMLElement | null, ids: readonly string[], open: boolean) {
  const ways = ids.map((id) => {
    const el = sc?.querySelector<HTMLElement>(`[data-key="${CSS.escape(id)}"] .gi-fold`);
    return el ? (open ? el.scrollHeight - el.offsetHeight : el.offsetHeight) : 0;
  });
  const all = ways.reduce((a, b) => a + b, 0);
  const curves = new Map<string, string>();
  let from = 0;
  ways.forEach((way, i) => {
    if (way > 0) curves.set(ids[i]!, spanEase(SOFT_POINTS, from / all, (from + way) / all, open));
    from += way;
  });
  return curves;
}

const memberOf = (row: MsgRow, luoli: string): GoneMember => {
  const a = authorOf(row);
  const assistant = row.role === 'assistant';
  return {
    name: assistant ? luoli : (a?.name ?? ''),
    who: assistant ? '@assistant' : a?.id || a?.name || '',
    assistant,
    album: row.message.parts.filter(isFile).length > 1,
  };
};

/* 过渡用得到的东西（框、不带头像那条的头像、裁切和过渡本身）只给移出过的条目和紧挨着它的，那一行只给移出过的。所以一条消息第一次被移出时分两次提交：先按原来的样子把这些备好，强制算一次样式，紧接着
   （绘制之前）再换成移出的样子。长列表滚出去又挂回来的条目直接是换好的样子，不重放动画 */
export function useGone(wrap: RefObject<HTMLElement | null>, convId: string) {
  const opened = useStore(goneOpen, (s) => s.ids);
  /* 那一行的字按消息 id 记着：拆组、并组以后不再当第一条的，淡出时还写着原来的 */
  const lines = useRef(new Map<string, GoneText>());
  /* 点开、收回时加一，长列表不再贴底：点的那一行原地不动，内容往下长 */
  const [unstickKey, setUnstick] = useState(0);
  /* 刚点开、收回的那一组的曲线。移出的名单一变就不算了 */
  const [turn, setTurn] = useState({ gone: '', curves: new Map<string, string>() });
  const hold = useHoldSeen(wrap, convId);
  /* 移出过（含移出着）的条目 */
  const touched = useRef(new Set<string>());
  /* 各条备没备好（那一行放上了没有）：上一次画出来的，和这一次渲染的 */
  const ready = useRef(new Map<string, boolean>());
  let drawn: Map<string, boolean> | null = null;
  /* 上一次画出来时收着的 */
  const wasShut = useRef(new Set<string>());
  let shutNow = wasShut.current;
  /* 这一次有条目还按原样画着，备好以后要再画一次 */
  let held = false;
  const [, again] = useReducer((n: number) => n + 1, 0);
  useLayoutEffect(() => {
    if (drawn) ready.current = drawn;
    wasShut.current = shutNow;
    if (!held) return;
    void wrap.current?.offsetHeight;
    again();
  });

  const layout = (rows: readonly TlRow[], luoli: string): LogItem[] => {
    const keys = rows.map((r) => r.key);
    const dismissed = rows.map(({ row }) => !!row?.message.metadata?.dismissed && !eventOf(row));
    dismissed.forEach((d, i) => d && touched.current.add(keys[i]!));
    const near = (i: number) => i >= 0 && i < keys.length && touched.current.has(keys[i]!);
    const fx = keys.map((_, i) => near(i - 1) || near(i) || near(i + 1));
    drawn = new Map(keys.map((k) => [k, touched.current.has(k)]));
    const gone = dismissed.map((d, i) => {
      const wait = d && ready.current.get(keys[i]!) === false;
      held ||= wait;
      return d && !wait;
    });
    const places = gonePositions(gone);
    const goneIds = rows.flatMap(({ row }, i) => (gone[i] ? [row!.id] : [])).join();
    hold.check(goneIds);
    /* 收着的那几条照原样带不带名字（正在淡出，不该这时多出一个名字）；别的把移出了的另算一串：框外第一条重新带头像和名字 */
    const peers = rows.map((r) => r.who ?? null);
    const plain = headOf(peers);
    const split = headOf(peers.map((id, i) => (id && gone[i] ? 'x ' + id : id)));
    const items = rows.map((_, i) => {
      const at = places[i];
      const members = at ? rows.slice(at.group[0], at.group[1] + 1).map((r) => r.row!) : [];
      const ids = members.map((r) => r.id);
      const shut = !!at && !ids.some((id) => opened.includes(id));
      const head = shut ? plain[i]! : split[i]!;
      return { at, members, ids, shut, head };
    });
    const looks = items.map(({ at, shut, head }, i) => ({
      kind: shut ? ('line' as const) : rows[i]!.kind,
      head,
      joined: !shut && !!peers[i] && !head,
      lined: !!at?.groupFirst && !shut,
      hidden: shut && !at!.groupFirst,
    }));
    const gaps = gapsOf(looks);
    shutNow = new Set(keys.filter((_, i) => items[i]!.shut));
    return rows.map(({ key, row, draw }, i): LogItem => {
      const style: Record<string, string> = { '--after': `${gaps[i]}px` };
      const { at, members, ids, shut, head } = items[i]!;
      const est = estOf(looks[i]!, gaps[i]!);
      if (!row)
        return {
          key,
          est,
          node: (
            <div className="tl-it" style={style as CSSProperties}>
              {draw(head, false)}
            </div>
          ),
        };
      const open = !!at && !shut;
      const first = !!at?.groupFirst;
      const toggle = () => {
        setUnstick((n) => n + 1);
        setTurn({ gone: goneIds, curves: curvesOf(logOf(wrap), ids, shut) });
        toggleGone(ids);
      };
      let text = lines.current.get(row.id);
      if (first) {
        text = goneLabel(members.map((r) => memberOf(r, luoli)));
        lines.current.set(row.id, text);
      }
      const mark = first ? 'first' : '';
      const curve = turn.gone === goneIds && turn.curves.get(row.id);
      if (curve) style['--gl-ease'] = curve;
      const node = (
        <div
          className="tl-it"
          style={style as CSSProperties}
          data-fx={fx[i] ? '' : undefined}
          data-shut={shut ? mark : undefined}
          data-open={open ? mark : undefined}
          data-back={!shut && !open && wasShut.current.has(key) ? '' : undefined}
          data-last={at?.groupLast ? '' : undefined}
        >
          {touched.current.has(row.id) && (
            <GoneLine text={text} on={first} open={first && open} onToggle={toggle} />
          )}
          <GoneFold shut={shut}>{draw(head, fx[i]!)}</GoneFold>
        </div>
      );
      /* 移出了的：取回更早的、并进同一组时高度会变 */
      return { key, est, loose: gone[i], node };
    });
  };
  return { layout, unstickKey, onRowsMoved: hold.apply };
}
