import { flushSync } from 'react-dom';
import { animate } from 'motion';
import { motionOn } from '@luoli/ui/motion';
import { DUR_MORPH } from '@luoli/ui/easing';
import { edgeSkip, pulse } from '../lib/fx-dom';
import { sky } from '@luoli/ui/fx';
import { litFlash } from '@luoli/ui/lit';
import { DESK_IDS, desk, getDef, hooks } from './desk';
import {
  cloneFace,
  deskFace,
  frameAt,
  onScreen,
  occluded,
  rectOf,
  shrinkRect,
  unmorph,
  unmorphSoft,
} from '../shell/faceUtil';
import type { Face } from '../shell/faceUtil';
import { faces, fsFace } from '../shell/faces';
import { enterAtOnce, litFreed } from '../shell/lit';
import type { LayerSpec, MorphRec } from '../shell/morph';
import {
  applyNow,
  glide,
  lay,
  morphStore,
  setDir,
  startMorph,
  whenMorphsDone,
} from '../shell/morph';
import type { FullParams } from '../widgets/types';
import { pickConv } from '../widgets/sessions/sessionsState';
import { handFullPlaceToCard } from '../widgets/sessions/timeline-state';
import { closePop } from './now-pop';

/* 桌面上的动作：卡片的亮一下、全屏的打开、关闭、切换。桌面上三张卡片的位置固定，没有重排。 */

/** 在桌面上看某个会话：在「会话」卡片里选中它，不进全屏；「此刻」的小窗开着就收起。
    从桌面这一层点出来的（「此刻」小窗的「在会话中打开」、今日概况和任务卡片里点到的会话）用它；在全屏里点的照旧走 openFull('sessions', { convId })。 */
export function showConvOnDesk(convId: string) {
  closePop();
  pickConv(convId);
}

/* 激活：最后一次点过、焦点进过的卡片 */
export function activate(id: string) {
  if (desk.get().activeId !== id) desk.set({ activeId: id });
}

function flashWidget(id: string, kind: 'stream' | 'error') {
  const f = faces(id);
  const targets: (HTMLElement | null | undefined)[] = [];
  if (f.wrap?.isConnected) targets.push(f.card);
  if (desk.get().full?.id === id && kind === 'error') targets.push(fsFace.card);
  for (const t of targets) {
    if (kind === 'error') pulse(t);
    /* 有新消息：桌面上的光面（卡片）光亮一下（全屏打开期间不放：桌面上的被暗层盖着，攒到退出后再亮就成了迟到的） */
    else if (t && !edgeSkip(t)) litFlash(t);
  }
}
hooks.flash = flashWidget;
hooks.openFull = (id, params) => openFull(id, params);
/* 部件自己的形变结束以后再调 fn（WidgetHandle.afterMorph）：这个部件现在有进行中的形变（按部件 id 认）就排队等它们都走完，
   没有就马上调。部件视图挂上时形变要么还没建（和挂上在同一个同步调用里，开始形变在它后面），要么就在眼前，所以视图要在挂上之后的下一拍再问 */
hooks.afterMorph = (id, fn) => {
  let off = false;
  let queued = false;
  whenMorphsDone(
    (m) => m.id === id,
    () => {
      if (off) return;
      /* 等形变走完才调的，晚一帧：形变走完的那一帧只做看得见的事，部件接着做的重渲染不挤在里面 */
      if (queued) requestAnimationFrame(() => !off && fn());
      else fn();
    },
  );
  queued = true;
  return () => {
    off = true;
  };
};

/* ---------- 全屏 ----------
   一次全屏转场 = 一条形变（morph.tsx）：A 是起点、B 是终点（按创建时的方向），反向就是进度走回 A。
   打开：A = 桌面上的那一份（或窗口中间缩 10% 透明），B = 全屏窗口；关闭：反过来。
   settle(dir)：dir = 1 走到了 B，dir = 0 退回了 A。 */
let fsSeq = 0;
let fsKey = 0;
let fsMorph: MorphRec | null = null;
/* 最近一次点「全屏」打开（含关到一半又点开）的时刻，和事件的 timeStamp 同一套时间。打开的头一小段里在窗口外面按下的不算（fsPointer） */
let fsOpenedAt = 0;
const OPEN_GRACE_MS = 200;
let fsLifted: HTMLElement | null = null;
function setLifted(el: HTMLElement | null) {
  if (fsLifted === el) return;
  fsLifted?.removeAttribute('data-lifted');
  fsLifted = el;
  fsLifted?.setAttribute('data-lifted', '');
}
export const fsBusy = () => !!fsMorph && !fsMorph.dead;
/* 现在没有在走的全屏形变时再做 fn（全屏的形变就是全部的形变） */
const afterFsMorph = (fn: () => void) => whenMorphsDone(() => true, fn);
/* 滚动条的宽度（页面竖着滚时有，平时没有）。要在改任何样式之前读：写了以后再读，会强制把改过的样式重算一遍 */
function scrollbarWidth() {
  return window.innerWidth - document.documentElement.clientWidth;
}
/* 全屏时锁住页面滚动：把 overflow-y 换成 hidden。页面不预留滚动条的位置，平时桌面正好占满、没有滚动条；
   窗口矮到桌面要竖着滚（有滚动条）时，锁的时候滚动条没了，桌面会变宽、卡片横移，所以按滚动条的宽度（gap，锁之前读好）补一条右边的空（--lock-gutter，样式见 desk.css），桌面不动。
   没有滚动条（平时）就不写：--lock-gutter 是继承的自定义属性，哪怕写的是 0，整个文档的每个元素也都要重算样式 */
function lockScroll(on: boolean, gap = 0) {
  const root = document.documentElement;
  if (on) {
    if (gap > 0) root.style.setProperty('--lock-gutter', gap + 'px');
  } else root.style.removeProperty('--lock-gutter');
  root.style.overflowY = on ? 'hidden' : '';
}
function landingRect(face: Face | null) {
  setLifted(null);
  const r = face ? rectOf(face.el.getBoundingClientRect()) : null;
  return face && r && onScreen(r) && !occluded(face, r) ? r : null;
}
const winEls = () => [...document.querySelectorAll('#fs-stage > .w')] as HTMLElement[];
const curWin = () => {
  const ws = winEls();
  return ws[ws.length - 1] || null;
};
const cardOf = (w: HTMLElement) => w.querySelector(':scope > .w-card') as HTMLElement;

/* 暗层：不跟矩形走的东西，跟着进度走。open 为真时进度 0 在桌面、1 在全屏；关闭时反过来。
   顶栏中间的标签条（shell/TopTabs.tsx）不在这里：它看有没有开着的全屏，自己过渡 */
function fsDrivers(open: boolean) {
  const dim = document.getElementById('fs-dim')!;
  dim.style.willChange = 'opacity';
  /* h：0 在桌面、1 在全屏 */
  return (p: number) => {
    dim.style.opacity = String(open ? p : 1 - p);
  };
}
function startFade(to: 0 | 1, ms: number, done: () => void) {
  const dim = document.getElementById('fs-dim')!,
    win = document.getElementById('fs-win')!;
  const a = animate([dim, win], { opacity: to ? [0, 1] : [1, 0] }, { duration: ms / 1000 });
  a.finished.then(done, done);
}
/* 藏起来：不画、点不到、Tab 走不进、不在无障碍树里，版面不动：里面所有东西的大小都不变。
   不用 display: none：它让还没卸载的窗口里每个 ResizeObserver 都收到 0×0，时间线（VirtualLog）当场清掉位置记忆、把没看到的消息标成已读。
   用 content-visibility: hidden 加 inert：前者只改这一个元素的样式，里面不排版、不画，交接那一帧不比 display: none 重；
   visibility: hidden 是继承的，整棵子树的样式要重算一遍，交接那一帧更重，只在不支持前者的浏览器里退回用它。
   藏的是整个全屏层或整个窗口；退回用 visibility 时，里面写了 visibility: visible 的子元素会在藏着的时候露出来，新加的别这样写（现在没有） */
function hide(el: HTMLElement) {
  if (CSS.supports('content-visibility', 'hidden')) el.style.contentVisibility = 'hidden';
  else el.style.visibility = 'hidden';
  el.inert = true;
}
/* 形变交接之后的尾巴：交接那一帧只做看得见的事，要走的窗口（关闭走完整个全屏层，切换、改道走旧的那个）藏起来代替卸载；
   看不见的活一帧一块做完，每块都不挤在交接那一帧里。
   关闭：卸载全屏层 → 去 fs-open（桌面卡片的入场、循环动画从这一块起）→ 解锁滚动 → 星空放开；切换：卸载旧窗口。
   卸载排在前面：藏着的全屏层还挂着时去 fs-open，它里面的元素也要跟着重算一遍样式，那一帧的任务更大；
   解锁排在卸载之后：页面有滚动条时，解锁会让全屏层变窄，没卸载的话藏着的窗口里的东西会跟着重排、重报一遍位置（退回 visibility 的浏览器里）。
   新的形变（openFull、closeFull；切换经 openFull 进来）起头先 flushTail 同步做完（不然新窗口会挂进还藏着的窗口旁边，量窗口位置也会量到它）；
   页面藏起来、rAF 停了也有计时器兜底 */
let tail: (() => void)[] = [];
let tailFrame = 0;
let tailTimer: ReturnType<typeof setTimeout> | undefined;
/* 每一块各自包起来：一块抛错，后面的照做（比如卸载抛错，星空不能因此一直停着） */
function runStep(f: () => void) {
  try {
    f();
  } catch (e) {
    console.error(e);
  }
}
function pumpTail() {
  tailFrame = requestAnimationFrame(() => {
    tailFrame = 0;
    const f = tail.shift();
    if (f) runStep(f);
    if (tail.length) pumpTail();
    else clearTimeout(tailTimer);
  });
}
function flushTail() {
  cancelAnimationFrame(tailFrame);
  tailFrame = 0;
  clearTimeout(tailTimer);
  const q = tail;
  tail = [];
  for (const f of q) runStep(f);
}
function startTail(steps: (() => void)[]) {
  flushTail();
  tail = steps;
  pumpTail();
  tailTimer = setTimeout(flushTail, 400);
}
/* 整页出错兜底以后：全屏层、形变层连同里面的元素都被 React 拿掉了，把全屏和形变留下的状态清掉，回到桌面。
   要在下一帧之前调，不然还在走的形变找不到元素。这里在提交阶段里跑，不能 flushSync，尾巴直接扔掉 */
export function resetFull() {
  cancelAnimationFrame(tailFrame);
  clearTimeout(tailTimer);
  tail = [];
  for (const m of morphStore.get().list) m.dead = true;
  morphStore.set((s) => ({ list: [], rev: s.rev + 1 }));
  fsMorph = null;
  ++fsSeq;
  setLifted(null);
  litFreed();
  desk.set({ full: null, fsWins: [] });
  document.body.classList.remove('fs-open');
  lockScroll(false);
  sky.hold(false);
}
function finishClose(seq: number) {
  if (seq !== fsSeq || desk.get().full) return;
  const fs = document.getElementById('fs');
  if (fs) hide(fs);
  litFreed();
  setLifted(null);
  const ok = () => seq === fsSeq && !desk.get().full;
  startTail([
    () => ok() && flushSync(() => desk.set({ fsWins: [] })),
    () => ok() && document.body.classList.remove('fs-open'),
    () => ok() && lockScroll(false),
    () => ok() && sky.hold(false),
  ]);
}
/* 打开走完、切换走完：留下 keep 那个窗口，别的藏起来，卸载放进尾巴。没有要走的（普通的打开）就什么都不用做 */
function keepOnly(keep: number) {
  for (const w of winEls()) {
    if (Number(w.dataset.key) === keep) unmorphSoft(w);
    else hide(w);
  }
  stageEl().classList.remove('is-switching');
  if (desk.get().fsWins.some((x) => x.key !== keep))
    startTail([
      () => flushSync(() => desk.set({ fsWins: desk.get().fsWins.filter((x) => x.key === keep) })),
    ]);
}

export function openFull(id: string, params?: FullParams): void {
  if (!getDef(id)) return;
  flushTail();
  const s = desk.get();
  if (s.full) {
    if (s.full.id === id) {
      if (params) {
        const wins = desk.get().fsWins;
        desk.set({
          full: { ...s.full, params },
          fsWins: wins.map((w, i) => (i === wins.length - 1 ? { ...w, params } : w)),
        });
      }
      return;
    }
    return switchFull(id, params);
  }
  fsOpenedAt = performance.now();
  /* 关到一半又打开：外框从此刻的位置退回全屏（反向），不跳；打开到一半被关、正在退回时又点开，也是掉头往全屏走。
     打开的是别的部件：先退回全屏，退回去之后再切换过去 */
  if (fsMorph && !fsMorph.dead && (fsMorph.kind === 'close' || fsMorph.kind === 'open')) {
    const m = fsMorph;
    const seq = ++fsSeq;
    const full = { id: m.id, params: m.id === id ? params || {} : {}, seq };
    desk.set({ full });
    setDir(m, m.kind === 'close' ? 0 : 1);
    /* 排着的切换只在全屏状态没再变过时才做：退回途中又关了、或经标签条切去了别的部件，再切过去就和用户刚做的相反 */
    if (m.id !== id) afterFsMorph(() => desk.get().full === full && openFull(id, params));
    return;
  }
  const seq = ++fsSeq;
  const anim = motionOn();
  const face = deskFace(id);
  /* 起点取卡片（.w-card）此刻的矩形 */
  let S = face ? rectOf(face.inner.getBoundingClientRect()) : null;
  if (!face || !onScreen(S) || occluded(face, S!)) S = null;
  const from = S && face ? frameAt(face.inner, S) : null;
  const key = ++fsKey;
  const clone = S && anim && face ? cloneFace(face, S) : null;
  const gap = scrollbarWidth();
  /* fs-open 一加，styles/app.css 里按类名的那条规则就把桌面（.app）里循环不停的动画停下，一去就接着走（开发模式下 dev/loop-anim-check.ts 查漏） */
  document.body.classList.add('fs-open');
  lockScroll(true, gap);
  sky.hold(true);
  flushSync(() =>
    desk.set({
      full: { id, params: params || {}, seq },
      fsWins: [{ key, id, params: params || {} }],
    }),
  );
  if (face)
    setLifted(
      S ? face.el : null,
    ); /* 被挡住、不从它那里长出来时不藏它：露在外面的那一截不会在第一帧突然消失 */
  document.getElementById('fs-win')!.focus({ preventScroll: true });
  if (!anim) {
    startFade(1, 180, () => {});
    return;
  }
  const w = curWin()!;
  const card = cardOf(w);
  const F = rectOf(w.getBoundingClientRect());
  const to = frameAt(card, F);
  const A = from || frameAt(card, shrinkRect(F, 0.9), 0);
  w.classList.add('is-morphing');
  const layers: LayerSpec[] = [lay(w, F, 'in', { tgt: card, blur: 12 })];
  if (clone && face) {
    clone.dataset.clone = '1';
    layers.push(lay(clone, S!, 'out'));
  }
  const dr = fsDrivers(true);
  const rec = startMorph({
    id,
    dur: DUR_MORPH,
    A,
    B: to,
    layers,
    drivers: [dr],
    kind: 'open',
    settle: (dir) => settleFs(rec, dir),
  });
  fsInfo.set(rec, { startKey: null, startId: null, endKey: key, endId: id, waiters: [] });
  fsMorph = rec;
}

/* 打开的形变退回起点（打开到一半又关、一路退回），副本拿掉、桌面上的真卡片露出来：副本停在入场的样子（复制那一刻鼠标在卡片上），
   而形变一开始真卡片的入场就被 lit.ts 拿掉了，露出来的是平时的样子，光和亮边当场暗一档。
   副本带着入场的，真卡片也带着入场状态出现（这一帧不走过渡）；之后 lit.ts 按鼠标此刻的位置重算：还在上面就保持，移开了就平滑退场。
   在 settleFs 里调（副本还没拿掉，和露出真卡片是同一个任务，同一帧） */
function revealLit(m: MorphRec) {
  if (desk.get().full) return; // 没有真的退出来（又打开了）
  for (const L of m.layers) {
    if (L.el.dataset.clone !== '1' || !cardOf(L.el)?.hasAttribute('data-lit-in')) continue;
    const face = deskFace(L.el.dataset.id ?? '');
    if (face) enterAtOnce(face.el, face.inner);
  }
}

/* 一次全屏形变里涉及的窗口：起点那个（打开时没有）、终点那个。中途改道会有第三个，终点换成它 */
interface FsInfo {
  startKey: number | null;
  startId: string | null;
  endKey: number;
  endId: string;
  waiters: (() => void)[];
}
const fsInfo = new WeakMap<MorphRec, FsInfo>();
const stageEl = () => document.getElementById('fs-stage')!;
/* 到达一端：dir 为 1 留下终点那个窗口，为 0 留下起点那个（打开的起点是「没有」，也就是整个关掉） */
function settleFs(m: MorphRec, dir: 0 | 1) {
  const info = fsInfo.get(m)!;
  /* 交接那一帧不强制读样式：留下的窗口去 is-morphing 用 unmorphSoft，要走的窗口（关闭走完、打开退回起点、切换里旧的那个）藏起来，不用管它的边框和阴影 */
  if (m.kind === 'close') {
    fsMorph = null;
    if (dir === 1) finishClose(fsSeq);
    else for (const w of winEls()) unmorphSoft(w);
  } else if (m.kind === 'open') {
    fsMorph = null;
    if (dir === 1) keepOnly(info.endKey);
    else {
      revealLit(m);
      finishClose(fsSeq);
    }
  } else {
    fsMorph = null;
    keepOnly(dir === 1 ? info.endKey : info.startKey!);
  }
  for (const f of info.waiters) f();
}

export function closeFull() {
  const f = desk.get().full;
  if (!f)
    return fsMorph && !fsMorph.dead && fsMorph.kind === 'close'
      ? new Promise<void>((res) => fsInfo.get(fsMorph!)!.waiters.push(res))
      : Promise.resolve();
  /* 打开到一半（含中途改道过的）又关：外框从此刻的位置退回桌面（反向），不跳。
     全屏里的时间线刚挂上、位置就是卡片的，不用交给卡片（交了反而可能让卡片动一下）：只把它记的位置作废，免得下次打开用了过期的 */
  /* 关到一半又点开、正在掉头往全屏走时又关（形变还是关闭的那一个，而全屏开着）：同样原路掉头。另起一个关闭的话，窗口会先跳到全屏大小 */
  if (fsMorph && !fsMorph.dead && (fsMorph.kind === 'open' || fsMorph.kind === 'close')) {
    handFullPlaceToCard(false);
    desk.set({ full: null });
    ++fsSeq;
    const m = fsMorph;
    setDir(m, m.kind === 'open' ? 0 : 1);
    return new Promise<void>((res) => fsInfo.get(m)!.waiters.push(res));
  }
  /* 切换到一半又关：先退回起点那个窗口，退回去之后再关 */
  if (fsMorph && !fsMorph.dead && fsMorph.kind === 'switch') {
    const m = fsMorph;
    const info = fsInfo.get(m)!;
    const w = desk.get().fsWins.find((x) => x.key === info.startKey);
    const full = { id: info.startId!, params: w?.params || {}, seq: f.seq };
    desk.set({ full });
    setDir(m, 0);
    return new Promise<void>((res) =>
      afterFsMorph(() => {
        /* 排着的关只在全屏状态没再变过时才做：退回途中经标签条切去了别的部件、或又关了一次（那一次自己排着关），
           再关就和用户最后一下相反 */
        if (desk.get().full === full) closeFull().then(res);
        else res();
      }),
    );
  }
  flushTail();
  /* 「会话」的时间线：全屏里看着的位置交给卡片，卡片的时间线在这一次提交里摆过去；形变复制卡片是在后面，复制的就是摆好的样子。
     要在 desk.set 前面做：这时桌面上还有全屏，卡片的时间线不算看得见的那个，摆的过程中不会标已读 */
  flushSync(() => handFullPlaceToCard());
  desk.set({ full: null });
  const seq = ++fsSeq;
  if (!motionOn()) {
    return new Promise<void>((res) =>
      startFade(0, 160, () => {
        finishClose(seq);
        res();
      }),
    );
  }
  const face = deskFace(f.id);
  const T = landingRect(face);
  setLifted(
    T && face ? face.el : null,
  ); /* 落不到它上面时不藏它：露在外面的那一截一直看得见，不会在最后一帧突然出现 */
  const w = curWin()!;
  const card = cardOf(w);
  const F = rectOf(w.getBoundingClientRect());
  const A = frameAt(card, F);
  const B = T && face ? frameAt(face.inner, T) : frameAt(card, shrinkRect(F, 0.9), 0);
  const clone = T && face ? cloneFace(face, T) : null;
  w.classList.add('is-morphing');
  const layers: LayerSpec[] = [lay(w, F, 'out', { tgt: card, blur: T ? 12 : 8 })];
  if (clone && face) {
    clone.dataset.clone = '1';
    layers.push(lay(clone, T!, 'in'));
  }
  const dr = fsDrivers(false);
  const p = new Promise<void>((res) => {
    const rec: MorphRec = startMorph({
      id: f.id,
      dur: DUR_MORPH,
      A,
      B,
      layers,
      drivers: [dr],
      kind: 'close',
      settle: (dir) => {
        settleFs(rec, dir);
      },
    });
    fsInfo.set(rec, { startKey: null, startId: null, endKey: 0, endId: f.id, waiters: [res] });
    fsMorph = rec;
  });
  return p;
}
/* 全屏里用顶部图标切换：外框不动（底色在两个部件之间过渡），旧内容略微缩小、变糊淡出，新内容从略小一点长到原样、从模糊里淡入。
   形变还在走时再点图标：不先跳到终点，而是从此刻的状态改去新的目标（redirectFull） */
function switchFull(id: string, params?: FullParams): void {
  const old = desk.get().full;
  if (!old) return openFull(id, params);
  if (fsMorph && !fsMorph.dead && (fsMorph.kind === 'open' || fsMorph.kind === 'switch'))
    return redirectFull(fsMorph, id, params);
  const oldWin = curWin();
  const key = ++fsKey;
  flushSync(() =>
    desk.set({
      full: { id, params: params || {}, seq: old.seq },
      fsWins: [...desk.get().fsWins, { key, id, params: params || {} }],
    }),
  );
  const face = deskFace(id);
  setLifted(landingRect(face) && face ? face.el : null);
  const nw = curWin()!;
  const stage = stageEl();
  if (!motionOn() || !oldWin) {
    const done = () => {
      desk.set({ fsWins: desk.get().fsWins.filter((x) => x.key === key) });
      unmorph(nw);
      stage.classList.remove('is-switching');
    };
    const a = oldWin
      ? animate(oldWin, { opacity: [1, 0] }, { duration: 0.16 }).finished
      : Promise.resolve();
    const b = animate(nw, { opacity: [0, 1] }, { duration: 0.16 }).finished;
    Promise.all([a, b]).then(done, done);
    return;
  }
  const F = rectOf(nw.getBoundingClientRect());
  const oCard = cardOf(oldWin),
    nCard = cardOf(nw);
  const A = frameAt(oCard, F),
    B = frameAt(nCard, F);
  oldWin.classList.add('is-morphing');
  nw.classList.add('is-morphing');
  stage.classList.add('is-switching');
  const layers: LayerSpec[] = [
    lay(oldWin, F, 'out', {
      tgt: oCard,
      blur: 8,
      win: [0.05, 0.6],
      at: (g) => shrinkRect(F, 1 - SWITCH_K * g),
    }),
    lay(nw, F, 'in', {
      tgt: nCard,
      blur: 10,
      win: [0.1, 0.72],
      at: (g) => shrinkRect(F, 1 - SWITCH_K * (1 - g)),
    }),
  ];
  const startKey = desk.get().fsWins.find((x) => x.id === old.id && x.key !== key)?.key ?? null;
  const rec: MorphRec = startMorph({
    id,
    dur: DUR_MORPH,
    A,
    B,
    layers,
    drivers: [],
    kind: 'switch',
    settle: (dir) => settleFs(rec, dir),
  });
  fsInfo.set(rec, {
    startKey,
    startId: old.id,
    endKey: key,
    endId: id,
    waiters: [],
  });
  fsMorph = rec;
}
const SWITCH_K = 0.015;

/* 形变还在走时点了图标条：不跳到终点，从此刻的状态改去新的目标。
   - 点的是起点那个窗口（切换到一半）：原路退回；点的是现在要去的：掉头再去；
   - 点的是第三个：加上它的窗口，从此刻的进度起淡入（模糊里长出来），原来「要去的」那个从此刻起淡出；外框、暗层接着往全屏走，
     全部由同一个进度 p 带着，所以反向、再改道都还是原路平滑 */
function redirectFull(m: MorphRec, id: string, params?: FullParams) {
  const info = fsInfo.get(m)!;
  const cur = desk.get().full!;
  const winParams = (key: number | null) =>
    desk.get().fsWins.find((x) => x.key === key)?.params || {};
  if (m.kind === 'switch' && id === info.startId) {
    desk.set({ full: { id, params: winParams(info.startKey), seq: cur.seq } });
    setDir(m, 0);
    return;
  }
  if (id === info.endId) {
    desk.set({ full: { id, params: params || winParams(info.endKey), seq: cur.seq } });
    setDir(m, 1);
    return;
  }
  const p0 = Math.min(1, Math.max(0, m.p));
  const key = ++fsKey;
  flushSync(() =>
    desk.set({
      full: { id, params: params || {}, seq: cur.seq },
      fsWins: [...desk.get().fsWins, { key, id, params: params || {} }],
    }),
  );
  const face = deskFace(id);
  setLifted(landingRect(face) && face ? face.el : null);
  const nw = curWin()!;
  const F = rectOf(nw.getBoundingClientRect());
  const nCard = cardOf(nw);
  nw.classList.add('is-morphing');
  nw.style.willChange = 'transform';
  nCard.style.willChange = 'opacity, filter';
  stageEl().classList.add('is-switching');
  for (const L of m.layers) if (L.role === 'in') (L.fades ||= []).push(p0);
  m.layers.push(
    lay(nw, F, 'in', {
      tgt: nCard,
      blur: 10,
      win: [0.1, 0.72],
      from: p0,
      at: (g) => shrinkRect(F, 1 - SWITCH_K * (1 - g)),
    }),
  );
  m.id = id;
  info.endKey = key;
  info.endId = id;
  applyNow();
  /* 接着往终点走；已经快到终点了就把剩下的重新排一遍时长（不短于 180 ms，带着此刻的速度），免得新旧两个窗口在最后几帧里一下子换完 */
  if (m.dir === 1) glide(m);
  else setDir(m, 1);
}

/* 点窗口外面（变暗的桌面、四周的边距）退出全屏。按下和松开都要在外面，窗口按它此刻画出来的大小算。
   打开、切换途中也行，和这时按 Esc 一样（closeFull）。只有打开的头 200 毫秒（OPEN_GRACE_MS，按真实时间，不按形变的进度）里按下的不算：
   点「全屏」手快多点了一下，第二下可能落在窗口外面，刚打开就被关掉。动画关掉时没有途中，不设这一段。
   关到一半（暗层还在、桌面的卡片被盖着）点在某张卡片的「全屏」钮原来的位置：和点这个钮一样，掉头往那张卡片的全屏走（openFull 管反向）；点在别的地方不理 */
let fsPress: number | null = null;
let fsReopen = false;
const fsOutside = (t: Element | null) =>
  !!(t && t.closest && t.closest('#fs') && !t.closest('#fs-stage > .w'));
/* 这次按下是不是紧跟着「打开」、要当作多点的那一下 */
const fsTooSoon = (e: PointerEvent) => fsBusy() && e.timeStamp - fsOpenedAt < OPEN_GRACE_MS;
const fsClosing = () => !desk.get().full && !!fsMorph && !fsMorph.dead && fsMorph.kind === 'close';
/** 点的位置落在哪张桌面卡片的「全屏」钮上（标题栏最右边的那个钮）；不在任何一张的钮上是 null。
    点卡片的其他地方不进全屏，关到一半掉头也一样只认这个钮 */
function fullButtonAt(x: number, y: number): string | null {
  for (const id of DESK_IDS) {
    const btn = deskFace(id)?.el.querySelector('.dk-btns > button:last-child');
    if (!btn) continue;
    const r = btn.getBoundingClientRect();
    if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return id;
  }
  return null;
}
export const fsPointer = {
  down(e: PointerEvent) {
    fsReopen = e.button === 0 && fsClosing();
    fsPress = fsReopen
      ? e.pointerId
      : desk.get().full && e.button === 0 && !fsTooSoon(e) && fsOutside(e.target as Element)
        ? e.pointerId
        : null;
  },
  up(e: PointerEvent) {
    const p = fsPress;
    const reopen = fsReopen;
    fsPress = null;
    fsReopen = false;
    if (p === null || p !== e.pointerId) return;
    if (reopen) {
      const id = fsClosing() ? fullButtonAt(e.clientX, e.clientY) : null;
      if (id) openFull(id);
      return;
    }
    if (!desk.get().full) return;
    if (!fsOutside(document.elementFromPoint(e.clientX, e.clientY))) return;
    closeFull();
  },
  cancel() {
    fsPress = null;
    fsReopen = false;
  },
};
