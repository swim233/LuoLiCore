/* 光亮一下的外壳判断、出错脉冲（面板自己的）。
   全屏打开期间（含进出的过渡）一律不亮：全屏窗口上不要；桌面上的被暗层盖着，攒到退出后再亮就成了迟到的 */
export const edgeSkip = (host: Element) =>
  document.body.classList.contains('fs-open') || !!host.closest('#fs');
const pulseTimers = new WeakMap<Element, ReturnType<typeof setTimeout>>();
export function pulse(el: Element | null | undefined) {
  if (!el) return;
  el.classList.remove('fx-err');
  void (el as HTMLElement).offsetWidth;
  el.classList.add('fx-err');
  clearTimeout(pulseTimers.get(el));
  pulseTimers.set(
    el,
    setTimeout(() => el.classList.remove('fx-err'), 1900),
  );
}
