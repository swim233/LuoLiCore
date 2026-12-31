import { SOFT, softSteps } from '@luoli/ui/easing';
import { motionOn } from '@luoli/ui/motion';

/* 左列的行和选中的底怎么动。版面先到位（行按次序排好，底写 top），再从原来画着的地方用一次性的平移滑过来，停下以后不留 transform：
   - 换了次序、筛掉了别的：留下的行滑到新位置，底跟着选中的那一行；
   - 新出现的从下面 14 上来淡入；没有了的留在原处淡出，占着位置的是一份脱离了版面的（data-out）；
   - 选中的那一行没有了：底也留在原处淡出，淡完收起来。它一直占着位置的话会把列表撑高，能滚出一屏空白；
   - 路上又变了：从此刻画着的地方接着走，不跳；
   - 会话再多也只动看得见的：起点、终点在外面的，从列表的边上进来、到边上为止。
   行高是定死的（styles/sessions.css 的 .li-wrap），位置都按次序算，不逐行读版面 */

/** 一行 64 加行之间的 2 */
const PITCH = 66;
const RISE = 14;
const FADE_MS = 200;
/** 底和行一起记在「正在淡出的」里，用这个名字；会话的编号不会是空的 */
const MARK = '';

export interface ListView {
  /** 看得见的行，从上到下 */
  ids: readonly string[];
  selected: string | null;
  /** 筛选或搜索变了：列表回到顶上 */
  refiltered: boolean;
}

const same = (a: readonly string[], b: readonly string[]) =>
  a === b || (a.length === b.length && a.every((x, i) => x === b[i]));

export function createListSlide(list: HTMLElement, scroller: HTMLElement) {
  const mark = list.querySelector<HTMLElement>('.ls-mark')!;
  let ids: readonly string[] | null = null;
  let markAt = -1;
  /* 提交以后内容可能短了，浏览器会把滚动位置收回来；要的是用户刚才看着的那个 */
  let scroll = scroller.scrollTop;
  const onScroll = () => {
    scroll = scroller.scrollTop;
  };
  scroller.addEventListener('scroll', onScroll, { passive: true });

  /* 正在动的：从多少走到多少。此刻走到哪从动画的进度算，不读样式：刚被筛掉的行已经没有盒子，读出来的平移是 0 */
  interface Run {
    run: Animation;
    from: number;
    to: number;
  }
  const sliding = new Map<HTMLElement, Run>();
  const rising = new Map<HTMLElement, Run>();
  const leaving = new Map<string, Run & { el: HTMLElement; y: number; done: () => void }>();
  const now = (r: Run | undefined, rest: number) => {
    if (!r) return rest;
    const p = r.run.effect?.getComputedTiming().progress ?? 1;
    return r.from + (r.to - r.from) * p;
  };
  const shiftOf = (el: HTMLElement) => now(sliding.get(el), 0);

  const play = (
    runs: Map<HTMLElement, Run>,
    el: HTMLElement,
    from: number,
    to: number,
    frames: Keyframe[],
    timing: KeyframeAnimationOptions,
  ) => {
    stop(runs, el);
    const run = el.animate(frames, timing);
    runs.set(el, { run, from, to });
    run.onfinish = () => {
      if (runs.get(el)?.run === run) runs.delete(el);
    };
  };
  const stop = (runs: Map<HTMLElement, Run>, el: HTMLElement) => {
    runs.get(el)?.run.cancel();
    runs.delete(el);
  };
  const slide = (el: HTMLElement, from: number, to: number) => {
    const dpr = window.devicePixelRatio || 1;
    to = Math.round(to * dpr) / dpr;
    if (Math.abs(from - to) < 0.5) return stop(sliding, el);
    const end = to ? `translateY(${to}px)` : 'none';
    play(sliding, el, from, to, [{ transform: `translateY(${from}px)` }, { transform: end }], {
      duration: SOFT.ms,
      easing: softSteps(from - to),
    });
  };
  const FADE = { duration: FADE_MS, easing: 'ease' };
  /* 终点不写：是样式里的，底在整页开着时本来就淡一档 */
  const appear = (el: HTMLElement, from: number) =>
    play(rising, el, from, 1, [{ opacity: from }, {}], FADE);

  /** 留在原处淡出。y 是在列表里的位置，from 是此刻多亮 */
  const leave = (id: string, el: HTMLElement, y: number, from = now(rising.get(el), 1)) => {
    stop(sliding, el);
    stop(rising, el);
    const gone = !el.isConnected;
    if (gone) list.append(el);
    el.setAttribute('data-out', '');
    el.inert = true;
    el.style.top = `${y}px`;
    const run = el.animate([{ opacity: from }, { opacity: 0 }], FADE);
    const done = () => {
      run.cancel();
      leaving.delete(id);
      el.removeAttribute('data-out');
      el.inert = false;
      el.style.top = '';
      if (el === mark) mark.setAttribute('data-none', '');
      if (gone) el.remove();
    };
    run.onfinish = done;
    leaving.set(id, { el, y, run, from, to: 0, done });
  };
  /** 全部停在终点 */
  const settle = () => {
    for (const el of [...sliding.keys()]) stop(sliding, el);
    for (const el of [...rising.keys()]) stop(rising, el);
    for (const { done } of [...leaving.values()]) done();
  };

  /** 版面已经换成 next 了：摆好底和滚动位置，再从原来的地方滑过来。rowOf 给出一行的元素（刚被拿掉的也要有）；still 是不要入场的行 */
  function update(
    next: ListView,
    rowOf: (id: string) => HTMLElement | undefined,
    still: (id: string) => boolean,
  ) {
    const was = ids;
    const at = next.selected === null ? -1 : next.ids.indexOf(next.selected);
    if (was && !next.refiltered && same(was, next.ids) && at === markAt) return;
    const before = new Map(was?.map((id, i) => [id, i]));
    const after = new Map(next.ids.map((id, i) => [id, i]));
    const from = scroll;
    if (next.refiltered) scroller.scrollTop = 0;
    else if (was && from > 0 && !same(was, next.ids)) {
      /* 往下翻着的时候来了新消息：眼前最上面的那一行不动。挪到上面去的那一行自己不算 */
      const seen = was.slice(Math.floor(from / PITCH)).filter((id) => after.has(id));
      const stay = seen.find((id) => after.get(id)! >= before.get(id)!) ?? seen[0];
      if (stay) scroller.scrollTop = from + (after.get(stay)! - before.get(stay)!) * PITCH;
    }
    const to = (scroll = scroller.scrollTop);
    ids = next.ids;
    /* 还在淡出的钉在列表里，滚动位置一换它们会跟着跳：补回来，眼前的位置不动 */
    if (from !== to)
      for (const l of leaving.values()) {
        l.y += to - from;
        l.el.style.top = `${l.y}px`;
      }

    const lo = -4 * PITCH; // 列表上面还有头那么高的一截
    const hi = scroller.clientHeight;
    const seen = (y: number) => y > lo && y < hi;
    const edge = (y: number) => Math.min(hi, Math.max(lo, y));
    const move = (el: HTMLElement, i: number, j: number) => {
      if (i === j && from === to) return;
      const y0 = i * PITCH - from + shiftOf(el);
      const y1 = j * PITCH - to;
      if (seen(y0) || seen(y1)) slide(el, edge(y0) - y1, edge(y1) - y1);
      else stop(sliding, el);
    };

    const on = was !== null && motionOn();
    if (!on) settle();
    else {
      was.forEach((id, i) => {
        const el = after.has(id) ? undefined : rowOf(id);
        if (!el) return;
        const y = i * PITCH - from + shiftOf(el);
        if (seen(y)) leave(id, el, y + to);
        else stop(sliding, el);
      });
      next.ids.forEach((id, j) => {
        const el = rowOf(id);
        if (!el) return;
        const i = before.get(id);
        if (i !== undefined) return move(el, i, j);
        const y = j * PITCH - to;
        const back = leaving.get(id);
        if (back) {
          /* 还没淡完又要了：从那里接着来 */
          const top = back.y - to;
          const opacity = now(back, 0);
          back.done();
          if (seen(y) || seen(top)) {
            slide(el, edge(top) - y, edge(y) - y);
            appear(el, opacity);
          }
        } else if (seen(y) && !still(id)) {
          slide(el, RISE, 0);
          appear(el, 0);
        }
      });
    }

    if (at >= 0) {
      const y = at * PITCH - to;
      const back = leaving.get(MARK);
      if (back) {
        const top = back.y - to;
        const opacity = now(back, 0);
        back.done();
        slide(mark, edge(top) - y, edge(y) - y);
        appear(mark, opacity);
      } else if (on && markAt >= 0) move(mark, markAt, at);
      else {
        stop(sliding, mark);
        if (on) appear(mark, 0);
      }
      mark.style.top = `${at * PITCH}px`;
      mark.removeAttribute('data-none');
    } else if (markAt >= 0) {
      const y = markAt * PITCH - from + shiftOf(mark);
      if (on && seen(y)) leave(MARK, mark, y + to, Number(getComputedStyle(mark).opacity));
      else {
        stop(sliding, mark);
        stop(rising, mark);
        mark.style.top = '';
        mark.setAttribute('data-none', '');
      }
    }
    markAt = at;
  }

  return {
    /** 换版面之前叫一次。淡出的行走了以后能滚的变短，浏览器会自己收滚动位置，滚动事件晚一帧才到：这时读真的 */
    peek() {
      if (leaving.size) scroll = scroller.scrollTop;
    },
    update,
    dispose() {
      scroller.removeEventListener('scroll', onScroll);
      settle();
    },
  };
}
