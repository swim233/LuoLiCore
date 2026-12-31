import { useCallback } from 'react';

/* 窗格：一块滚动区。内容铺满整块，上面、下面浮着的东西（标题、输入框）盖在内容上面，内容滚进它们下面时淡进底色（pane.css）。
   - children 就是滚动区本身：恰好一个元素，带 class `ll-pane-sc`（VirtualLog 自己就带着）。由用的地方渲染，
     滚动事件、ref、role 都在它们自己手里；它的上下内边距由这里量出来的 --ll-pane-ht、--ll-pane-hb 加上它自己的 --ll-pane-sc-pt、--ll-pane-sc-pb。
   - 上面浮着的东西前面先空出 --ll-pane-head 那么高（.ll-pane-hsp，用的地方在外层定，不写就是 0）。
   - 量在上面那个浮层的 ref 里做：提交时整棵 DOM 已经插好，它排在滚动区前面，ref 比滚动区里的 layout effect 先执行，
     VirtualLog 第一次定位时内边距已经是对的。之后用 ResizeObserver 跟着变。DOM 的顺序照阅读顺序，画的先后由 z-index 定。 */
function fit(pane: HTMLElement) {
  const t = pane.querySelector<HTMLElement>(':scope > .ll-pane-top');
  const b = pane.querySelector<HTMLElement>(':scope > .ll-pane-bot');
  const ht = t ? t.offsetHeight : 0,
    hb = b ? b.offsetHeight : 0;
  const set = (k: string, v: number) => {
    const s = v + 'px';
    if (pane.style.getPropertyValue(k) !== s) pane.style.setProperty(k, s);
  };
  set('--ll-pane-ht', ht);
  set('--ll-pane-hb', hb);
}

export function Pane({
  top,
  bottom,
  children,
  className,
}: {
  /** 浮在内容上面的东西（标题、选会话那一行）；前面先空出 --ll-pane-head 那么高 */
  top?: React.ReactNode;
  /** 浮在内容下面的东西（输入框） */
  bottom?: React.ReactNode;
  /** 滚动区本身：恰好一个元素，带 class ll-pane-sc */
  children: React.ReactNode;
  className?: string;
}) {
  /* 上面那个浮层的 ref：整个窗格已经在页面上了，量一次，再盯着两个浮层的大小 */
  const measure = useCallback((t: HTMLDivElement | null) => {
    const pane = t?.parentElement;
    if (!t || !pane) return;
    fit(pane);
    const ro = new ResizeObserver(() => fit(pane));
    ro.observe(t);
    const b = pane.querySelector(':scope > .ll-pane-bot');
    if (b) ro.observe(b);
    return () => ro.disconnect();
  }, []);
  return (
    <div className={'ll-pane' + (className ? ' ' + className : '')}>
      <div className="ll-pane-top" ref={measure}>
        <div className="ll-pane-hsp" aria-hidden="true" />
        {top}
      </div>
      {children}
      <div className="ll-pane-bot">{bottom}</div>
      <i className="ll-pane-ov" data-side="t" aria-hidden="true" />
      <i className="ll-pane-ov" data-side="b" aria-hidden="true" />
    </div>
  );
}
