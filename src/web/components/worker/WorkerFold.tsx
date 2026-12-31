import { useEffect, useRef, useState } from 'react';
import { Button, Chevron, Fold } from '@luoli/ui/controls';
import { useNow } from '../../lib/now';
import { WORKER_STATE, workerElapsed, workerProgress } from '../../model/worker-rules';
import {
  confirmWorker,
  isActive,
  newerOf,
  openWorker,
  useWorkerDetail,
  useWorkers,
} from '../../model/workers';
import type { WorkerRow } from '../../../server/types';
import { IconFork } from '../event-icons';
import { StopButton } from './StopButton';
import { Conclusion, Files } from './WorkerParts';

/* 时间线里分派 worker 的那次调用（代替普通的工具行）：标题（没有时是工作说明的开头）、状态和用时，下面一行是进度、摘要或失败原因。
   展开是工作说明、结论、保存的文件，「查看过程」开详情窗。记录清理掉了的只剩调用本身带的工作说明和结果 */
export interface WorkerCall {
  callId: string;
  /** 这次调用所在的回复 */
  replyId: string;
  /** 历史消息带着的那一行；清理掉了的、正在流的没有 */
  info?: WorkerRow;
  input: unknown;
  /** 工具结果的文字 */
  output?: string;
  /** 调用出错时的那一句 */
  error?: string;
  /** 正在流、还没有结果 */
  running?: boolean;
}

/* 结果里带说明行的才是结论（清理掉了的拿它显示）；转到后台的结果不是 */
const conclusionOf = (output: string | undefined) =>
  output?.startsWith('说明：') ? output.replace(/^说明：.*\n/, '') : undefined;

/** 标题下面的一行。没有了的收起来，收的时候字还在 */
function Note({ text, wait }: { text: string | undefined; wait: boolean }) {
  const last = useRef(text);
  if (text) last.current = text;
  return (
    <span
      className="lm-fold wk-note"
      data-open={text ? '' : undefined}
      data-wait={wait ? '' : undefined}
    >
      <span>{last.current}</span>
    </span>
  );
}

export function WorkerFold({ callId, replyId, info, input, output, error, running }: WorkerCall) {
  const live = useWorkers((s) =>
    info
      ? s.rows[info.ref]
      : Object.values(s.rows).find((r) => r.toolCallId === callId && r.replyId === replyId),
  );
  const ref = live?.ref ?? info?.ref;
  const cleared = useWorkers((s) => !!ref && !!s.cleared[ref]);
  const unknown = useWorkers((s) => !!ref && !!s.unknown[ref]);
  const row = cleared ? undefined : newerOf(live, info);
  /* 历史里写着还在执行、手上却没有推来过这一行：问一次核心服务 */
  const stale = !live && !cleared && !unknown && !!info && isActive(info);
  useEffect(() => {
    if (stale) void confirmWorker(info.ref);
  }, [stale, info?.ref]);
  /* 行里写的状态信不过（该补上、没取到）：不写状态和用时，也不给中止 */
  const shown = row && !(unknown && isActive(row)) ? row : undefined;
  const missed = useWorkers((s) => !!ref && !!s.missed[ref]);
  const [open, setOpen] = useState(false);
  const active = !!shown && isActive(shown);
  const now = useNow(active ? 1000 : 60_000);
  const { detail, error: detailError } = useWorkerDetail(row?.ref ?? null, open);
  const instructions = (input as { instructions?: string } | undefined)?.instructions ?? '';
  const label = row?.title ?? row?.excerpt ?? instructions.replace(/\s+/g, ' ');
  /* 详情取来以前先用调用自己带的，字是一样的 */
  const conclusion = detail?.conclusion ?? conclusionOf(output);
  const failure = detail?.error ?? error;
  const status =
    shown?.status ??
    (row ? undefined : error !== undefined ? 'failed' : running ? 'running' : undefined) ??
    (!row && conclusion !== undefined ? 'completed' : undefined);
  /* 出错又没有记录的可能是根本没派出去（工作说明超长等），只写原因 */
  const gone = (!row || detail === null) && error === undefined && !running;
  const steps = active ? shown.step : detail?.steps.at(-1)?.step;
  return (
    <Fold
      className="wk-fold ll-face"
      data-status={status}
      open={open}
      onOpenChange={setOpen}
      headClassName="wk-head"
      head={
        <>
          <IconFork />
          <span className="wk-name">
            <i>分派 worker</i>
            <b title={label}>{label}</b>
          </span>
          <span className="wk-state">
            {status && WORKER_STATE[status]}
            {shown && !active && ` · ${workerElapsed(shown, now)}`}
          </span>
          <Chevron />
          <Note
            text={
              active
                ? workerProgress(shown, now)
                : (shown?.summary ??
                  (status === 'failed' ? failure : gone ? '过程已清理' : undefined))
            }
            /* 摘要可能在结束以后几秒才到：先不收 */
            wait={status === 'completed'}
          />
        </>
      }
    >
      <div className="wk-body">
        <small>工作说明</small>
        <p className="wk-text ll-scrollbar">{detail?.instructions ?? instructions}</p>
        {conclusion !== undefined && (
          <>
            <small>结论</small>
            <Conclusion d={{ conclusion }} />
          </>
        )}
        {failure !== undefined && (
          <>
            <small>失败原因</small>
            <Conclusion d={{ error: failure }} />
          </>
        )}
        {!!detail?.files.length && (
          <>
            <small>保存的文件</small>
            <Files files={detail.files} />
          </>
        )}
        {row && detail !== null && (
          <div className="wk-acts">
            <Button size="sm" onClick={() => openWorker(row.ref)}>
              查看过程{steps ? ` · ${steps} 步` : ''}
            </Button>
            {missed ? (
              <small>此 worker 已结束</small>
            ) : active ? (
              <StopButton workerRef={shown.ref} />
            ) : (
              !detail && detailError && <small data-bad="">{detailError}</small>
            )}
          </div>
        )}
      </div>
    </Fold>
  );
}
