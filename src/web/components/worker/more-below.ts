/* 滚动区下面还有没显示出来的内容时挂 data-more，样式据此让底部淡出。用作 ref */
export function moreBelow(el: HTMLElement | null) {
  if (!el) return;
  const check = () =>
    el.toggleAttribute('data-more', el.scrollHeight - el.scrollTop - el.clientHeight > 1);
  const size = new ResizeObserver(check);
  size.observe(el);
  const content = new MutationObserver(check);
  content.observe(el, { childList: true, subtree: true });
  el.addEventListener('scroll', check, { passive: true });
  /* 收起一行走完以后内容才变矮 */
  el.addEventListener('transitionend', check);
  check();
  return () => {
    size.disconnect();
    content.disconnect();
    el.removeEventListener('scroll', check);
    el.removeEventListener('transitionend', check);
  };
}
