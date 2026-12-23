import { Title } from '@luoli/ui/controls';
import { useNow } from '../../lib/now';
import { spokenName } from '../../model/conv-kind';
import { db } from '../../model/db';
import { WORKER_STATE, workerProgress } from '../../model/worker-rules';
import { isActive, openWorker, useWorkers } from '../../model/workers';
import type { WorkerRow } from '../../../server/types';
import { moreBelow } from './more-below';
import { ConvName } from '../ConvName';
import { StopButton } from './StopButton';

/* 「此刻」里正在执行的 worker，所有会话的都列；不是正在看的那个会话的写上会话名。结束的先写一下最后的状态再收走（model/workers.ts 的 leaving）。
   单独一块：小窗在状态下面、终端上面；全屏在右栏下面。点一行开详情窗 */

/** 现在要画的：在执行的和还没收走的，照开始的先后 */
function useShown() {
  const rows = useWorkers((s) => s.rows);
  const leaving = useWorkers((s) => s.leaving);
  return Object.values(rows)
    .filter((r) => isActive(r) || leaving[r.ref])
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.ref.localeCompare(b.ref));
}

function Conv({ row, current }: { row: WorkerRow; current: string | null }) {
  if (row.conversationId === current) return null;
  const c = db.conv(row.conversationId);
  return <span className="wk-conv">{c ? <ConvName title={c.title} kind={c.kind} /> : '会话'}</span>;
}

/* 整行是一个钮，带会话名的读屏另写：「小雨，私聊，工作说明，进度」 */
function spoken(row: WorkerRow, current: string | null, progress: string) {
  if (row.conversationId === current) return undefined;
  const c = db.conv(row.conversationId);
  return [c ? spokenName(c.title, c.kind) : '会话', row.title ?? row.excerpt, progress].join('，');
}

/** 一项外面的一层：收走时高度缓缓收起 */
function Slot({ row, children }: { row: WorkerRow; children: React.ReactNode }) {
  const gone = useWorkers((s) => s.leaving[row.ref] === 'gone');
  return (
    <div className="wk-slot" data-gone={gone ? '' : undefined} role="listitem">
      <div>{children}</div>
    </div>
  );
}

function Tail({ row }: { row: WorkerRow }) {
  const missed = useWorkers((s) => !!s.missed[row.ref]);
  if (missed) return <span className="wk-end">此 worker 已结束</span>;
  if (!isActive(row))
    return (
      <span className="wk-end" data-status={row.status}>
        {WORKER_STATE[row.status]}
      </span>
    );
  return <StopButton workerRef={row.ref} />;
}

/** where：pop 小窗（一项一行）；side 全屏右栏（一项两行） */
export function WorkerBlock({ where, current }: { where: 'pop' | 'side'; current: string | null }) {
  const list = useShown();
  const leaving = useWorkers((s) => s.leaving);
  const now = useNow(1000);
  if (!list.length) return null;
  const n = list.filter(isActive).length;
  /* 剩下的都在收起：连标题和分隔线整块一起收。收到一半又来了新的，过渡从当时的高度走回去 */
  const closing = list.every((r) => leaving[r.ref] === 'gone');
  return (
    <div className="wk-fade" data-gone={closing ? '' : undefined}>
      <div>
        <section className="wk-now" data-where={where}>
          <Title level="sec" count={n ? `${n} 个` : undefined}>
            worker
          </Title>
          <div
            ref={moreBelow}
            className="wk-now-list ll-scrollbar"
            role="list"
            aria-label="正在执行的 worker"
          >
            {list.map((r) => (
              <Slot key={r.ref} row={r}>
                <div className="wk-item">
                  <button
                    type="button"
                    className="wk-item-main"
                    title={r.title ?? r.excerpt}
                    aria-label={spoken(r, current, workerProgress(r, now))}
                    onClick={() => openWorker(r.ref)}
                  >
                    <span className="wk-item-t">
                      <Conv row={r} current={current} />
                      <span className="wk-item-x">{r.title ?? r.excerpt}</span>
                    </span>
                    <span className="wk-item-p">{workerProgress(r, now)}</span>
                  </button>
                  <Tail row={r} />
                </div>
              </Slot>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
