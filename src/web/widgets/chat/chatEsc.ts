import { db } from '../../model/db';
import { desk } from '../../state/desk';
import { currentConv } from '../sessions/sessionsState';
import { abortChat, isBusy } from './chatCore';

/* 生成中按 Esc 中止（焦点在「会话」里，或「会话」是当前操作的部件）：中止的是当前会话里网页会话正在生成的回复；
   写新对话时（还没建）是断开发出第一句的请求。别的会话（Telegram、命令行）没有输入区，Esc 不管它们 */
export function chatEscAbort() {
  const cur = currentConv();
  if (cur && db.conv(cur)?.platform !== 'web') return false;
  if (!isBusy(cur)) return false;
  const d = desk.get();
  if (d.full && d.full.id !== 'sessions') return false; /* 全屏里显示的不是「会话」：Esc 先关全屏 */
  const a = document.activeElement as HTMLElement | null;
  const inChat = a && a.closest && a.closest('[data-id="sessions"]');
  if (inChat || d.activeId === 'sessions' || (d.full && d.full.id === 'sessions')) {
    void abortChat(cur);
    return true;
  }
  return false;
}
