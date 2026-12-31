import { useEffect, useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { DUR_EXIT, SOFT } from '../easing';
import { motionOn } from '../motion';
import { toLocalPx, zoomOf } from '../zoom';

/* 资料卡摆在哪、头像怎么飞。卡片盖在点的那个头像上，卡片里的头像从原来的位置和大小长成卡片里的，收起时飞回去。
   点的不是头像（正文里的 @）时盖在那几个字上，没有头像飞。
   位置按点开那一刻定住，不跟着滚：时间线里来了新消息，正看着的卡片不动。收起时飞回头像此刻在的地方 */

/** 卡片的宽，和 profile.css 一样 */
const WIDTH = 300;
/** 卡片的内边距：往左、往上各让出这么多，卡片里的头像正好在原来的头像上 */
export const COVER = 16;
/** 离窗口边、离 within 的边最少这么远 */
const EDGE = 12;

/** 点的那个东西里的头像 */
const avatarIn = (el: HTMLElement | null) =>
  el?.matches('.ll-avatar') ? el : (el?.querySelector<HTMLElement>('.ll-avatar') ?? null);

/** 点开那一刻的位置。within 是选择器：点的东西在它里面时，卡片的右边不出它的右边。
    给了 container 时记的是在它里面的位置，它跟着页面滚走，卡片也跟着 */
export function useStillAnchor(
  trigger: RefObject<HTMLElement | null>,
  open: boolean,
  within: string | undefined,
  container: HTMLElement | null | undefined,
) {
  const at = useRef<DOMRect | null>(null);
  const was = useRef<{ open: boolean; container: typeof container }>({ open: false, container });
  if (open && (!was.current.open || was.current.container !== container)) at.current = null;
  was.current = { open, container };
  const props = useRef({ within, container });
  props.current = { within, container };
  return useRef({
    getBoundingClientRect: () => {
      const { within: sel, container: host } = props.current;
      const { left: x0, top: y0 } = host?.getBoundingClientRect() ?? { left: 0, top: 0 };
      const el = trigger.current;
      if (!at.current) {
        if (!el) return new DOMRect();
        const r = (avatarIn(el) ?? el).getBoundingClientRect();
        const box = sel && el.closest(sel)?.getBoundingClientRect();
        const x = box ? Math.min(r.left, box.right - EDGE - WIDTH + COVER) : r.left;
        at.current = new DOMRect(x - x0, r.top - y0, r.width, r.height);
      }
      const { x, y, width, height } = at.current;
      return new DOMRect(x + x0, y + y0, width, height);
    },
    get contextElement() {
      return trigger.current ?? undefined;
    },
  }).current;
}

/** 点的那个东西滚出去看不见了就收起。长列表会把滚远的条目拿走，等到那时卡片就一下子没了。
    返回的 ref 是它此刻看不看得见 */
export function useCloseWhenGone(
  trigger: RefObject<HTMLElement | null>,
  open: boolean,
  close: () => void,
) {
  const inView = useRef(true);
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    const el = trigger.current;
    if (!open || !el) return;
    let seen = false;
    inView.current = true;
    const io = new IntersectionObserver((es) => {
      const on = es.at(-1)!.isIntersecting;
      if (seen) inView.current = on;
      if (seen && !on) latest.current();
      seen ||= on;
    });
    io.observe(el);
    return () => io.disconnect();
  }, [open, trigger]);
  return inView;
}

/** 从 box 摆着的样子变到和 at 一样大、一样的位置 */
function onto(box: DOMRect, at: DOMRect, z: number) {
  const x = toLocalPx(at.left - box.left, z);
  const y = toLocalPx(at.top - box.top, z);
  return `translate(${x}px, ${y}px) scale(${at.width / box.width})`;
}

/** 卡片里的头像：打开时从点的那个头像长过来，收起时飞回去，它已经看不见了就不飞；
    半路掉头从眼前的样子接着走。返回头像外面那一层的 ref */
export function useAvatarFly(
  trigger: RefObject<HTMLElement | null>,
  inView: RefObject<boolean>,
  open: boolean,
) {
  const ref = useRef<HTMLDivElement>(null);
  const run = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const from = avatarIn(trigger.current);
    if (!el || !from || !motionOn()) return;
    const go = () => {
      const now = run.current ? getComputedStyle(el).transform : null;
      /* 没淡完就收起时，浏览器按已经淡到的深浅把淡出缩短，头像跟着缩短才一起到 */
      const card = el.closest('.ll-profile');
      const shown = card ? Number(getComputedStyle(card).opacity) : 1;
      run.current?.cancel();
      const there = onto(el.getBoundingClientRect(), from.getBoundingClientRect(), zoomOf(el));
      run.current = open
        ? el.animate([{ transform: now ?? there }, { transform: 'none' }], {
            duration: SOFT.ms,
            easing: SOFT.css,
          })
        : el.animate([{ transform: now ?? 'none' }, { transform: there }], {
            duration: DUR_EXIT * shown,
            easing: 'ease-out',
            fill: 'forwards',
          });
      const mine = run.current;
      if (open) mine.onfinish = () => run.current === mine && (run.current = null);
    };
    if (!open) {
      if (from.isConnected && inView.current) go();
      return;
    }
    /* 卡片的位置在这一帧画之前才算好 */
    const id = requestAnimationFrame(go);
    return () => cancelAnimationFrame(id);
  }, [open, trigger, inView]);
  return ref;
}
