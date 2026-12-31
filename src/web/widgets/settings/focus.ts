import { useEffect, useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';

/* 设置里的焦点：点的东西做完就没了（撤销、重试、保存条、移除一行）时，焦点交给旁边的控件，不落到页面上 */

/** 能拿焦点的 */
export const HIT =
  'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), [tabindex="0"]';

type Find = () => HTMLElement | null | undefined;

const lost = () => {
  const at = document.activeElement;
  return !at || at === document.body || !!at.closest('[inert]') || !at.isConnected;
};

/**
 * 焦点在 from 上，它过一会儿可能没了（存完换成别的钮）。没了以后调返回的函数：焦点没有别的去处时，交给 to 找到的。
 * 用鼠标点的不往输入框里送（会冒出光标，框也亮起来），给这一页自己
 */
export function holdFocus(from: Element, to: Find): () => void {
  const byKey = from.matches(':focus-visible');
  /* 保存条不在页里：给眼前的那一页 */
  const page =
    from.closest<HTMLElement>('.set-page') ??
    document.querySelector<HTMLElement>('.set-page[data-place="on"]');
  const give = () => {
    if (!lost()) return;
    const el = to();
    const wrong = !el?.isConnected || (!byKey && el.matches('input, textarea'));
    const target = wrong ? page : el;
    if (target && !target.closest('[inert]')) target.focus({ preventScroll: true });
  };
  return () => window.setTimeout(give, 0);
}
/** from 这就要没了 */
export const passFocus = (from: Element, to: Find) => holdFocus(from, to)();

/** 点了提示条上的钮（撤销），提示条跟着就没了：焦点回到点它以前在的地方，那里不在了就给眼前的这一页。整个窗口挂一份 */
export function useToastFocus() {
  useEffect(() => {
    let before: HTMLElement | null = null;
    const onFocus = (e: FocusEvent) => {
      const el = e.target as HTMLElement;
      if (!el.closest('.ll-toaster')) before = el;
    };
    const onClick = (e: MouseEvent) => {
      const btn = (e.target as Element).closest<HTMLElement>('.ll-toast-action');
      if (!btn) return;
      const back = before;
      const give = holdFocus(btn, () => back);
      btn.blur();
      give();
    };
    document.addEventListener('focusin', onFocus);
    document.addEventListener('click', onClick);
    return () => {
      document.removeEventListener('focusin', onFocus);
      document.removeEventListener('click', onClick);
    };
  }, []);
}

/** 眼前这一页里某一项的输入框（没有时是钮）：查出来有误时带用户去改 */
export const focusKey = (name: string) =>
  document
    .querySelector<HTMLElement>(
      `.set-page[data-place="on"] [data-key="${name}"] :is(input, textarea, button)`,
    )
    ?.focus();

/** 一行里的控件（左边的状态字不算） */
export const controlIn = (row: Element | null) =>
  row?.querySelector<HTMLElement>(`.set-row-ctl > :not(.set-status):is(${HIT})`) ??
  row?.querySelector<HTMLElement>(`.set-row-ctl > :not(.set-status) :is(${HIT})`);

/**
 * 这个元素不见时（on 变成假，或者整个拿掉），焦点在它里面就交给 to 找到的；to 收到的是它所在的那一行。
 * 整个拿掉的要写在随它一起拿掉的组件里：写在外面的话，轮到这里时元素已经不在了
 */
export function useFocusHeir<T extends HTMLElement>(
  ref: RefObject<T | null>,
  to: (row: Element | null) => HTMLElement | null | undefined = controlIn,
  on = true,
) {
  const find = useRef(to);
  find.current = to;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!on || !el) return;
    const row = el.closest('.set-row, .set-field');
    return () => {
      const at = document.activeElement;
      if (at && el.contains(at)) passFocus(at, () => find.current(row));
    };
  }, [on, ref]);
}
