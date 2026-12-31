import type { KeyboardEvent, SyntheticEvent } from 'react';

/* 浮层关了以后还要淡出一小会儿，这时焦点仍在刚按过的钮上：连按两下回车，第二下会把同一件事再做一次（删除发两次请求）。
   对话框、菜单、弹出框、下拉的窗体都挂上这两个：关了以后的点击、回车和空格不再认；没淡完又打开的照常。Esc、Tab 不拦。
   从里面再开的浮层挂在别处，React 仍把它的事件传到这里，不归这一层管 */
function drop(e: SyntheticEvent<Element>) {
  const popup = e.currentTarget;
  if (!popup.hasAttribute('data-closed') || !popup.contains(e.target as Node)) return;
  e.preventDefault();
  e.stopPropagation();
}

export const closedGuard = {
  onClickCapture: drop,
  onKeyDownCapture: (e: KeyboardEvent<Element>) => {
    if (e.key === 'Enter' || e.key === ' ') drop(e);
  },
};
