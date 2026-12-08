import { createStore } from '@luoli/ui/store';
import { db } from '../../model/db';

/* 会话部件的共用状态：
   - cur：全屏里选中的（最后选中的）会话。全屏里点了一行、「此刻」里「在会话中打开」、卡片上双击一行或点「在全屏中打开」、点卡片进全屏都会写它；
   - pv：卡片预览里用户点过的会话（单击左边的一行）；没点过是 null，预览用默认的（preview-rules.ts 的 previewOf）。
   两个是分开的：全屏里自己选了第一个会话（没人点过）不改卡片的预览。
   卡片会在进全屏时卸载，所以状态放在模块里，不放组件的 useState。 */
export const sessState = createStore<{ cur: string | null; pv: string | null }>({
  cur: null,
  pv: null,
});

/** 全屏里选中这个会话 */
export const pickConv = (id: string) => sessState.set({ cur: id });
/** 卡片的预览换成这个会话 */
export const pickPreview = (id: string) => sessState.set({ pv: id });
export const resetSessState = () => sessState.set({ cur: null, pv: null });
/** 选中的会话不在了（被删、数据整批换了以后找不到）：全屏、预览里点过的各自忘掉 */
export function dropGone() {
  const s = sessState.get();
  if (s.cur && !db.conv(s.cur)) sessState.set({ cur: null });
  if (s.pv && !db.conv(s.pv)) sessState.set({ pv: null });
}
/** 全屏里选中的会话，还在才算；没选过或已经不在是 null */
export const sessCur = (): string | null => {
  const c = sessState.get().cur;
  return c && db.conv(c) ? c : null;
};
