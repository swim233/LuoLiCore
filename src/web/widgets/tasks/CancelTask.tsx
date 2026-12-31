import { useEffect, useLayoutEffect, useRef } from 'react';
import { ConfirmButton } from '@luoli/ui/controls';
import { motionOn } from '@luoli/ui/motion';
import { useStore } from '@luoli/ui/store';
import { cancels, cancelTask, showsCancel } from './cancel';

/** 「取消任务」：点两次才取消。等的时候焦点留在钮上，只是点不动；没成时旁边写原因，钮还能再点 */
export function CancelTask({
  id,
  shown,
  size,
}: {
  id: number;
  /** 这颗钮露着（在展开着的一行里） */
  shown: boolean;
  size?: 'sm';
}) {
  const call = useStore(cancels, (s) => s[id]);
  const busy = call === 'busy';
  const why = typeof call === 'object' ? call.error : null;
  useEffect(() => (shown ? showsCancel(id) : undefined), [id, shown]);
  const err = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (why && shown)
      err.current!.scrollIntoView({ block: 'nearest', behavior: motionOn() ? 'smooth' : 'auto' });
  }, [why]);
  return (
    <>
      <ConfirmButton
        className="tk-cancel"
        size={size}
        armedLabel="确认取消"
        aria-disabled={busy || undefined}
        /* 等的时候这一下不算，也不变成「确认取消」 */
        onClickCapture={(e) => busy && e.stopPropagation()}
        onConfirm={() => void cancelTask(id)}
      >
        {busy ? '取消中…' : '取消任务'}
      </ConfirmButton>
      {why && (
        <span className="tk-err" role="status" ref={err}>
          取消失败：{why}
        </span>
      )}
    </>
  );
}
