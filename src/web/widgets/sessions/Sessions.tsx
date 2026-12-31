import { IconSessions } from '../../components/icons';
import { dropGone } from './sessionsState';
import type { WidgetDef } from '../types';

/* 会话部件：没有卡片也没有整页，左列的列表（SessionsList.tsx）、中间的对话（SessionsSheet.tsx）、右列的资料（SessionsInfo.tsx）由外壳直接放（shell/Shell.tsx）。
   选中的会话被删、整批换了数据以后找不到：忘掉 */
export const SESSIONS_DEF: WidgetDef = {
  id: 'sessions',
  name: '会话',
  icon: IconSessions,
  init(w) {
    w.on('conv:remove', dropGone);
    w.on('data:reset', dropGone);
  },
};
