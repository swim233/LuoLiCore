import { motionOn } from '../motion';

const NAME = 'll-lit-flash';

/** 让光面窗口（host，带 .ll-lit 的元素）的光亮一下再落回去（样式见 surfaces/lit.css 的 data-lit-flash）。
 *  动画关着、host 是空，什么也不做（也不留属性）。放的时候重新触发（上一次没放完也重来）；放完自己去掉属性。
 *  放到一半动画被取消（关掉动画的开关，样式里 animation 变成 none）时 animationcancel 来了也去掉属性：不留着，重新打开动画时也不会补放一次 */
export function litFlash(host: Element | null | undefined) {
  if (!host || !motionOn()) return;
  host.removeAttribute('data-lit-flash');
  void (host as HTMLElement).offsetWidth;
  host.setAttribute('data-lit-flash', '');
  const done = (e: Event) => {
    if ((e as AnimationEvent).animationName !== NAME) return;
    host.removeEventListener('animationend', done);
    host.removeEventListener('animationcancel', done);
    host.removeAttribute('data-lit-flash');
  };
  host.addEventListener('animationend', done);
  host.addEventListener('animationcancel', done);
}
