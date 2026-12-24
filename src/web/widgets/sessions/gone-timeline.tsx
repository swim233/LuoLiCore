import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import { DUR_MORPH } from '@luoli/ui/easing';
import { maxScrollTop } from '@luoli/ui/slide';
import { useStore } from '@luoli/ui/store';
import { eventOf } from '../../model/events';
import { authorOf, isFile } from '../../model/parts';
import type { MsgRow } from '../../model/types';
import { headOf } from './conv-rules';
import { GoneFold, GoneLine } from './Gone';
import { goneLabel, gonePositions } from './gone-rules';
import type { GoneMember, GoneText } from './gone-rules';
import { logOf } from './ConvPane';
import { goneOpen, toggleGone } from './goneOpen';

/* 移出了上下文的消息接到时间线（网页会话以外）上的那一层：分组、点开收回、放在每一条外面的框。
   长列表的行距在这里收进各条里（.tl-it，长列表开 gapInItems） */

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
        const el = item.querySelector('.tl-it:not([data-shut]) .ll-bubble');
        if (!el || el.getBoundingClientRect().top < edge) continue;
        seen.current = {
          el,
          top: el.getBoundingClientRect().top,
          until: performance.now() + DUR_MORPH + 100,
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

/* 组展开的内容高过时间线的一半算高（收着时内容高也量得到） */
const NOT_TALL: { ids: readonly string[]; gone: string } = { ids: [], gone: '' };
function isTall(sc: HTMLElement | null, ids: readonly string[]) {
  if (!sc) return false;
  let h = 0;
  for (const id of ids)
    h += sc.querySelector(`[data-key="${CSS.escape(id)}"] .gi-fold`)?.scrollHeight ?? 0;
  return h > sc.clientHeight / 2;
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

/* 过渡用得到的东西（框、不带头像那条的头像、裁切和过渡本身）只给移出过的条目和紧挨着它的，那一行只给移出过的：没移出过消息的
   时间线和不接这一层时画得一样。所以一条消息第一次被移出时分两次提交：先按原来的样子把这些备好，强制算一次样式，紧接着
   （绘制之前）再换成移出的样子。长列表滚出去又挂回来的条目直接是换好的样子，不重放动画 */
export function useGone(wrap: RefObject<HTMLElement | null>, convId: string) {
  const opened = useStore(goneOpen, (s) => s.ids);
  /* 那一行的字按消息 id 记着：拆组、并组以后不再当第一条的，淡出时还写着原来的 */
  const lines = useRef(new Map<string, GoneText>());
  /* 点开、收回时加一，长列表不再贴底：点的那一行原地不动，内容往下长 */
  const [unstickKey, setUnstick] = useState(0);
  /* 刚点开、收回的高组：它们的过渡放慢。移出的名单一变就不算了 */
  const [tall, setTall] = useState(NOT_TALL);
  const hold = useHoldSeen(wrap, convId);
  /* 移出过（含移出着）的条目 */
  const touched = useRef(new Set<string>());
  /* 各条备没备好（那一行放上了没有）：上一次画出来的，和这一次渲染的 */
  const ready = useRef(new Map<string, boolean>());
  let drawn: Map<string, boolean> | null = null;
  /* 这一次有条目还按原样画着，备好以后要再画一次 */
  let held = false;
  const [, again] = useReducer((n: number) => n + 1, 0);
  useLayoutEffect(() => {
    if (drawn) ready.current = drawn;
    if (!held) return;
    void wrap.current?.offsetHeight;
    again();
  });

  /** keys、rows 按时间线的条目给（不是消息的 rows 是 null），peers 是各条里群友的标识（别的是 null） */
  const layout = (
    keys: readonly string[],
    rows: readonly (MsgRow | null)[],
    peers: readonly (string | null)[],
    luoli: string,
  ) => {
    const dismissed = rows.map((r) => !!r?.message.metadata?.dismissed && !eventOf(r));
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
    const goneIds = rows.flatMap((r, i) => (gone[i] ? [r!.id] : [])).join();
    hold.check(goneIds);
    /* 收着的那几条照原样带不带名字（正在淡出，不该这时多出一个名字）；别的把移出了的另算一串：框外第一条重新带头像和名字 */
    const plain = headOf(peers);
    const split = headOf(peers.map((id, i) => (id && gone[i] ? 'x ' + id : id)));
    const items = rows.map((_, i) => {
      const at = places[i];
      const members = at ? rows.slice(at.group[0], at.group[1] + 1).map((r) => r!) : [];
      const ids = members.map((r) => r.id);
      const shut = !!at && !ids.some((id) => opened.includes(id));
      const head = shut ? plain[i]! : split[i]!;
      return { at, members, ids, shut, head };
    });
    return {
      /** 不是消息的条目（分隔线、空状态、打字气泡） */
      other: (node: ReactNode) => <div className="tl-it">{node}</div>,
      /** 移出了的消息：取回更早的、并进同一组时高度会变 */
      loose: (i: number) => gone[i]!,
      /** 第 i 条消息；body 按带不带头像和名字画出它，spare：不带头像时也要画着（看不见） */
      message: (i: number, body: (head: boolean, spare: boolean) => ReactNode) => {
        const row = rows[i]!;
        const { at, members, ids, shut, head } = items[i]!;
        const open = !!at && !shut;
        const first = !!at?.groupFirst;
        const toggle = () => {
          setUnstick((n) => n + 1);
          setTall(isTall(logOf(wrap), ids) ? { ids, gone: goneIds } : NOT_TALL);
          toggleGone(ids);
        };
        let text = lines.current.get(row.id);
        if (first) {
          text = goneLabel(members.map((r) => memberOf(r, luoli)));
          lines.current.set(row.id, text);
        }
        const mark = first ? 'first' : '';
        return (
          <div
            className="tl-it"
            data-fx={fx[i] ? '' : undefined}
            data-cont={!shut && peers[i] && !head ? '' : undefined}
            data-shut={shut ? mark : undefined}
            data-open={open ? mark : undefined}
            data-tall={tall.gone === goneIds && tall.ids.includes(row.id) ? '' : undefined}
            data-last={at?.groupLast ? '' : undefined}
          >
            {/* 紧挨着的不放：它盖在气泡上会多一个合成层，又用不着（组的第一条一定是移出了的） */}
            {touched.current.has(row.id) && (
              <GoneLine text={text} on={first} open={first && open} onToggle={toggle} />
            )}
            <GoneFold gone={gone[i]!} shut={shut}>
              {body(head, fx[i]!)}
            </GoneFold>
          </div>
        );
      },
    };
  };
  return { layout, unstickKey, onRowsMoved: hold.apply };
}
