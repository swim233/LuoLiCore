import { flushSync } from 'react-dom';
import { db } from '../model/db';
import {
  morphClose,
  morphOpen,
  morphReopen,
  morphReset,
  morphSwap,
  motionBusy,
  setOnRest,
  sourceOf,
  viewSize,
} from '../shell/morph';
import { pickConv } from '../widgets/sessions/sessionsState';
import type { FullParams } from '../widgets/types';
import { desk, getDef, hooks } from './desk';

/* 外壳的动作：打开、切换、收回整页，跳到某个会话，右列换成会话的资料。样子怎么动在 shell/morph.ts。
   页面上有整页期间（从开始打开到收完）body 带着 fs-open：中间和右列里循环不停的动画靠它停下（styles/app.css，开发模式下 dev/loop-anim-check.ts 查漏） */

export function activate(id: string) {
  if (desk.get().activeId !== id) desk.set({ activeId: id });
}

let seq = 0;
let keys = 0;
let openedAt = -Infinity;
let sameStreak = false;
/** 从卡片、齿轮刚打开时，整页里的点击不算数：双击的第二下会落在刚长出来的整页上。用标签条换的不算，连着换要每一下都算数。
    两样有一样就不算：打开后的 200 毫秒里；和打开它的那一下是同一串连击（浏览器数的 detail 到了 2），双击得慢也挡得住。
    时刻用事件的 timeStamp：建整页要几十毫秒，第二下排在后面才轮到，用现在的时刻会算晚 */
const OPEN_GRACE_MS = 200;
export const justOpened = (e: { timeStamp: number; detail: number }) =>
  e.timeStamp - openedAt < OPEN_GRACE_MS || (sameStreak && e.detail >= 2);
/** 整页里重新按了一下：打开它的那一串连击到此为止，之后的双击是整页自己的 */
export const endStreak = () => {
  sameStreak = false;
};

/** 打开一个整页；已经开着别的就换过去，正在收回去就掉头。
    会话没有整页：带着会话来的（各处的「所在会话」）是换中间的对话 */
export function openFull(id: string, params: FullParams = {}): void {
  if (id === 'sessions') return showConv(params.convId);
  if (!getDef(id)) return;
  /* 上一个刚停稳、内容还没拿掉：先拿掉，不然会接在已经藏起来的整页上 */
  tidy?.();
  const { full, views } = desk.get();
  const last = views.at(-1);
  if (full?.id === id) {
    if (params.convId)
      desk.set({
        full: { ...full, params },
        views: views.map((v) => (v === last ? { ...v, params } : v)),
      });
    return;
  }
  /* 从卡片长出来的，卡片里正看着哪个就带着哪个 */
  if (!last && !params.convId) params = getDef(id)!.openWith?.() ?? params;
  const next = { id, params, seq: ++seq };
  const { place } = getDef(id)!;
  /* 趁页面还没变先量，不用为它多排一次版 */
  const size = viewSize(place);
  document.body.classList.add('fs-open');
  /* 焦点在标签条里（点标签、方向键切换）时留在那里，别的时候交给整页 */
  const inTabs = !!document.activeElement?.closest('#view-head [role="tablist"]');
  if (!inTabs) {
    openedAt = performance.now();
    sameStreak = true;
  }
  if (!full && last?.id === id) {
    flushSync(() =>
      desk.set({ full: next, views: views.map((v) => (v === last ? { ...v, params } : v)) }),
    );
    morphReopen();
  } else {
    const key = ++keys;
    flushSync(() => desk.set({ full: next, views: [...views, { key, id, params, size }] }));
    if (last) morphSwap(id, key, place);
    else morphOpen(id, key, place);
  }
  if (!inTabs) document.getElementById('view')?.focus({ preventScroll: true });
}

let landed = false;
/** 整页开着，而且长开以后停稳过了。换页不算重新长开，开始收回就不算了 */
export const hasLanded = () => landed;
/* 整页下面的中间和右列走不到、点不到。加 inert 会让里面几百个元素重算一遍样式，要几毫秒：打开时放到停稳以后，点下去就能早一点动 */
function cover(on: boolean) {
  landed = on;
  const under = document.getElementById('desk');
  if (under && under.inert !== on) under.inert = on;
}

let waiting: (() => void)[] = [];
/** 收完以后焦点给谁：收的路上卡片是藏着的，接不住焦点 */
let handTo: (() => HTMLElement | null | undefined) | null = null;
/** 收回整页；收完（内容也拿掉了）才算走完。没有开着的马上就好 */
export function closeFull(focus?: () => HTMLElement | null): Promise<void> {
  const { full, views } = desk.get();
  if (!views.length) return Promise.resolve();
  const done = new Promise<void>((resolve) => waiting.push(resolve));
  if (full) {
    /* 点整页外面的空处收回时，焦点在按下的那一刻已经落到 body 了 */
    const at = document.activeElement;
    const inView = at === document.body || !!document.getElementById('view')?.contains(at);
    handTo = inView ? () => focus?.() ?? opener(full.id) : null;
    cover(false);
    flushSync(() => desk.set({ full: null }));
    morphClose();
  }
  return done;
}
/* 收回以后焦点还给打开它的地方；卡片这时不在（右列是会话的资料）就给左上角的状态 */
function opener(id: string) {
  const src = sourceOf(id);
  const el = src?.querySelector<HTMLElement>('.card-open') ?? src;
  return el && !el.closest('[data-off]') ? el : document.getElementById('status');
}

/** 换中间的对话，并收起整页 */
export function showConv(convId?: string) {
  if (convId && db.conv(convId)) pickConv(convId);
  void closeFull(() => document.getElementById('sheet'));
}

/** 右列换成当前会话的资料，或换回卡片 */
export function toggleInfo(on = !desk.get().info) {
  if (desk.get().info === on) return;
  /* 收起时焦点在资料里的，还给打开它的「…」；在别处的不动 */
  const at = document.activeElement;
  const back = !on && (at === document.body || !!at?.closest('[data-pane="info"]'));
  desk.set({ info: on });
  if (back) document.querySelector<HTMLElement>('#sheet .ch-more')?.focus({ preventScroll: true });
}

/** 最外层出错时：立刻回到没有整页的样子 */
export function resetFull() {
  morphReset();
  cover(false);
  desk.set({ full: null, views: [] });
  document.body.classList.remove('fs-open');
  settle();
}

/* 停下以后的收尾晚一帧做：交接那一帧不挤别的活。tidy 是还没做的那一次 */
let tidy: (() => void) | null = null;
let after: Set<() => void> = new Set();
function settle() {
  const fns = after;
  after = new Set();
  for (const fn of fns) fn();
  if (desk.get().views.length) return;
  const done = waiting;
  waiting = [];
  for (const fn of done) fn();
}
setOnRest((open) => {
  const finish = () => {
    if (tidy !== finish) return;
    tidy = null;
    if (motionBusy()) return;
    const { full, views } = desk.get();
    if (!open && !full) {
      flushSync(() => desk.set({ views: [] }));
      document.body.classList.remove('fs-open');
      /* 路上用户自己点了别处就不抢 */
      if (document.activeElement === document.body) handTo?.()?.focus({ preventScroll: true });
      handTo = null;
    } else {
      if (full) cover(true);
      if (views.length > 1) desk.set({ views: views.slice(-1) });
    }
    settle();
  };
  tidy = finish;
  if (document.hidden) finish();
  else requestAnimationFrame(finish);
});

hooks.openFull = openFull;
hooks.afterMorph = (fn) => {
  if (!motionBusy()) {
    fn();
    return () => {};
  }
  after.add(fn);
  return () => after.delete(fn);
};
