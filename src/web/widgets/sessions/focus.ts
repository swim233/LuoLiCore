import { focusWhileHeld } from '../../lib/held-key';

/* 点了就没了的钮（「重试」「回到最新」）按过以后，焦点交到哪 */

export const CHAT_INPUT_ID = 'chat-input';

/** 对话那一块：能接着用方向键滚 */
export function focusLog() {
  const log = document.querySelector<HTMLElement>('#sheet .ll-vlog');
  log?.focus({ preventScroll: true });
  if (!log || document.activeElement !== log)
    document.getElementById('sheet')?.focus({ preventScroll: true });
}

/** 输入框。触屏上不去，免得弹出键盘 */
export function focusChatInput() {
  const input = document.getElementById(CHAT_INPUT_ID);
  if (input && matchMedia('(hover: hover)').matches) focusWhileHeld(input, { preventScroll: true });
  else focusLog();
}
