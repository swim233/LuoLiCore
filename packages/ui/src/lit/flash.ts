import { motionOn } from '../motion';

const NAME = 'll-lit-flash';

/** 挂着监听的元素：一个元素只留一对监听，不管 litFlash 调多少次 */
const listening = new WeakSet<Element>();

/** 这个元素里（光在 .ll-lit-glow 上，是子元素）还有没有正在放的 ll-lit-flash */
function playing(host: Element): boolean {
  const list = host.getAnimations?.({ subtree: true }) ?? [];
  return list.some((a) => (a as CSSAnimation).animationName === NAME);
}

/** 让光面窗口（host，带 .ll-lit 的元素）的光亮一下再落回去（样式见 surfaces/lit.css 的 data-lit-flash）。
 *  动画关着、host 是空，什么也不做（也不留属性）。
 *  放的时候重新触发：上一次没放完，属性去掉再加上，从头再放一次、放满。
 *  放完自己去掉属性。放到一半动画被取消（关掉动画的开关，样式里 animation 变成 none）时 animationcancel 来了也去掉属性：
 *  不留着，重新打开动画时也不会补放一次。
 *  一个元素只留一对监听（animationend、animationcancel），去掉属性只在「已经没有正在放的 ll-lit-flash」时做：
 *  重新触发时上一次的 animationcancel 晚一帧才到，那时新的一次已经在放了，它不去管（不然会把新的一次刚加的属性去掉） */
export function litFlash(host: Element | null | undefined) {
  if (!host || !motionOn()) return;
  host.removeAttribute('data-lit-flash');
  void (host as HTMLElement).offsetWidth;
  host.setAttribute('data-lit-flash', '');
  if (listening.has(host)) return;
  listening.add(host);
  const done = (e: Event) => {
    if ((e as AnimationEvent).animationName !== NAME) return;
    if (playing(host)) return;
    host.removeEventListener('animationend', done);
    host.removeEventListener('animationcancel', done);
    listening.delete(host);
    host.removeAttribute('data-lit-flash');
  };
  host.addEventListener('animationend', done);
  host.addEventListener('animationcancel', done);
}
