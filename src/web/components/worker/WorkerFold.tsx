import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Button, Chevron, Fold, Spinner } from '@luoli/ui/controls';
import { useNow } from '../../lib/now';
import { WORKER_STATE, workerElapsed } from '../../model/worker-rules';
import {
  confirmWorker,
  isActive,
  newerOf,
  openWorker,
  useWorkerDetail,
  useWorkers,
} from '../../model/workers';
import type { WorkerRow } from '../../../server/types';
import { StopButton } from './StopButton';
import { Conclusion, Files, Instructions } from './WorkerParts';

/* 时间线里分派 worker 的那次调用（代替普通的工具行）：「分派 worker · 标题（没有时是工作说明的开头） · 4 分 12 秒」，右边是状态；执行中、后台执行中的旁边有「中止」。
   做完、有摘要的下面是摘要（最多两行），不用展开就看得到。
   展开是工作说明、「查看过程」（开详情窗）、结论、保存的文件。记录清理掉了的只剩调用本身带的工作说明和结果 */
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
  const summary = shown?.summary;
  const conclusion = conclusionOf(output);
  const status =
    shown?.status ??
    (row ? undefined : error !== undefined ? 'failed' : running ? 'running' : undefined) ??
    (!row && conclusion !== undefined ? 'completed' : undefined);
  return (
    <div className="wk-row" data-stop={active ? '' : undefined}>
      <Fold
        className="ll-cfold wk-fold"
        data-kind="tool"
        open={open}
        onOpenChange={setOpen}
        head={
          <>
            <span className="wk-top">
              <span className="wk-line">
                <span className="wk-line-k">◇ 分派 worker</span>
                <span className="wk-line-x" title={label}>
                  {` · ${label}`}
                </span>
                {shown && <span className="wk-line-t">{` · ${workerElapsed(shown, now)}`}</span>}
              </span>
              {status && (
                <span className="wk-state" data-status={status}>
                  {(active || (!row && running)) && <Spinner className="ll-cfold-spin" />}
                  {status === 'completed' ? (
                    <span className="ll-cfold-ok" title={WORKER_STATE.completed}>
                      ✓
                    </span>
                  ) : (
                    <span>{WORKER_STATE[status]}</span>
                  )}
                </span>
              )}
              <Chevron edge="end" />
            </span>
            {/* 摘要可能在结束以后几秒才到：外层一直在，到了高度从 0 长出来 */}
            <span className="detail-grow wk-sum" data-open={summary ? '' : undefined}>
              <span className="wk-sum-in">{summary}</span>
            </span>
          </>
        }
      >
        <div className="ll-cfold-body ll-inset wk-body" data-size="sm">
          {!row || detail === null ? (
            <>
              <Block title="工作说明">
                <Instructions text={instructions} />
              </Block>
              {/* 出错又没有记录的可能是根本没派出去（工作说明超长等），只写原因 */}
              {error === undefined && !running && (
                <Block title="过程">
                  <div className="wk-note">过程已清理</div>
                </Block>
              )}
              {error !== undefined && (
                <Block title="失败原因">
                  <Conclusion d={{ error }} />
                </Block>
              )}
              {conclusion !== undefined && (
                <Block title="结论">
                  <Conclusion d={{ conclusion }} />
                </Block>
              )}
            </>
          ) : detail ? (
            <>
              <Block title="工作说明">
                <Instructions text={detail.instructions} />
              </Block>
              <div className="wk-open">
                <Button size="sm" onClick={() => openWorker(row.ref)}>
                  查看过程
                </Button>
                <span className="wk-dim">{`${detail.steps.length} 步`}</span>
              </div>
              {(detail.conclusion !== undefined || detail.error !== undefined) && (
                <Block title={detail.error === undefined ? '结论' : '失败原因'}>
                  <Conclusion d={detail} />
                </Block>
              )}
              {detail.files.length > 0 && (
                <Block title="保存的文件">
                  <Files files={detail.files} />
                </Block>
              )}
            </>
          ) : (
            <div className="wk-note">{detailError ?? '加载中…'}</div>
          )}
        </div>
      </Fold>
      {missed ? (
        <span className="wk-missed">此 worker 已结束</span>
      ) : (
        active && <StopButton workerRef={shown.ref} />
      )}
    </div>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="wk-block">
      <div className="wk-h">{title}</div>
      {children}
    </section>
  );
}
