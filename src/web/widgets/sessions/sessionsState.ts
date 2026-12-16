import { createStore } from '@luoli/ui/store';
import { db } from '../../model/db';
import { currentOf } from './conv-rules';

/* 「会话」部件的共用状态：当前会话只有一个，桌面卡片和全屏共用。
   - cur：选中的会话。页面刚打开时是默认的（排在最前面、有未读的，没有未读是最近有消息的），界面把默认的选出来以后记进这里（recordCurrent），
     之后只随用户的选择变：点列表的行、从别处去某个会话（pickConv）、发出第一句建好新会话；别的会话来了新消息不换；
   - isNew：正在写一个新对话（点了「新对话」）：没有当前会话，列表里没有选中的行；发出第一句时核心服务才建会话，建好就选中它。
   卡片和全屏里的时间线、输入区、列表都读这一份。放在模块里，不放组件的 useState：全屏每次打开都是新建的。 */
export const sessState = createStore<{ cur: string | null; isNew: boolean }>({
  cur: null,
  isNew: false,
});

/** 选中这个会话（点列表的行、从别处去这个会话、新对话建好）；不再是写新对话 */
export const pickConv = (id: string) => sessState.set({ cur: id, isNew: false });
/** 写一个新对话：现在不建会话，发出第一句时才建 */
export const newConv = () => sessState.set({ isNew: true });
export const resetSessState = () => sessState.set({ cur: null, isNew: false });

/** 此刻的当前会话（在界面之外用）；写新对话时、没有会话时是 null */
export const currentConv = (): string | null => currentOf(db.sorted(), sessState.get());
/** 当前会话是不是正在写的新对话 */
export const isNewConv = () => sessState.get().isNew;

/** 把默认选出来的会话记进状态：没有选过、选过的不在了，当前会话是默认的，记下来，免得之后默认的变了（别的会话来了新消息）选中的跟着跳。
    写新对话时、没有会话时什么都不做 */
export function recordCurrent(convs: readonly { id: string; unread: number }[]) {
  const s = sessState.get();
  const id = currentOf(convs, s);
  if (!s.isNew && id && s.cur !== id) sessState.set({ cur: id });
}

/** 选中的会话不在了（被删、数据整批换了以后找不到）：忘掉，当前会话回到默认的 */
export function dropGone() {
  const s = sessState.get();
  if (s.cur && !db.conv(s.cur)) sessState.set({ cur: null });
}
