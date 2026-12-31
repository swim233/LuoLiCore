import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode, RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Chevron } from '@luoli/ui/controls';
import { motionOn } from '@luoli/ui/motion';
import { SLOW } from '../../lib/debug';
import { useLinkPhase } from '../../model/link';
import type { Sel } from '../../model/settings-nav-rules';
import { HIT, useFocusHeir } from './focus';
import { glide, spotOf } from './glide';
import type { Glide } from './glide';
import { dropFly, flyName } from './name-fly';
import { firstPages, settle, turnTo, wanted } from './stage-rules';
import type { Pages, Placed } from './stage-rules';

/* 设置右边放页的地方。进第二层时新的一页从右边 40 进来、列表往左边淡掉，退回来反过来；换分组时新的从下面 14 上来。
   半路上又点了，从眼下画着的位置和深浅接着走。名称在行和标题之间飞（name-fly.ts）。
   焦点：进去时放在新的这一页上（Tab 接着到里面第一样，空格、方向键能滚），退回时在刚才那一行上。
   标题栏里属于详情的几样（名称、标签、开关）和底下的保存条由各页自己画，经 PageHead、SaveBar 送到窗里固定的位置，不跟着页滑：
   出来时淡入；在详情之间换时小箭头一直在，不跟着再淡一次 */

const SHIFT = 40;
const RISE = 14;
const LEAVE_MS = 150;
const HEAD_MS = 220;

interface PageRoom {
  active: boolean;
  head: HTMLElement | null;
  foot: HTMLElement | null;
  /** 刚改过的那一项：保存条收起时焦点还给它 */
  touched: RefObject<Element | null>;
  setBar: (on: boolean) => void;
  /** 这一下是从列表进到第二层 */
  entering: () => boolean;
}
const Room = createContext<PageRoom>({
  active: true,
  head: null,
  foot: null,
  touched: { current: null },
  setBar: () => {},
  entering: () => false,
});
/** 这一页在眼前（不是压在下面、正在淡掉的） */
export const usePageActive = () => useContext(Room).active;

const pageOn = (main: Element | null) =>
  main?.querySelector<HTMLElement>(':scope > .set-stage > .set-page[data-place="on"]');

/** 内容滚过去了，标题栏垫上底 */
function markScrolled(from: Element, on: boolean) {
  const page = from.closest('.set-page');
  if (page?.getAttribute('data-place') === 'on')
    page.closest('.set-main')?.toggleAttribute('data-scrolled', on);
}

function PageBox({
  page,
  dir,
  room,
  label,
  onRest,
  children,
}: {
  page: Placed;
  dir: Pages['dir'];
  room: Omit<PageRoom, 'active' | 'touched'>;
  label: string;
  onRest: (id: string) => void;
  children: ReactNode;
}) {
  const el = useRef<HTMLDivElement>(null);
  const running = useRef<Glide | null>(null);
  const was = useRef<Placed['place'] | null>(null);
  const touched = useRef<Element | null>(null);
  const { place, still, id } = page;
  useLayoutEffect(() => {
    const node = el.current!;
    const from = was.current;
    was.current = place;
    if (from === place || still) return;
    const now = spotOf(node);
    const midway = running.current !== null;
    running.current?.cancel();
    running.current = null;
    if (place === 'on') {
      node.removeAttribute('data-still');
      const fresh = { opacity: 0, left: dir * SHIFT, top: dir ? 0 : RISE };
      const first =
        from === null && dir === 0 && !node.parentElement?.querySelector('[data-place="out"]');
      if (motionOn() && !first)
        running.current = glide(
          node,
          midway ? now : fresh,
          { left: 0, top: 0, opacity: 1 },
          { then: () => (running.current = null) },
        );
      return;
    }
    if (!motionOn() || from === null) {
      node.setAttribute('data-still', '');
      onRest(id);
      return;
    }
    const out = glide(
      node,
      now,
      { left: -dir * SHIFT, top: 0, opacity: 0 },
      {
        leaveMs: LEAVE_MS,
        then: () => {
          running.current = null;
          onRest(id);
          /* 先藏好再撤掉动画，不然会闪回来一下 */
          node.setAttribute('data-still', '');
          out.cancel();
        },
      },
    );
    running.current = out;
  }, [place]);
  const ctx = useMemo(() => ({ ...room, active: place === 'on', touched }), [room, place]);
  return (
    <div
      ref={el}
      className="set-page"
      data-place={place}
      data-still={still ? '' : undefined}
      data-fly-clip=""
      inert={place !== 'on'}
      tabIndex={-1}
      role="region"
      aria-label={page.sel ? undefined : label}
      aria-labelledby={page.sel ? 'set-dname' : undefined}
      onScroll={(e) => markScrolled(e.currentTarget, e.currentTarget.scrollTop > 2)}
      onFocus={(e) => {
        /* 保存条里的焦点也传到这里（它在 React 里是页的子节点），只认页里面的 */
        const at = (e.target as Element).closest('[data-key]');
        if (at && e.currentTarget.contains(at)) touched.current = at;
      }}
    >
      <Room value={ctx}>{children}</Room>
    </div>
  );
}

export function Stage({
  group,
  sel,
  main,
  head,
  foot,
  onBar,
  label,
  children,
}: {
  group: string;
  sel: Sel | null;
  main: RefObject<HTMLElement | null>;
  /** 标题栏里放详情那几样的位置、保存条的位置 */
  head: HTMLElement | null;
  foot: HTMLElement | null;
  /** 保存条在不在 */
  onBar: (on: boolean) => void;
  /** 这个分组的名字 */
  label: string;
  children: (page: Placed) => ReactNode;
}) {
  const want = wanted(group, sel);
  const top = want[want.length - 1].id;
  const [pages, setPages] = useState(() => firstPages(want));
  const [shown, setShown] = useState(top);
  if (shown !== top) {
    setShown(top);
    setPages(turnTo(pages, want));
  }
  const bars = useRef(0);
  const setBar = useCallback(
    (on: boolean) => {
      bars.current += on ? 1 : -1;
      onBar(bars.current > 0);
    },
    [onBar],
  );
  const onRest = useCallback((id: string) => setPages((s) => settle(s, id)), []);
  const before = useRef<Placed | undefined>(undefined);
  const dir = useRef(pages.dir);
  dir.current = pages.dir;
  /* 各页的 useLayoutEffect 比这里的先跑，那时 before 还是上一页 */
  const entering = useCallback(
    () => dir.current === 1 && !!before.current && !before.current.sel,
    [],
  );
  const room = useMemo(() => ({ head, foot, setBar, entering }), [head, foot, setBar, entering]);
  const now = pages.list.find((p) => p.place === 'on');
  useLayoutEffect(() => {
    const was = before.current;
    before.current = now;
    const box = main.current;
    const page = pageOn(box);
    if (!was || !now || !box || !page) return;
    /* 退回滚过的列表：标题栏的底马上就有，不然列表的字先从标题后面透出来 */
    const scrolled = page.scrollTop > 2;
    box.toggleAttribute('data-cut', scrolled);
    box.toggleAttribute('data-scrolled', scrolled);
    if (scrolled) requestAnimationFrame(() => box.removeAttribute('data-cut'));

    const deeper = pages.dir === 1 && !was.sel;
    const back = pages.dir === -1;
    const mark = CSS.escape((back ? was.id : now.id).slice(group.length + 1));
    const row = box
      .querySelector(`.set-page:not([data-place="out"]) [data-pick="${mark}"]`)
      ?.closest('.set-row');
    const title = box.querySelector(back ? '.set-dname[data-gone]' : '.set-dname:not([data-gone])');
    if (deeper) flyName(now.id, 1, { main: box, row, title });
    else if (back) flyName(was.id, 0, { main: box, row, title });
    else dropFly();

    const at = document.activeElement;
    const mine = !at || at === document.body || box.contains(at);
    if (!mine) return;
    if (pages.dir === 1) page.focus({ preventScroll: true });
    else if (back)
      (row?.querySelector<HTMLElement>('[data-pick]') ?? (row as HTMLElement | null) ?? page).focus(
        {
          preventScroll: true,
        },
      );
  }, [now?.id]);
  useEffect(() => dropFly, []);

  /* 断线时正在用的控件停用了，拿不住焦点：先给这一页，连上了再还给它 */
  const down = useLinkPhase() === 'down';
  const held = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const page = pageOn(main.current);
    const at = document.activeElement;
    if (down && at instanceof HTMLElement && page?.contains(at) && at.matches(':disabled')) {
      held.current = at;
      page.focus({ preventScroll: true });
    } else if (!down && held.current) {
      if (at === page) held.current.focus({ preventScroll: true });
      held.current = null;
    }
  }, [down]);

  return (
    <div className="set-stage">
      {pages.list.map((p) => (
        <PageBox key={p.id} page={p} dir={pages.dir} room={room} label={label} onRest={onRest}>
          {children(p)}
        </PageBox>
      ))}
    </div>
  );
}

const fadeIn = (el: Element | null | undefined) => {
  if (motionOn())
    el?.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: HEAD_MS * SLOW,
      easing: 'ease-out',
    });
};

/**
 * 详情在标题栏里的几样：名称、标签、开关、状态字（状态字放在开关后面：字出来、没了，开关不挪，还在鼠标下）。
 * 退回去时名称多留一会儿，藏着，给飞回去的那一份量位置
 */
export function PageHead({ title, children }: { title: ReactNode; children?: ReactNode }) {
  const { active, head, entering } = useContext(Room);
  const name = useRef<HTMLHeadingElement>(null);
  const side = useRef<HTMLDivElement>(null);
  const sided = active && !!children;
  useLayoutEffect(() => {
    if (active && entering()) fadeIn(name.current?.previousElementSibling);
  }, [active, entering]);
  useLayoutEffect(() => {
    if (sided) fadeIn(side.current);
  }, [sided]);
  if (!head) return null;
  return createPortal(
    <>
      <Chevron className="set-crumb-sep" data-gone={active ? undefined : ''} />
      <h2
        ref={name}
        className="set-dname"
        id={active ? 'set-dname' : undefined}
        data-gone={active ? undefined : ''}
        aria-hidden={!active}
      >
        {typeof title === 'string' ? <span data-fly="name">{title}</span> : title}
      </h2>
      {sided && (
        <div ref={side} className="set-dside">
          {children}
        </div>
      )}
    </>,
    head,
  );
}

/** 底下的一条「放弃 · 保存」：有没存的才升起来。收起时焦点还给刚改的那一项 */
export function SaveBar({
  on,
  label = '未保存的修改',
  children,
}: {
  on: boolean;
  label?: string;
  children: ReactNode;
}) {
  const { active, foot, touched, setBar } = useContext(Room);
  const el = useRef<HTMLDivElement>(null);
  const show = on && active && !!foot;
  useEffect(() => {
    if (!show) return;
    setBar(true);
    return () => setBar(false);
  }, [show, setBar]);
  useFocusHeir(el, () => touched.current?.querySelector<HTMLElement>(HIT), show);
  return (
    foot &&
    createPortal(
      <div
        ref={el}
        className="set-save"
        role="region"
        aria-label={label}
        data-on={show ? '' : undefined}
        inert={!show}
      >
        <div className="set-save-in">{children}</div>
      </div>,
      foot,
    )
  );
}
