import type { Ref } from 'react';

/* 把元素交给外面传进来的 ref（函数，或 { current }；没传就什么也不做）。组件自己也要拿这个元素时，
   ref 回调里先存自己的，再调它：`el => { own.current = el; setRef(ref, el); }`。库内部用，不从入口导出 */
export function setRef<T>(ref: Ref<T> | undefined, el: T | null) {
  if (typeof ref === 'function') ref(el);
  else if (ref) ref.current = el;
}
