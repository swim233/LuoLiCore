import {
  clearMemories,
  clearOpError,
  deleteMemory,
  mergeMemories,
  opKey,
  restoreMemory,
  undoMemories,
} from '../../model/memory';
import { bus } from '../../model/bus';
import {
  DIGEST_DELETED_TOAST,
  RESTORED_TOAST,
  UNDONE_TOAST,
  clearedToast,
  deletedToast,
  mergeEndToast,
} from '../../model/memory-rules';
import { toast } from '@luoli/ui/overlay';

/* 记忆列表里几个操作做完以后的提示条（页面底部的 toast）：删除、清空带「撤销」（约 6 秒），撤销、恢复、立即合并各一句（立即合并没有撤销，留底里能恢复）。
   数据层（model/memory.ts）不碰界面，提示在这里。没成功的：删除、恢复的原因写在那一行下面（数据层记着），清空、撤销没有行，用红色的提示条说。 */

const UNDO_MS = 6000;

/** 撤销：成功一句「已撤销」，没成功写原因（凭据失效、编号被占、已满……） */
async function undoRemoval(convId: string, token: string) {
  const res = await undoMemories(convId, token);
  if (!res) return;
  if (res.ok) toast(UNDONE_TOAST);
  else toast(res.message, { tone: 'danger' });
}

/** 删除一条：成功后提示「已删除 1 条记忆」（往事是「已删除往事」）带「撤销」。返回删掉了没有（没成功的原因写在那一行下面） */
export async function removeMemory(convId: string, ref: string, digest = false): Promise<boolean> {
  const res = await deleteMemory(convId, ref);
  if (!res?.ok) return false;
  const { undo } = res.value;
  toast(digest ? DIGEST_DELETED_TOAST : deletedToast(), {
    duration: UNDO_MS,
    action: { label: '撤销', onClick: () => void undoRemoval(convId, undo) },
  });
  return true;
}

/** 清空（连往事一起）：成功后提示「已清空 N 条记忆」（往事跟着清了时「已清空 N 条记忆和往事」）带「撤销」 */
export async function emptyMemories(convId: string) {
  const res = await clearMemories(convId);
  if (!res) return;
  if (!res.ok) {
    toast(res.message, { tone: 'danger' });
    return;
  }
  const { count, digest, undo } = res.value;
  if (!undo || (!count && !digest)) return;
  toast(clearedToast(count, digest), {
    duration: UNDO_MS,
    action: { label: '撤销', onClick: () => void undoRemoval(convId, undo) },
  });
}

/**
 * 立即合并：发请求，接口马上回「已开始」（之后按钮写「合并中…」靠数据层记的「正在合并」，不在这里等）；
 * 这时没有提示条，结果在下面 memory:merged 里说。正在合并（409）、连不上、别的出错写原因（红色）
 */
export async function mergeNow(convId: string) {
  const res = await mergeMemories(convId);
  if (res && !res.ok) toast(res.message, { tone: 'danger' });
}

/**
 * 本页点的那一次合并做完了（数据层只对本页点的发，定时的、别处点的不发；换会话、关掉全屏再回来、窗口里没开记忆页都照样出）：
 * 合并了「已合并：往事已更新，更新 2 条、删除 5 条」、不用合并「无需合并」、失败「合并失败」（红色）
 */
bus.on('memory:merged', ({ result }) => {
  const { text, danger } = mergeEndToast(result);
  toast(text, danger ? { tone: 'danger' } : undefined);
});

/** 恢复一条留底：成功后提示「已恢复」（没有撤销） */
export async function restoreBackup(convId: string, backupId: number) {
  const res = await restoreMemory(convId, backupId);
  if (res?.ok) toast(RESTORED_TOAST);
}

/** 离开「最近的改动」时把没成功的恢复的原因清掉 */
export function clearRestoreErrors(convId: string, backupIds: readonly number[]) {
  for (const id of backupIds) clearOpError(opKey(convId, 'restore', id));
}
