import { createStore } from '@luoli/ui/store';
import { db } from '../../model/db';
import { previewOf } from './preview-rules';

/* 会话部件的共用状态：
   - cur：全屏里选中的（最后选中的）会话。全屏里点了一行、「此刻」里「在会话中打开」、卡片上双击一行或点「在全屏中打开」、点卡片进全屏都会写它；
   - pv：卡片预览定在哪个会话：用户单击过左边的一行，或从卡片进了全屏（openFromCard）；没有是 null，预览用默认的（preview-rules.ts 的 previewOf）。
   两个是分开的：全屏里自己选了会话（pickConv）不改卡片的预览；从卡片进全屏则两个一起写：不然全屏里读完，预览着的会话不再是「有未读的第一个」，
   还原回来卡片上已经是另一个会话。
   卡片会在进全屏时卸载，所以状态放在模块里，不放组件的 useState。 */
export const sessState = createStore<{ cur: string | null; pv: string | null }>({
  cur: null,
  pv: null,
});

/** 全屏里选中这个会话 */
export const pickConv = (id: string) => sessState.set({ cur: id });
/** 卡片的预览换成这个会话 */
export const pickPreview = (id: string) => sessState.set({ pv: id });
/** 从卡片进全屏（双击一行、点预览上的「在全屏中打开」）：全屏选中这个会话，卡片的预览也定在它上面，和单击那一行一样 */
export const openFromCard = (id: string) => sessState.set({ cur: id, pv: id });
/** 点卡片的别处进全屏：全屏选中、预览也定在卡片上此刻预览着的那个会话（没有会话时什么都不做） */
export function openPreviewed() {
  const id = previewOf(db.sorted(), sessState.get().pv);
  if (id) openFromCard(id);
}
export const resetSessState = () => sessState.set({ cur: null, pv: null });
/** 选中的会话不在了（被删、数据整批换了以后找不到）：全屏、预览里点过的各自忘掉 */
export function dropGone() {
  const s = sessState.get();
  if (s.cur && !db.conv(s.cur)) sessState.set({ cur: null });
  if (s.pv && !db.conv(s.pv)) sessState.set({ pv: null });
}
