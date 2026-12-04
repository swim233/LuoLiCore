import {
  clearMemories,
  clearOpError,
  deleteMemory,
  opKey,
  restoreMemory,
  undoMemories,
} from '../../model/memory';
import { RESTORED_TOAST, UNDONE_TOAST, clearedToast, deletedToast } from '../../model/memory-rules';
import { toast } from '../../state/ui';

/* 记忆列表里几个操作做完以后的提示条（页面底部的 toast）：删除、清空带「撤销」（约 6 秒），撤销、恢复各一句。
   数据层（model/memory.ts）不碰界面，提示在这里。没成功的：删除、恢复的原因写在那一行下面（数据层记着），清空、撤销没有行，用红色的提示条说。 */

const UNDO_MS = 6000;

/** 撤销：成功一句「已撤销」，没成功写原因（凭据失效、编号被占、已满……） */
export async function undoRemoval(convId: string, token: string) {
  const res = await undoMemories(convId, token);
  if (!res) return;
  if (res.ok) toast(UNDONE_TOAST);
  else toast(res.message, { tone: 'danger' });
}

/** 删除一条：成功后提示「已删除 1 条记忆」带「撤销」。返回删掉了没有（没成功的原因写在那一行下面） */
export async function removeMemory(convId: string, ref: string): Promise<boolean> {
  const res = await deleteMemory(convId, ref);
  if (!res?.ok) return false;
  const { undo } = res.value;
  toast(deletedToast(), {
    duration: UNDO_MS,
    action: { label: '撤销', onClick: () => void undoRemoval(convId, undo) },
  });
  return true;
}

/** 清空：成功后提示「已清空 N 条记忆」带「撤销」 */
export async function emptyMemories(convId: string) {
  const res = await clearMemories(convId);
  if (!res) return;
  if (!res.ok) {
    toast(res.message, { tone: 'danger' });
    return;
  }
  const { count, undo } = res.value;
  if (!count || !undo) return;
  toast(clearedToast(count), {
    duration: UNDO_MS,
    action: { label: '撤销', onClick: () => void undoRemoval(convId, undo) },
  });
}

/** 恢复一条留底：成功后提示「已恢复」（没有撤销） */
export async function restoreBackup(convId: string, backupId: number) {
  const res = await restoreMemory(convId, backupId);
  if (res?.ok) toast(RESTORED_TOAST);
}

/** 离开「最近的改动」时把没成功的恢复的原因清掉 */
export function clearRestoreErrors(convId: string, backupIds: readonly number[]) {
  for (const id of backupIds) clearOpError(opKey(convId, 'restore', id));
}
