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

/* 记忆列表里几个操作做完以后的提示条（页面底部的 toast）：删除、清空带「撤销」，撤销、恢复、合并往事各一句（合并往事没有撤销，留底里能恢复）。
   数据层（model/memory.ts）不碰界面，提示在这里。没成功的：删除、恢复的原因写在那一行下面（数据层记着），清空、撤销没有行，用红色的提示条说。 */

/** 撤销：成功一句「已撤销」，焦点原来在提示条的钮上、跟着没了，由 back 放回去，没成功写原因（凭据失效、编号被占、已满……） */
async function undoRemoval(convId: string, token: string, back: () => void) {
  const res = await undoMemories(convId, token);
  if (!res) return;
  if (res.ok) {
    toast(UNDONE_TOAST);
    back();
  } else toast(res.message, { tone: 'danger' });
}

/** 删除一条：成功后提示「已删除 1 条记忆」（往事是「已删除往事」）带「撤销」。返回删掉了没有（没成功的原因写在那一行下面） */
export async function removeMemory(
  convId: string,
  ref: string,
  digest: boolean,
  back: () => void,
): Promise<boolean> {
  const res = await deleteMemory(convId, ref);
  if (!res?.ok) return false;
  const { undo } = res.value;
  toast(digest ? DIGEST_DELETED_TOAST : deletedToast(), {
    action: { label: '撤销', onClick: () => void undoRemoval(convId, undo, back) },
  });
  return true;
}

/** 清空（连往事一起）：成功后提示「已清空 N 条记忆」（往事跟着清了时「已清空 N 条记忆和往事」）带「撤销」 */
export async function emptyMemories(convId: string, back: () => void) {
  const res = await clearMemories(convId);
  if (!res) return;
  if (!res.ok) {
    toast(res.message, { tone: 'danger' });
    return;
  }
  const { count, digest, undo } = res.value;
  if (!undo || (!count && !digest)) return;
  toast(clearedToast(count, digest), {
    action: { label: '撤销', onClick: () => void undoRemoval(convId, undo, back) },
  });
}

/**
 * 合并往事：发请求，接口马上回「已开始」（之后按钮写「合并中…」靠数据层记的「正在合并」，不在这里等）；
 * 这时没有提示条，结果在下面 memory:merged 里说。正在合并（409）、连不上、别的出错写原因（红色）
 */
export async function mergeNow(convId: string) {
  const res = await mergeMemories(convId);
  if (res && !res.ok) toast(res.message, { tone: 'danger' });
}

/**
 * 本页点的那一次合并做完了（数据层只对本页点的发，定时的、别处点的不发；换会话、关掉全屏再回来、窗口里没开记忆页都照样出）：
 * 做完了「合并往事完成：…」、不用合并「无需合并往事」、失败「合并往事失败」（红色）
 */
bus.on('memory:merged', ({ result }) => {
  const { text, danger } = mergeEndToast(result);
  toast(text, danger ? { tone: 'danger' } : undefined);
});

/** 恢复一条留底：成功后提示「已恢复」（没有撤销）。返回恢复了没有 */
export async function restoreBackup(convId: string, backupId: number): Promise<boolean> {
  const res = await restoreMemory(convId, backupId);
  if (res?.ok) toast(RESTORED_TOAST);
  return !!res?.ok;
}

/** 离开「最近的改动」时把没成功的恢复的原因清掉 */
export function clearRestoreErrors(convId: string, backupIds: readonly number[]) {
  for (const id of backupIds) clearOpError(opKey(convId, 'restore', id));
}
