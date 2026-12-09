import { Count, Empty, RowButton, RowList, Title } from '@luoli/ui/controls';
import { Col, ColHead, ColScroll, HeadLine } from '@luoli/ui/layout';
import { useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { fmtWhen } from '../../lib/zone';
import { END_TEXT, endKind, scheduleLine, serverZone } from '../../model/tasks';
import type { TaskRow } from '../../model/types';
import { CheckBrief } from './TaskParts';
import { convTitleOf } from './where';
import type { Sections } from './tasks-rules';

/* 「任务」全屏的主栏：栏头是「全部任务」（筛了会话时是那个会话的标题）加最淡的「N 个进行中」；下面三节，各一个小节标题带个数：
   定时（按下次触发的先后）、监听、已结束（默认收着，标题左边一个折叠的箭头，后面写「最近 30 天 · N 个」）。
   每行：任务内容（最多两行）；下面一行周期或条件的人话、由谁创建、所在的会话（筛了会话时不写会话）。右边：定时任务写下次触发的时刻，监听任务写检查的情况，
   已结束的写怎么结束的和时间。整行能点，点了选中，右栏是它的详情；都不带箭头，行上没有别的操作。 */
/** 把这一行滚到滚动区中间（用排版的位置算，不用 scrollIntoView：打开全屏的形变期间窗口带着缩放，量出来的位置不准） */
function scrollRowIntoView(scroller: HTMLElement, id: number) {
  const row = scroller.querySelector<HTMLElement>(`.tk-row[data-id="${id}"]`);
  if (!row) return;
  let top = 0;
  for (
    let el: HTMLElement | null = row;
    el && el !== scroller;
    el = el.offsetParent as HTMLElement | null
  )
    top += el.offsetTop;
  scroller.scrollTop = Math.max(0, top - (scroller.clientHeight - row.offsetHeight) / 2);
}

function TaskRowItem({
  task,
  now,
  selected,
  withConv,
  onPick,
}: {
  task: TaskRow;
  now: number;
  selected: boolean;
  /** 行里写所在会话（没筛会话时写） */
  withConv: boolean;
  onPick: (id: number) => void;
}) {
  const tz = serverZone();
  const end = endKind(task);
  const meta = [scheduleLine(task, tz), `由 ${task.requestedBy.name} 创建`];
  if (withConv) meta.push(convTitleOf(task.conversation));
  let side: ReactNode;
  if (end)
    side = (
      <span className="ll-row-meta">
        {END_TEXT[end]}
        {task.endedAt ? ` ${fmtWhen(Date.parse(task.endedAt), tz, now)}` : ''}
      </span>
    );
  else if (task.monitor) side = <CheckBrief task={task} now={now} />;
  else
    side = (
      <span className="tk-next" title="下次触发">
        {task.nextDueAt ? fmtWhen(Date.parse(task.nextDueAt), tz, now) : ''}
      </span>
    );
  return (
    <div role="listitem">
      <RowButton
        wrap
        className={'tk-row' + (end ? ' is-ended' : '')}
        data-id={task.id}
        selected={selected}
        onClick={() => onPick(task.id)}
        title={task.action}
        sub={meta.join(' · ')}
        side={side}
      />
    </div>
  );
}

function Section({
  title,
  list,
  now,
  sel,
  withConv,
  onPick,
}: {
  title: string;
  list: TaskRow[];
  now: number;
  sel: number | null;
  withConv: boolean;
  onPick: (id: number) => void;
}) {
  if (!list.length) return null;
  return (
    <section className="tk-sec" aria-label={title}>
      <Title level="sec" count={list.length}>
        {title}
      </Title>
      <RowList role="list">
        {list.map((t) => (
          <TaskRowItem
            key={t.id}
            task={t}
            now={now}
            selected={sel === t.id}
            withConv={withConv}
            onPick={onPick}
          />
        ))}
      </RowList>
    </section>
  );
}

export function TaskMain({
  title,
  activeCount,
  sections,
  notice,
  empty,
  now,
  sel,
  conv,
  endedOpen,
  onToggleEnded,
  onPick,
  reveal,
  revealTick,
}: {
  title: string;
  /** 现在列着的进行中的任务数；还没取到时是 null（栏头不写） */
  activeCount: number | null;
  sections: Sections<TaskRow>;
  /** 任务还没取到时写什么（加载中、读取失败、取任务出错）；取到了是 null */
  notice: ReactNode;
  /** 一个任务都没有（进行中的、最近 30 天结束的都没有）时写什么 */
  empty: ReactNode;
  now: number;
  sel: number | null;
  conv: string | null;
  endedOpen: boolean;
  onToggleEnded: () => void;
  onPick: (id: number) => void;
  /** 进来时要滚到看得见的任务（「下一件」带来的）；没有是 null。revealTick 加一就再滚一次（形变结束以后） */
  reveal: number | null;
  revealTick: number;
}) {
  const withConv = conv === null;
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const scroller = body.current?.parentElement;
    if (reveal !== null && scroller) scrollRowIntoView(scroller, reveal);
  }, [reveal, revealTick, conv, endedOpen, sections.timed.length, sections.monitors.length]);
  const nothing = !sections.timed.length && !sections.monitors.length && !sections.ended.length;
  return (
    <Col side="main" aria-label="任务列表">
      <ColHead>
        <HeadLine>
          <Title level="page">{title}</Title>
          {activeCount !== null && <Count>{`${activeCount} 个进行中`}</Count>}
        </HeadLine>
      </ColHead>
      <ColScroll underHead className="tk-scroll">
        <div ref={body} className="tk-body">
          {notice ??
            (nothing ? (
              empty
            ) : (
              <>
                <Section
                  title="定时"
                  list={sections.timed}
                  now={now}
                  sel={sel}
                  withConv={withConv}
                  onPick={onPick}
                />
                <Section
                  title="监听"
                  list={sections.monitors}
                  now={now}
                  sel={sel}
                  withConv={withConv}
                  onPick={onPick}
                />
                {!sections.timed.length && !sections.monitors.length && (
                  <Empty flat title="没有进行中的任务" />
                )}
                {sections.ended.length > 0 && (
                  <section className="tk-sec" aria-label="已结束">
                    <Title
                      level="sec"
                      expanded={endedOpen}
                      onToggle={onToggleEnded}
                      count={`最近 30 天 · ${sections.ended.length} 个`}
                    >
                      已结束
                    </Title>
                    {endedOpen && (
                      <RowList role="list">
                        {sections.ended.map((t) => (
                          <TaskRowItem
                            key={t.id}
                            task={t}
                            now={now}
                            selected={sel === t.id}
                            withConv={withConv}
                            onPick={onPick}
                          />
                        ))}
                      </RowList>
                    )}
                  </section>
                )}
              </>
            ))}
        </div>
      </ColScroll>
    </Col>
  );
}
