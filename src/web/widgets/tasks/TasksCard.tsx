import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button, Empty, Roll, Tag } from '@luoli/ui/controls';
import { SwapStack, useFx, useSwap } from '../../components/Swap';
import { fmtWhen } from '../../lib/zone';
import { taskFx } from '../../model/task-fx';
import { useLinkPhase } from '../../model/link';
import { useBusRev } from '../../model/rev';
import { refreshTasks } from '../../model/sync';
import {
  activeTasks,
  checkBrief,
  scheduleLine,
  serverZone,
  tasksProblem,
  tasksReady,
} from '../../model/tasks';
import type { TaskRow } from '../../model/types';
import { useAssistantName } from '../../model/who';
import type { CardProps } from '../types';
import {
  HERO_UNIT,
  TICKS,
  fitRows,
  heroOf,
  nextLabel,
  splitTasks,
  stampsOf,
  ticksOf,
} from './card-rules';
import type { HeroFace, Ticks } from './card-rules';
import { useClockTick } from './TaskItem';
import { convTitleOf } from './where';

/* 「任务」在桌面上的卡片（第四列、下面两行）：从上到下是
   - 很大的渐变数字：距下一个任务还有多久（分钟后、小时后、天后），只有监听任务时是任务的个数；
   - 「下一件」：钟点加任务内容，最多两行；点它进任务的全屏（选中这个任务留给任务全屏那一步）；
   - 刻度：触发前的最后一小时，60 格，一分钟一格，下面三个时刻（一小时前、现在、触发的时刻）；离触发超过一小时时全暗，只有触发的时刻；
   - 之后的任务：一条竖线串着，每项是任务做什么、周期和所在的会话，右边是下次触发的时刻或标签（监听任务：上次执行、「条件成立」「执行失败」）；
     放不下的整项藏掉，不滚。
   没有任务（加载中、连不上、取失败、确实没有）时写提示。样式在 styles/card-tasks.css。
   大字的单位换了（分钟后 → 小时后、有定时任务 ↔ 只有监听任务）时，旧的下沉淡掉、新的浮上来（components/Swap.tsx）；按现场补发的变化不放（model/task-fx.ts）。
   「还有多久」和刻度每分钟动一次：定时器对齐到离下次触发的整分钟，只让这张卡片重画，不是每秒。 */

const MIN = 60_000;

/** 每分钟重画一次，对齐到离下次触发的整分钟（大字的分钟数、刻度的格数正好在这一刻变）。没有下次触发（只有监听任务）时不用。
    标签页在后台时定时器会被拖慢，回到前台马上重画。重画时取现在的时刻（Date.now()），这里只是个叫醒的钟 */
function useMinuteClock(due: number | null): void {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (due === null) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      clearTimeout(timer);
      const wait = (((due - Date.now()) % MIN) + MIN) % MIN || MIN;
      timer = setTimeout(() => {
        setTick((n) => n + 1);
        arm();
      }, wait + 20);
    };
    const wake = () => {
      if (document.visibilityState !== 'visible') return;
      setTick((n) => n + 1);
      arm();
    };
    arm();
    document.addEventListener('visibilitychange', wake);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [due]);
}

function Hero({ face, on }: { face: HeroFace; on: boolean }) {
  return (
    <div className="dk-big" data-kind={face.kind}>
      {on ? (
        <Roll className="dk-big-n" value={face.n} />
      ) : (
        <span className="dk-big-n">{face.n.toLocaleString()}</span>
      )}
      <span className="dk-big-unit">{HERO_UNIT[face.kind]}</span>
    </div>
  );
}

/* 刻度：60 格，走过的（l）是部件色，现在那一格（hd）高一些、白色，没走到的是暗的 */
function TickRow({ t }: { t: Ticks }) {
  return (
    <div className="dk-tk-ticks" aria-hidden="true">
      {Array.from({ length: TICKS }, (_, n) => (
        <i key={n} className={t.head === n ? 'hd' : n < t.walked ? 'l' : undefined} />
      ))}
    </div>
  );
}

/** 时间线里一项前面那个点：定时任务空心，监听任务亮的淡蓝，执行失败的监听任务红 */
const dotKind = (t: TaskRow) => (t.monitor ? (t.monitor.failing ? 'bad' : 'mon') : 'sched');

/* 之后的任务：一项一项排，高度不够时把放不下的整项藏掉（不留半截），竖线只画到最后一项。
   量的是各项自然的高度（先都显示出来量，再藏）；列表自己的高度变了、任务变了都重新量 */
function Later({ list, now }: { list: TaskRow[]; now: number }) {
  const box = useRef<HTMLOListElement>(null);
  const fit = () => {
    const el = box.current;
    if (!el) return;
    const kids = [...el.children] as HTMLElement[];
    for (const k of kids) k.hidden = false;
    const gap = parseFloat(getComputedStyle(el).rowGap) || 0;
    const n = fitRows(
      kids.map((k) => k.offsetHeight),
      gap,
      el.clientHeight,
    );
    kids.forEach((k, i) => (k.hidden = i >= n));
    const last = kids[n - 1];
    el.style.setProperty('--dk-rail', (last ? last.offsetTop + 1 : 0) + 'px');
  };
  useLayoutEffect(fit);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const tz = serverZone();
  return (
    <ol className="dk-tk-later" ref={box} aria-label="之后的任务">
      {list.map((t) => {
        const meta = [
          scheduleLine(t, tz),
          `由 ${t.requestedBy.name} 创建`,
          convTitleOf(t.conversation),
        ];
        const brief = t.monitor ? checkBrief(t.monitor, tz, now) : null;
        const next = t.nextDueAt ? Date.parse(t.nextDueAt) : 0;
        return (
          <li key={t.id} className="dk-tk-li" data-kind={dotKind(t)}>
            <span className="dk-tk-t" title={t.action}>
              {t.action}
            </span>
            <span className="dk-tk-s">{meta.join(' · ')}</span>
            <span className="dk-tk-side">
              {brief ? (
                brief.kind === 'failing' ? (
                  <Tag tone="danger" title={brief.hint}>
                    {brief.text}
                  </Tag>
                ) : brief.kind === 'matching' ? (
                  <Tag tone="accent" title={brief.hint}>
                    {brief.text}
                  </Tag>
                ) : (
                  <span className="dk-tk-when" data-quiet="" title={brief.hint}>
                    {brief.text}
                  </span>
                )
              ) : (
                <span className="dk-tk-when" title="下次触发">
                  {next ? fmtWhen(next, tz, now) : ''}
                </span>
              )}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/* 刻度下面中间那个时刻（现在）对着「现在」那一格：横向位置取那一格的中线，夹在左右两个时刻之间（各留 8） */
function fitStamps(prog: HTMLElement) {
  const bar = prog.querySelector<HTMLElement>('.dk-tk-ticks');
  const row = prog.querySelector<HTMLElement>('.dk-tk-stamps');
  const head = bar?.querySelector<HTMLElement>('i.hd');
  if (!bar || !row || !head || row.children.length < 3) return;
  const mid = row.children[1] as HTMLElement;
  const b = bar.getBoundingClientRect();
  const h = head.getBoundingClientRect();
  const cx = h.left + h.width / 2 - b.left;
  const w = mid.offsetWidth;
  const lo = (row.children[0] as HTMLElement).offsetWidth + 8 + w / 2;
  const hi = bar.clientWidth - (row.children[2] as HTMLElement).offsetWidth - 8 - w / 2;
  mid.style.left = Math.max(lo, Math.min(hi, cx)) + 'px';
}

function Body({
  active,
  now,
  openTasks,
}: {
  active: TaskRow[];
  now: number;
  openTasks: () => void;
}) {
  const split = splitTasks(active);
  const nextAt = split.scheduled && split.next?.nextDueAt ? Date.parse(split.next.nextDueAt) : null;
  useMinuteClock(nextAt);
  const nowMs = Date.now();
  const tz = serverZone();
  const live = heroOf(split, active.length, nowMs);
  const fx = useFx(() => taskFx.mark());
  const items = useSwap(live, live.kind, fx);
  /* 一叠里在场的那一项用实时的数据，退场的留着它当时的样子 */
  const faceOf = (v: HeroFace, on: boolean): HeroFace => (on ? live : v);
  const next = split.next!;
  const ticks = nextAt === null ? { walked: 0, head: null } : ticksOf(nextAt, nowMs);
  const stamps = nextAt === null ? null : stampsOf(nextAt, nowMs, tz);
  const prog = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (prog.current) fitStamps(prog.current);
  });
  useEffect(() => {
    const el = prog.current;
    if (!el) return;
    const ro = new ResizeObserver(() => fitStamps(el));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div className="dk-tk">
      <SwapStack
        items={items}
        className="dk-tk-hs"
        render={(v, on) => <Hero face={faceOf(v, on)} on={on} />}
      />
      <button type="button" className="dk-tk-next" title={next.action} onClick={openTasks}>
        <b>{nextLabel(next, nowMs, tz)}</b>
        {' · '}
        {next.action}
      </button>
      <div className="dk-tk-prog" ref={prog}>
        <TickRow t={ticks} />
        {stamps && (
          <div className="dk-tk-stamps" aria-hidden="true">
            {stamps.start && <span>{stamps.start}</span>}
            {stamps.now && <span>{stamps.now}</span>}
            <span>{stamps.end}</span>
          </div>
        )}
      </div>
      {split.after.length > 0 && <Later list={split.after} now={now} />}
    </div>
  );
}

const EVENTS = [
  'tasks:update',
  'data:reset',
  'link',
  'conv:update',
  'conv:add',
  'today:update',
] as const;

export function TasksCard({ handle }: CardProps) {
  const phase = useLinkPhase();
  useBusRev([...EVENTS]);
  const now = useClockTick();
  const name = useAssistantName();
  // 取任务失败只影响这个部件（写原因），和连接状态分开
  const ready = phase === 'ready' && tasksReady();
  const problem = phase === 'ready' ? tasksProblem() : null;
  const active = ready ? activeTasks() : [];
  if (ready && active.length)
    return <Body active={active} now={now} openTasks={() => handle.openFull('tasks')} />;
  let notice: React.ReactNode;
  if (phase === 'loading' || (phase === 'ready' && !ready && !problem))
    notice = <Empty flat title="加载中…" />;
  else if (phase === 'down')
    notice = (
      <Empty flat title="与核心服务的连接中断">
        自动重连中
      </Empty>
    );
  else if (problem)
    notice = (
      <Empty
        flat
        title={problem.title}
        action={
          <Button size="sm" onClick={() => void refreshTasks()}>
            重试
          </Button>
        }
      >
        {problem.detail && <div>{problem.detail}</div>}
      </Empty>
    );
  else
    notice = (
      <Empty flat title="当前没有任务">
        与{name}对话以创建任务
      </Empty>
    );
  return <div className="dk-note">{notice}</div>;
}
