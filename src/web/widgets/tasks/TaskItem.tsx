import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { KindTag } from '../../components/ConvName';
import { fmtClockIn } from '../../lib/zone';
import { convNameOf } from '../../model/conv-kind';
import type { TaskRow } from '../../model/types';
import { scheduleParts, sideOf } from './item-rules';
import { TaskDetail } from './TaskDetail';
import { convTitleOf } from './where';

/** 一个任务：一行，点了就地展开。卡片和整页是同一份结构，大小在各自的样式里（card-tasks.css、tasks-full.css）。
    两边写着同名的 data-fly：时刻、标题、右边、会话名、标识、周期的头一段各飞各的 */
export function TaskItem({
  task,
  today,
  scope,
  open,
  fly,
  tz,
  now,
  onTurn,
}: {
  task: TaskRow;
  today: boolean;
  scope: 'card' | 'page';
  open: boolean;
  fly: boolean;
  tz: string | undefined;
  now: number;
  onTurn: (id: number) => void;
}) {
  const id = useId();
  const { conversation: conv } = task;
  const title = convTitleOf(conv);
  const side = sideOf(task, tz, now, today);
  const [every, ...rest] = scheduleParts(task.scheduleText);
  const name = (part: string) => (fly ? `${part}${task.id}` : undefined);
  const text = useRef<HTMLSpanElement>(null);
  const cut = useCut(text, open);
  /* 展开过才挂详情，以后留着：收起的途中还要看得见 */
  const [shown, setShown] = useState(open);
  if (open && !shown) setShown(true);
  const at = task.status === 'active' && task.nextDueAt;
  const page = scope === 'page';
  return (
    /* 没飞的给飞着的让路（shell/aside.ts）：整行都不飞的一起亮，右边那一格离别的字远，自己算 */
    <div
      className="tk-box"
      data-open={open ? '' : undefined}
      data-at={at ? '' : undefined}
      data-aside=""
    >
      <button
        type="button"
        className="tk-row"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => onTurn(task.id)}
      >
        {at && (
          <time className="tk-at" dateTime={at}>
            <span data-fly={name('a')}>{fmtClockIn(Date.parse(at), tz)}</span>
          </time>
        )}
        <span className="tk-title" ref={text} data-fly={name('t')}>
          {task.title ?? task.action}
        </span>
        <span
          className="tk-side"
          data-tone={side.tone}
          title={side.hint}
          data-fly={name('r')}
          data-aside=""
        >
          {side.text}
        </span>
        <span className="tk-sub">
          <span className="tk-conv" data-fly={name('c')}>
            {convNameOf(title, conv.kind)}
          </span>
          <span className="tk-kind" data-fly={name('k')}>
            <KindTag kind={conv.kind} title={title} />
          </span>
          <span className="tk-every" data-fly={name('e')}>{`· ${every}`}</span>
          {/* 卡片窄，后面几段不写：展开里有整句 */}
          {page && rest.length > 0 && (
            <span className="tk-rest">
              {rest.map((part) => (
                <span key={part}>{part}</span>
              ))}
            </span>
          )}
        </span>
      </button>
      <div className="tk-fold" id={id} data-open={open ? '' : undefined} inert={!open}>
        {shown && (
          <TaskDetail
            task={task}
            scope={scope}
            shown={open}
            whole={cut || task.action !== (task.title ?? task.action)}
            tz={tz}
            now={now}
          />
        )}
      </div>
    </div>
  );
}

/** 标题在这一行里放不下（展开时才看）：放得下、又没有另起标题的，展开里不再写一遍 */
export function useCut(ref: RefObject<HTMLElement | null>, on: boolean) {
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    if (!on) return;
    const el = ref.current!;
    const look = () => setCut(el.scrollWidth > el.clientWidth);
    look();
    const ro = new ResizeObserver(look);
    ro.observe(el);
    return () => ro.disconnect();
  }, [on]);
  return cut;
}
