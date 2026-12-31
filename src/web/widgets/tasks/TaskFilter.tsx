import { useRef } from 'react';
import type { MouseEvent } from 'react';
import { Count, Seg } from '@luoli/ui/controls';
import { convNameOf } from '../../model/conv-kind';
import type { TaskRow } from '../../model/types';
import { useSideScroll } from './scroll-ends';
import type { ConvCount } from './tasks-rules';
import { convTitleOf } from './where';

const ALL = '';

/** 按会话筛：「全部」加有进行中任务的会话，各带个数 */
export function TaskFilter({
  counts,
  convs,
  total,
  conv,
  onPick,
}: {
  counts: readonly ConvCount[];
  /** 会话的名字和种类来自任务带的，会话列表里可能已经没有它了 */
  convs: ReadonlyMap<string, TaskRow['conversation']>;
  total: number;
  conv: string | null;
  onPick: (conv: string | null) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useSideScroll(ref, counts.length);
  const show = (el: Element | null) =>
    el?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  const items = [{ id: ALL, name: '全部', count: total }].concat(
    counts.map(({ id, count }) => {
      const c = convs.get(id)!;
      return { id, name: convNameOf(convTitleOf(c), c.kind), count };
    }),
  );
  return (
    <div className="tk-filter" ref={ref}>
      <Seg
        label="按会话筛选"
        value={conv ?? ALL}
        onPick={(id) => onPick(id === ALL ? null : id)}
        items={items.map(({ id, name, count }) => [
          id,
          <span data-aside="">
            <span className="tk-filter-t">{name}</span>
            <Count>{count}</Count>
          </span>,
        ])}
        /* 半露着的那一颗：点了、键盘走到时滚到全露出来。鼠标按下的时候不滚，不然它从指针下面挪走，这一下就点空了 */
        onClick={(e: MouseEvent) => show((e.target as Element).closest('button'))}
        onFocus={(e) => e.target.matches(':focus-visible') && show(e.target)}
      />
    </div>
  );
}
