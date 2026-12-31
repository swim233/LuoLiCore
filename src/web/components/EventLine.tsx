import { memo, useId, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { ChatTime } from '@luoli/ui/chat';
import { Chevron } from '@luoli/ui/controls';
import { bus } from '../model/bus';
import { db } from '../model/db';
import { eventOf, hasFoldedBody, rowEventLine } from '../model/events';
import { textOf } from '../model/parts';
import type { MsgRow } from '../model/types';
import { workers } from '../model/workers';
import { IconArrow, IconClock, IconFork, IconWatch } from './event-icons';

/* 事件（任务触发、监听触发、插件写的、worker 做完的……）在时间线里是居中的一行，没有头像和名字。
   监听和 worker 的正文可能有几千个字：这一行是个钮，点开在下面看；别的停上去看全文。
   展开着的按消息记在页面里：滚出长列表再滚回来还是展开的 */
const openBodies = new Set<string>();

/* 任务、worker 一变就重新拼这一行字，拼出来没变的不重画 */
function subscribe(changed: () => void) {
  const offTasks = bus.on('tasks:update', changed);
  const offWorkers = workers.subscribe(changed);
  return () => {
    offTasks();
    offWorkers();
  };
}
const latest = {
  task: (id: number) => db.tasks.get(id),
  workerTitle: (ref: string) => workers.get().rows[ref]?.title,
};

const ICON: Record<NonNullable<ReturnType<typeof eventOf>>, ReactNode> = {
  task: <IconClock />,
  'task-missed': <IconClock />,
  monitor: <IconWatch />,
  'monitor-failed': <IconWatch />,
  plugin: <IconArrow />,
  worker: <IconFork />,
  'worker-voided': <IconFork />,
  'worker-stopped': <IconFork />,
};

export const EventLine = memo(function EventLine({ row, isNew }: { row: MsgRow; isNew: boolean }) {
  const type = eventOf(row);
  const bodyId = useId();
  const [open, setOpen] = useState(() => openBodies.has(row.id));
  const body = textOf(row);
  const line = useSyncExternalStore(subscribe, () =>
    type ? rowEventLine(type, row, body, latest) : '',
  );
  if (!type) return null;
  const head = (
    <>
      {ICON[type]}
      <span className="evr-text">{line}</span>
      <ChatTime at={Date.parse(row.createdAt)} />
    </>
  );
  const bad = type === 'monitor-failed' ? '' : undefined;
  const fresh = isNew ? '' : undefined;
  if (!hasFoldedBody(type))
    return (
      <div className="evr" data-bad={bad} data-new={fresh} title={body}>
        {head}
      </div>
    );
  const toggle = () => {
    const next = !open;
    if (next) openBodies.add(row.id);
    else openBodies.delete(row.id);
    setOpen(next);
  };
  return (
    <div className="evt-box" data-new={fresh}>
      <button
        type="button"
        className="evr"
        data-bad={bad}
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={toggle}
      >
        {head}
        <Chevron edge="end" />
      </button>
      <div id={bodyId} className="lm-fold" data-open={open ? '' : undefined} inert={!open}>
        <div>
          <div className="evt-text ll-scrollbar" tabIndex={0}>
            {body}
          </div>
        </div>
      </div>
    </div>
  );
});
