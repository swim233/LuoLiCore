import { Button, Dot, Spinner } from '@luoli/ui/controls';
import { ConfirmDialog, Popover, PopoverContent, PopoverTrigger } from '@luoli/ui/overlay';
import type { Check, State } from './api';
import { undoAll } from './store';

/* 最下面一条：改了几处、类型检查的结果、「全部撤销」 */

function CheckState({ check }: { check: Check }) {
  if (check.state === 'idle') return null;
  if (check.state === 'running')
    return (
      <span className="cp-check">
        <Spinner />
        正在检查代码
      </span>
    );
  if (check.state === 'ok')
    return (
      <span className="cp-check">
        <Dot tone="ok" />
        代码检查通过
      </span>
    );
  return (
    <Popover>
      <PopoverTrigger render={<Button size="sm" variant="ghost" className="cp-check" />}>
        <Dot tone="danger" />
        代码检查出错：{check.errors.length} 处
      </PopoverTrigger>
      <PopoverContent side="top" align="start" className="cp-errors">
        {check.errors.map((e, i) => (
          <div key={i}>
            <p className="cp-path">
              {e.file}
              {/* 行号是 0：整个检查没跑起来，message 是原样的输出 */}
              {e.line > 0 && `:${e.line}`}
            </p>
            <p className="cp-err">{e.message}</p>
          </div>
        ))}
      </PopoverContent>
    </Popover>
  );
}

export function Foot({ data, busy, down }: { data: State; busy: boolean; down: boolean }) {
  const n = data.changes.length;
  return (
    <div className="cp-foot">
      <span>已修改 {n} 处</span>
      <CheckState check={data.check} />
      <span className="cp-space" />
      <ConfirmDialog
        trigger={
          <Button size="sm" disabled={n === 0 || down} aria-disabled={busy || undefined}>
            全部撤销
          </Button>
        }
        title={`撤销全部 ${n} 处修改？`}
        description="文件将恢复为修改前的内容。"
        confirmLabel="全部撤销"
        tone="danger"
        onConfirm={() => void undoAll()}
      />
    </div>
  );
}
