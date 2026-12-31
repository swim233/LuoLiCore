import { motionOn } from '@luoli/ui/motion';
import { SLIDE_FOLLOW_TAU, sliderOf } from '@luoli/ui/slide';
import { revealBy } from './related-rules';

/** 记忆页的列表，也是滚动区 */
export const LIST = '.rl-list';
const listOf = (el: HTMLElement | null) => el?.closest<HTMLElement>(LIST) ?? null;
const padBottom = (list: HTMLElement) => parseFloat(getComputedStyle(list).paddingBottom) || 0;

/** 让一个元素整个落在列表的可见范围里（不用 scrollIntoView，那会把外面的容器也带着滚）。下一帧再量，返回取消的函数。
    onlyInView：它整个在可见范围外面时不滚 */
export function reveal(el: HTMLElement | null, onlyInView = false): () => void {
  const id = requestAnimationFrame(() => {
    const sc = listOf(el);
    if (!el || !sc) return;
    const pad = { top: 0, bottom: padBottom(sc) };
    const by = revealBy(el.getBoundingClientRect(), sc.getBoundingClientRect(), pad, onlyInView);
    if (by) sc.scrollTop += by;
  });
  return () => cancelAnimationFrame(id);
}

/** 刚加进来的最后一条：它一边长开，列表一边滚到它整个看得见（要滚多少按它长完算） */
export function followNew(list: HTMLElement) {
  requestAnimationFrame(() => {
    const row = [...list.querySelectorAll<HTMLElement>('.rl-fold')].at(-1);
    if (!row) return;
    const from = list.scrollTop;
    const pad = padBottom(list);
    const to = () => {
      const top = row.getBoundingClientRect().top - list.getBoundingClientRect().top;
      const end = top + list.scrollTop + row.firstElementChild!.getBoundingClientRect().height;
      return Math.max(from, end - list.clientHeight + pad);
    };
    if (motionOn()) sliderOf(list).to(to, { kind: 'exp', tau: SLIDE_FOLLOW_TAU });
    else list.scrollTop = to();
  });
}

/** 修改框关掉、一条被删以后，焦点放回这一行的钮，行没了就给列表。先调一次记下列表，等它没了再用返回的函数 */
export function focusBack(el: HTMLElement | null) {
  const list = listOf(el);
  return (find?: string) =>
    requestAnimationFrame(() => {
      const to = (find && list?.querySelector<HTMLElement>(find)) || list;
      to?.focus({ preventScroll: true });
    });
}
/** 焦点掉到页面上、或者还在快收掉的提示条里才放：人已经去了别处就不动 */
export function focusIfLost(find: () => HTMLElement | null | undefined) {
  requestAnimationFrame(() => {
    const at = document.activeElement;
    if (at === document.body || at?.closest('.ll-toast')) find()?.focus({ preventScroll: true });
  });
}
export const actOf = (ref: string, which: 'edit' | 'delete') =>
  `[data-ref="${CSS.escape(ref)}"] [data-act="${which}"]`;
