import { Title } from '@luoli/ui/controls';
import { useNow } from '../../lib/now';
import { convNameOf, spokenName } from '../../model/conv-kind';
import { db } from '../../model/db';
import { WORKER_STATE, workerProgress } from '../../model/worker-rules';
import { isActive, openWorker, useWorkers } from '../../model/workers';
import type { WorkerRow } from '../../../server/types';
import { moreBelow } from './more-below';
import { StopButton } from './StopButton';

/* 「此刻」里正在执行的 worker，所有会话的都列：卡片最下面一项一行，整页右边一项一张小卡。点了开详情窗。
   结束的先写一下最后的状态再收走（model/workers.ts 的 leaving）。样式在 styles/now-worker.css */

/** 现在要画的：在执行的和还没收走的，照开始的先后 */
function useShown() {
  const rows = useWorkers((s) => s.rows);
  const leaving = useWorkers((s) => s.leaving);
  return Object.values(rows)
    .filter((r) => isActive(r) || leaving[r.ref])
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.ref.localeCompare(b.ref));
}

function Item({ row, where, now }: { row: WorkerRow; where: 'card' | 'side'; now: number }) {
  const gone = useWorkers((s) => s.leaving[row.ref] === 'gone');
  const missed = useWorkers((s) => !!s.missed[row.ref]);
  const c = db.conv(row.conversationId);
  const active = isActive(row);
  const text = row.title ?? row.excerpt;
  const progress = missed
    ? '此 worker 已结束'
    : active
      ? workerProgress(row, now)
      : WORKER_STATE[row.status];
  const spoken = [c ? spokenName(c.title, c.kind) : '会话', text, progress].join('，');
  const name = c ? convNameOf(c.title, c.kind) : '会话';
  return (
    <div className="wk-slot" data-gone={gone ? '' : undefined} role="listitem">
      <div>
        <div className="wk-item">
          <button
            type="button"
            className="wk-item-main"
            title={where === 'card' ? `${name} · ${text}` : text}
            aria-label={spoken}
            onClick={() => openWorker(row.ref)}
          >
            <span className="wk-item-x">{text}</span>
            {where === 'side' && <span className="wk-item-c">{name}</span>}
            <span className="wk-item-p" data-status={active && !missed ? undefined : row.status}>
              {progress}
            </span>
          </button>
          {where === 'side' && (
            <div className="wk-item-b" data-gone={active && !missed ? undefined : ''}>
              {active && !missed && <StopButton workerRef={row.ref} />}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function WorkerBlock({ where }: { where: 'card' | 'side' }) {
  const list = useShown();
  const leaving = useWorkers((s) => s.leaving);
  const now = useNow(1000);
  if (!list.length) return null;
  const n = list.filter(isActive).length;
  /* 剩下的都在收起：连标题和分隔线整块一起收。收到一半又来了新的，过渡从当时的高度走回去 */
  const closing = list.every((r) => leaving[r.ref] === 'gone');
  return (
    <div
      className="wk-fade"
      data-gone={closing ? '' : undefined}
      data-ride={where === 'card' ? '' : undefined}
    >
      <div>
        <section className="wk-now" data-where={where}>
          <Title level="sec" count={n ? `${n} 个` : undefined}>
            worker
          </Title>
          <div
            ref={where === 'card' ? moreBelow : undefined}
            className="wk-now-list ll-scrollbar"
            role="list"
            aria-label="正在执行的 worker"
          >
            {list.map((r) => (
              <Item key={r.ref} row={r} where={where} now={now} />
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
