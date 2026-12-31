import { toast } from '@luoli/ui/overlay';
import { createStore } from '@luoli/ui/store';
import { getSource } from '../../model/source';

/* 取消任务。记在模块里：同一个任务在卡片、整页、会话资料里都有钮，切走又切回来也还是这一次 */

type Call = 'busy' | { error: string };
export const cancels = createStore<Record<number, Call | undefined>>({});
/** 失败的原因在钮旁边写多久 */
const ERROR_MS = 6000;

/* 露着的钮各有几颗：一颗都没有时，失败的原因用提示条说 */
const buttons = new Map<number, number>();
const count = (id: number, d: number) => buttons.set(id, (buttons.get(id) ?? 0) + d);
export function showsCancel(id: number): () => void {
  count(id, 1);
  return () => void count(id, -1);
}

export async function cancelTask(id: number): Promise<void> {
  if (cancels.get()[id] === 'busy') return;
  cancels.set({ [id]: 'busy' });
  try {
    await getSource().cancelTask(id);
    /* 还当它在等：这一行马上收起来，收的途中字不变回去 */
    toast('已取消任务');
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    if (!buttons.get(id)) {
      cancels.set({ [id]: undefined });
      toast(`取消失败：${why}`, { tone: 'danger' });
      return;
    }
    const call = { error: why };
    cancels.set({ [id]: call });
    setTimeout(() => {
      if (cancels.get()[id] === call) cancels.set({ [id]: undefined });
    }, ERROR_MS);
  }
}
