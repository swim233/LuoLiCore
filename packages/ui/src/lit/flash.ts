import { motionOn } from '../motion';

const NAME = 'll-lit-flash';

/** 让光面窗口（host，带 .ll-lit 的元素）的光亮一下再落回去（样式见 surfaces/lit.css 的 data-lit-flash）。
 *  动画关着、host 是空，什么也不做。放的时候重新触发（上一次没放完也重来）；放完自己去掉属性 */
export function litFlash(host: Element | null | undefined) {
  if (!host || !motionOn()) return;
  host.removeAttribute('data-lit-flash');
  void (host as HTMLElement).offsetWidth;
  host.setAttribute('data-lit-flash', '');
  const done = (e: Event) => {
    if ((e as AnimationEvent).animationName !== NAME) return;
    host.removeEventListener('animationend', done);
    host.removeAttribute('data-lit-flash');
  };
  host.addEventListener('animationend', done);
}
