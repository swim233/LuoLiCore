import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Spinner, Tag } from '@luoli/ui/controls';
import { IconCheck, IconX } from '@luoli/ui/icons';
import { Dialog, DialogContent, DialogTitle } from '@luoli/ui/overlay';
import { useNow } from '../../lib/now';
import { convNameOf } from '../../model/conv-kind';
import { db } from '../../model/db';
import { WORKER_STATE, stepBrief, workerElapsed } from '../../model/worker-rules';
import { closeWorker, isActive, newerOf, useWorkerDetail, useWorkers } from '../../model/workers';
import type { WorkerDetail, WorkerStep } from '../../../server/types';
import { Catch } from '../ErrorBoundary';
import { StopButton } from './StopButton';
import { Conclusion, Files, StepBody } from './WorkerParts';

/* worker 的详情窗（库的对话框）：上面是状态、用时、步数、编号和「中止」；下面两栏，左边是工作说明、各步、结论、保存的文件，右边是选中的那一项。
   两栏各自滚。开着时 worker 还在做：步数跟着长，两栏都还没动过时跟到最新一步；点过、滚过以后停在选中的那一步。
   整个页面一个，挂在最外面；出错时只收起它，下次点开重新画 */
export function WorkerDialog() {
  const open = useWorkers((s) => s.detail.open);
  return (
    <Catch at="worker-dlg" resetKey={open} onError={closeWorker}>
      <Win />
    </Catch>
  );
}

function Win() {
  const { ref, open } = useWorkers((s) => s.detail);
  const { detail, error } = useWorkerDetail(ref, open);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && closeWorker()}>
      <DialogContent size="lg" className="wk-dlg" closable>
        {detail ? (
          <Body key={detail.ref} d={detail} />
        ) : (
          <>
            <header className="wk-dlg-head">
              <DialogTitle>分派 worker</DialogTitle>
            </header>
            <p className="wk-dlg-none">{detail === null ? '过程已清理' : (error ?? '加载中…')}</p>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

type Sel = 'instructions' | 'conclusion' | 'files' | number;
/** 选中的那一行离左栏的上下边至少这么远（和 .wk-nav 的内边距一样） */
const PAD = 14;

function Body({ d }: { d: WorkerDetail }) {
  /* 状态那一行看走得远的那份：中止刚返回、详情还没重新取到时也对 */
  const row = useWorkers((s) => s.rows[d.ref]);
  const head = newerOf(row, d)!;
  const active = isActive(head);
  const now = useNow(active ? 1000 : 60_000);
  const missed = useWorkers((s) => !!s.missed[d.ref]);
  const [picked, setPicked] = useState<Sel>();
  const hasEnd = d.conclusion !== undefined || d.error !== undefined;
  const last = d.steps.at(-1)?.step;
  /* 结束以后照过程里留下的数：中止那一刻推来的行，把没走完、不留的那一步也算在内 */
  const count = active ? head.step : last;
  const exists = (id: Sel) =>
    id === 'instructions' ||
    (id === 'conclusion' && hasEnd) ||
    (id === 'files' && d.files.length > 0) ||
    d.steps.some((s) => s.step === id);
  /* 选中的那一项没了（没走完的步不留）：忘掉，回到自动选，不算点过 */
  if (picked !== undefined && !exists(picked)) setPicked(undefined);
  const sel: Sel =
    picked !== undefined && exists(picked)
      ? picked
      : hasEnd
        ? 'conclusion'
        : (last ?? 'instructions');
  const briefOf = (s: WorkerStep) => stepBrief(s, active && s.step === last);
  const listRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<HTMLDivElement>(null);
  /* 左栏里拿着焦点的那一行，和当时看不看得到焦点框 */
  const held = useRef<{ row: Element; visible: boolean }>(null);
  /* 那一行没了：把焦点交给现在选中的行，不让它掉到窗上 */
  useLayoutEffect(() => {
    const had = held.current;
    if (!had || had.row.isConnected) return;
    held.current = null;
    listRef.current
      ?.querySelector<HTMLElement>('[aria-current="true"]')
      // focusVisible：TypeScript 的类型里还没有
      ?.focus({ focusVisible: had.visible, preventScroll: true } as FocusOptions);
  });
  /* 打开时、跟着最新一步时，选中的那一行要看得见 */
  useEffect(() => {
    const list = listRef.current;
    const at = list?.querySelector('[aria-current="true"]')?.getBoundingClientRect();
    if (!list || !at) return;
    /* 只滚左栏自己（scrollIntoView 会带着外面的一起滚） */
    const box = list.getBoundingClientRect();
    list.scrollTop +=
      Math.min(0, at.top - box.top - PAD) || Math.max(0, at.bottom - box.bottom + PAD);
  }, [sel]);
  useLayoutEffect(() => {
    if (viewRef.current) viewRef.current.scrollTop = 0;
  }, [sel]);
  /* 动过任一栏：记住现在选的，新的一步来了不换过去 */
  const pin = () => setPicked((p) => p ?? sel);
  const step = typeof sel === 'number' ? d.steps.find((s) => s.step === sel) : undefined;
  const conv = db.conv(d.conversationId);
  const where = conv && convNameOf(conv.title, conv.kind);
  const item = (id: Sel, title: string, more?: ReturnType<typeof briefOf>) => (
    <button
      key={id}
      type="button"
      className="wk-pick"
      aria-current={sel === id || undefined}
      onClick={() => setPicked(id)}
    >
      <i>{typeof id === 'number' && id}</i>
      <span>
        <b>{title}</b>
        {more?.summary && <small>{more.summary}</small>}
      </span>
      {more && <Mark brief={more} />}
    </button>
  );
  const view: Record<string, [title: string, body: () => ReactNode]> = {
    instructions: ['工作说明', () => <p className="wk-text">{d.instructions}</p>],
    conclusion: [d.error === undefined ? '结论' : '失败原因', () => <Conclusion d={d} />],
    files: ['保存的文件', () => <Files files={d.files} />],
  };
  const [title, body] = step
    ? [`第 ${step.step} 步`, () => <StepBody step={step} running={briefOf(step).running} />]
    : view[sel]!;
  return (
    <>
      <header className="wk-dlg-head">
        <div>
          <DialogTitle>
            {head.title ?? '分派 worker'}{' '}
            <Tag tone={active ? 'accent' : head.status === 'failed' ? 'danger' : undefined}>
              {WORKER_STATE[head.status]}
            </Tag>
          </DialogTitle>
          <p>
            {[where, workerElapsed(head, now), count ? `${count} 步` : '', d.ref]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
        {missed ? <small>此 worker 已结束</small> : active && <StopButton workerRef={d.ref} />}
      </header>
      {head.summary && (
        <section className="wk-dlg-sum">
          <small>摘要</small>
          <p>{head.summary}</p>
        </section>
      )}
      <div className="wk-cols" onPointerDown={pin} onWheel={pin} onKeyDown={pin}>
        <div
          className="wk-nav ll-scrollbar"
          role="group"
          aria-label="过程"
          ref={listRef}
          onFocus={(e) =>
            (held.current = { row: e.target, visible: e.target.matches(':focus-visible') })
          }
          onBlur={(e) => {
            /* 行被去掉时也会失焦，那时它已经不在页面上 */
            if (e.target.isConnected && e.relatedTarget) held.current = null;
          }}
        >
          {item('instructions', '工作说明')}
          {d.steps.map((s) => {
            const b = briefOf(s);
            return item(s.step, b.title, b);
          })}
          {hasEnd && item('conclusion', view.conclusion![0])}
          {d.files.length > 0 && item('files', `保存的文件（${d.files.length}）`)}
        </div>
        <div className="wk-view ll-scrollbar" ref={viewRef} tabIndex={0}>
          <div className="wk-view-in" key={sel}>
            <h4>{title}</h4>
            {body()}
          </div>
        </div>
      </div>
    </>
  );
}

function Mark({ brief }: { brief: { running: boolean; bad: boolean } }) {
  if (brief.running) return <Spinner />;
  return brief.bad ? <IconX data-bad="" aria-label="失败" /> : <IconCheck aria-label="成功" />;
}
