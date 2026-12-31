import { useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import type { TaskRow } from '../../model/types';
import type { Slot } from './groups';
import { useSlots } from './slots';

type TaskSlot = Extract<Slot<TaskRow>, { task: unknown }>;

/* 那一行要收起来了，焦点还在里面：给顶上来的那一行，下面没有了给上面一行，一行都没有给卡片的名字、整页或者外面能接的一块 */
function passFocus(slot: HTMLElement) {
  if (!slot.contains(document.activeElement)) return;
  const rows = [...slot.parentElement!.children].filter(
    (el) => el === slot || el.matches('[data-task]:not([data-gone])'),
  );
  const i = rows.indexOf(slot);
  const next = (rows[i + 1] ?? rows[i - 1])?.querySelector<HTMLElement>('button');
  const home =
    slot.closest('.card')?.querySelector<HTMLElement>('.card-open') ??
    slot.closest<HTMLElement>('[tabindex="-1"], [role="tabpanel"]');
  (next ?? home)?.focus({ preventScroll: true });
}

/** 一列任务，中间夹着日期这类小标题。来了的长出来，走了的收起来，别的格子的元素都不换。flies 是哪几格里的字飞进整页（不写是都飞）。
    sheet 换了就是换了一批：没有了的、新有的都直接换，还在的留着 */
export function TaskList({
  slots,
  flies,
  sheet,
  children,
}: {
  slots: readonly Slot<TaskRow>[];
  flies?: ReadonlySet<string>;
  sheet?: number;
  children: (slot: TaskSlot, fly: boolean) => ReactNode;
}) {
  const shown = useSlots(slots, sheet);
  const root = useRef<HTMLDivElement>(null);
  /* 先把焦点交出去再停用 */
  useLayoutEffect(() => {
    for (const el of root.current!.querySelectorAll<HTMLElement>(':scope > .tk-slot')) {
      const gone = el.hasAttribute('data-gone');
      if (gone === el.inert) continue;
      if (gone) passFocus(el);
      el.inert = gone;
    }
  });
  return (
    <div className="tk-list" ref={root}>
      {shown.map(({ key, slot, gone, fresh }) => {
        const fly = !gone && (flies?.has(slot.key) ?? true);
        return (
          <div
            key={key}
            className="tk-slot"
            data-slot={slot.key}
            data-task={'task' in slot ? slot.task.id : undefined}
            data-gone={gone ? '' : undefined}
            data-fresh={fresh ? '' : undefined}
          >
            <div className="tk-slot-in">
              {'task' in slot ? (
                children(slot, fly)
              ) : (
                <h4 className="tk-day" data-aside="">
                  <span data-fly={fly ? slot.key : undefined}>{slot.label}</span>
                </h4>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
