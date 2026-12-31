import { toast } from '@luoli/ui/overlay';
import type { Changed } from '../../model/sources';

/* 模型来源里点了就存的改动，回复回来以后的提示条：存下了的写 text 带「撤销」（text 不给就不写），没存进去的写原因。
   同一处（id）再改一次时换掉上一条 */
export function changedToast(out: Changed | undefined, id: string, text?: string) {
  if (!out) return;
  if (!out.ok) {
    toast(out.reason, { id, tone: 'danger' });
    return;
  }
  if (!text) return;
  const undo = out.undo;
  toast(text, {
    id,
    ...(undo
      ? { action: { label: '撤销', onClick: () => void undo().then((r) => changedToast(r, id)) } }
      : {}),
  });
}
