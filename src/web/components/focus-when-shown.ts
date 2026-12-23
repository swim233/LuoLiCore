/* 从别处跳到设置里的某一处以后把焦点放过去：切页、读状态都要一会儿，逐帧等它出现并接得住焦点（窗口在形变中时是
   inert 的，focus() 不生效），最多等 2 秒；等不到就算了 */
export function focusWhenShown(find: () => HTMLElement | null | undefined) {
  const deadline = performance.now() + 2000;
  const seek = () => {
    const el = find();
    el?.scrollIntoView({ block: 'nearest' });
    el?.focus({ preventScroll: true });
    if ((!el || document.activeElement !== el) && performance.now() < deadline)
      requestAnimationFrame(seek);
  };
  requestAnimationFrame(seek);
}
