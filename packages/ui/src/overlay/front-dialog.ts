import { createStore } from '../store';

/* 眼前开着的那一扇对话框：最上面的、已经停稳的。刚打开还在淡入的不算，开始关了马上不算。
   提示条要对着眼前那一层（面板的 shell/toast-place.ts），正在来、正在走的窗后面还看得见别的，不能当成眼前的 */
export const frontDialog = createStore<{ el: HTMLElement | null }>({ el: null });
const open: HTMLElement[] = [];

/** 挂在对话框的定位容器上的 ref */
export function trackDialog(view: HTMLElement | null) {
  const el = view?.querySelector<HTMLElement>('.ll-dialog');
  if (!el) return;
  let raf = 0;
  const put = (on: boolean) => {
    const at = open.indexOf(el);
    if (on === at >= 0) return;
    if (on) open.push(el);
    else open.splice(at, 1);
    frontDialog.set({ el: open.at(-1) ?? null });
  };
  const check = () => {
    cancelAnimationFrame(raf);
    if (!el.hasAttribute('data-open') || el.hasAttribute('data-ending-style')) return put(false);
    const still = !el.hasAttribute('data-starting-style') && !el.getAnimations().length;
    if (still) put(true);
    else raf = requestAnimationFrame(check);
  };
  const mo = new MutationObserver(check);
  mo.observe(el, { attributeFilter: ['data-open', 'data-ending-style'] });
  /* 晚一帧再看：刚挂上时淡入还没开始，看着像已经停了 */
  raf = requestAnimationFrame(check);
  return () => {
    cancelAnimationFrame(raf);
    mo.disconnect();
    put(false);
  };
}
