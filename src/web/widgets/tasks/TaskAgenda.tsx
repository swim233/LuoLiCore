import { useEffect, useLayoutEffect, useRef } from 'react';
import type { FocusEvent, MouseEvent } from 'react';
import { Title } from '@luoli/ui/controls';
import { fmtClockIn } from '../../lib/zone';
import { agendaDays } from './agenda';
import { CheckSide, TaskEntry, UntilTag } from './card-parts';
import type { AgendaProps } from './card-parts';
import { chipEdges } from './card-rules';
import { ConvIdAvatar } from '../sessions/ConvList';
import { convLabel } from './where';
import { convNameOf } from '../../model/conv-kind';

/* 任务卡片：日程。按日子分组（小节标题「今天」「明天」「12-17 周三」…，个数靠右）；每组里一行的左边是钟点（定宽的一列），右边是内容（任务内容、所在会话和周期）。
   监听任务放在最后一组「监听」，没有钟点，右边是检查的情况。下一个要触发的定时任务那一行用选中行那种部件色的底，右边是小标签「23 分钟后」。
   筛选是卡片内容最上面一排小标签：「全部」加有进行中任务的会话（头像、标题、个数），点一个筛一个；放不下时这一排横着滚（滚轮也能滚），滚走了的那一头淡出，没滚走的那一头不淡出。
   列表放不下时自己滚，展开的详情也在里面。样式在 styles/card-tasks.css 的 .tt。 */
function Chips({ p }: { p: AgendaProps }) {
  const row = useRef<HTMLDivElement>(null);
  /* 两头还有没有被滚走的内容：滚走了的那一头淡出，没有的那一头不淡出（第一枚、最后一枚滚到头时外圈完整）。直接改属性，不走重画 */
  useLayoutEffect(() => {
    const el = row.current;
    if (!el) return;
    const mark = () => {
      const e = chipEdges(el.scrollLeft, el.clientWidth, el.scrollWidth);
      el.toggleAttribute('data-start', e.start);
      el.toggleAttribute('data-end', e.end);
    };
    mark();
    el.addEventListener('scroll', mark, { passive: true });
    const ro = new ResizeObserver(mark);
    ro.observe(el);
    return () => {
      el.removeEventListener('scroll', mark);
      ro.disconnect();
    };
  }, [p.counts.length]);
  /* 竖着的滚轮在这一排上变成横着滚（原生的监听才能 preventDefault） */
  useEffect(() => {
    const el = row.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
      e.preventDefault();
      e.stopPropagation();
      el.scrollLeft += e.deltaY;
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, []);
  if (p.counts.length < 2) return null;
  /* 点的那一枚没有全露出来时滚到看得见（留出滚动区的 scroll-padding：淡出带和外圈的位置） */
  const pick = (e: MouseEvent<HTMLButtonElement>, conv: string | null) => {
    p.pick(conv);
    e.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  };
  /* 键盘（Tab、Shift+Tab）或脚本把焦点放到一枚上时，这一排滚到那一枚和它的外圈完整露出来：浏览器只在整枚都在外面时才自己滚，半露的不滚，焦点环就被卡片边和淡出带切掉。
     鼠标点的不在这里滚（按下去的那一刻滚会把点的那一枚从鼠标下面移走，这一下点就丢了），由上面的 pick 在点完以后滚 */
  const onFocus = (e: FocusEvent<HTMLButtonElement>) => {
    if (e.currentTarget.matches(':focus-visible'))
      e.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };
  return (
    <div className="tt-chips" ref={row} role="group" aria-label="按会话筛选">
      <button
        type="button"
        className="tt-chip"
        aria-pressed={p.conv === null}
        onClick={(e) => pick(e, null)}
        onFocus={onFocus}
      >
        <span className="tt-chip-t">全部</span>
        <span className="tt-chip-n">{p.total}</span>
      </button>
      {p.counts.map((r) => {
        const name = convLabel(p.titles, r.id);
        const kind = p.titles.get(r.id)?.kind;
        return (
          <button
            key={r.id}
            type="button"
            className="tt-chip"
            data-av=""
            aria-pressed={p.conv === r.id}
            onClick={(e) => pick(e, r.id)}
            onFocus={onFocus}
          >
            <ConvIdAvatar convId={r.id} name={name} kind={kind} size={22} />
            {/* 筛选钮只写名字，不带标识 */}
            <span className="tt-chip-t">{convNameOf(name, kind)}</span>
            <span className="tt-chip-n">{r.count}</span>
          </button>
        );
      })}
    </div>
  );
}

export function TaskAgenda(p: AgendaProps) {
  const groups = agendaDays(p.timed, p.tz, p.now);
  return (
    <div className="tt">
      <Chips p={p} />
      <div className="tt-scroll ll-col-scroll">
        {groups.map((g) => (
          <section className="tt-sec" key={g.key} aria-label={g.label}>
            <Title level="sec" count={g.items.length}>
              {g.label}
            </Title>
            <div className="tt-list ll-row-list" role="list">
              {g.items.map((t) => {
                const next = t.id === p.nextId;
                return (
                  <TaskEntry
                    key={t.id}
                    task={t}
                    now={p.now}
                    tz={p.tz}
                    open={p.open.has(t.id)}
                    onToggle={() => p.toggle(t.id)}
                    selected={next}
                    lead={
                      <span className="tt-clock">{fmtClockIn(Date.parse(t.nextDueAt!), p.tz)}</span>
                    }
                    side={
                      next ? (
                        <span className="tt-s1">
                          <UntilTag task={t} now={p.now} />
                        </span>
                      ) : undefined
                    }
                  />
                );
              })}
            </div>
          </section>
        ))}
        {p.monitors.length > 0 && (
          <section className="tt-sec" aria-label="监听">
            <Title level="sec" count={p.monitors.length}>
              监听
            </Title>
            <div className="tt-list ll-row-list" role="list">
              {p.monitors.map((t) => (
                <TaskEntry
                  key={t.id}
                  task={t}
                  now={p.now}
                  tz={p.tz}
                  open={p.open.has(t.id)}
                  onToggle={() => p.toggle(t.id)}
                  side={<CheckSide task={t} now={p.now} />}
                />
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
