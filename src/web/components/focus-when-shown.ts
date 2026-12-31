/** 滚到看得见，只竖着滚它外面能滚的那几栏。不用 scrollIntoView：它连横的、连不该滚的外框一起滚，整页长开的途中里面的字会先竖后横地挪 */
function reveal(el: HTMLElement) {
  for (let box = el.parentElement; box; box = box.parentElement) {
    if (!/auto|scroll/.test(getComputedStyle(box).overflowY)) continue;
    const at = el.getBoundingClientRect();
    const top = box.getBoundingClientRect().top + box.clientTop;
    const above = at.top - top;
    const below = at.bottom - top - box.clientHeight;
    box.scrollTop += above < 0 ? above : Math.max(0, Math.min(above, below));
  }
}

/* 从别处跳到设置里的某一处以后把焦点放过去：切页、读状态都要一会儿，逐帧等它出现并接得住焦点（整页在形变中时是
   inert 的，focus() 不生效），最多等 2 秒；等不到就算了 */
export function focusWhenShown(find: () => HTMLElement | null | undefined) {
  const deadline = performance.now() + 2000;
  const seek = () => {
    const el = find();
    if (el) reveal(el);
    el?.focus({ preventScroll: true });
    if ((!el || document.activeElement !== el) && performance.now() < deadline)
      requestAnimationFrame(seek);
  };
  requestAnimationFrame(seek);
}
