/* 代码把焦点换到别的钮上时，回车、空格可能还按着：松开以前的自动重复不能按下它（出错兜底的「重新加载」、worker 的「中止」） */

const isPress = (key: string) => key === 'Enter' || key === ' ';

/** 按住回车、空格的自动重复不按下任何钮 */
export const ignoreRepeat = (e: { repeat: boolean; key: string; preventDefault(): void }) => {
  if (e.repeat && isPress(e.key)) e.preventDefault();
};

/* 只拦按在这个元素自己身上的：它可能是整个全屏窗口，里面输入框的自动重复要照常 */
function ignoreOwnRepeat(e: KeyboardEvent) {
  if (e.target === e.currentTarget) ignoreRepeat(e);
}

/** 把焦点交给 to，松开回车、空格以前的自动重复不按下它 */
export function focusWhileHeld(to: HTMLElement, options?: FocusOptions) {
  const release = () => {
    to.removeEventListener('keydown', ignoreOwnRepeat);
    document.removeEventListener('keyup', onKeyUp, true);
    window.removeEventListener('blur', release);
  };
  const onKeyUp = (e: KeyboardEvent) => {
    if (isPress(e.key)) release();
  };
  to.addEventListener('keydown', ignoreOwnRepeat);
  /* 松开时焦点可能已经不在 to 上，听整个页面；切走了窗口收不到松开 */
  document.addEventListener('keyup', onKeyUp, true);
  window.addEventListener('blur', release);
  to.focus(options);
}
