import { useEffect, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Roll } from '@luoli/ui/controls';
import { Pane, useGlide } from '@luoli/ui/scroll';
import { SwapStack, useFx, useSwap } from '../../components/Swap';
import { taskFx } from '../../model/task-fx';
import { failingCount, serverZone } from '../../model/tasks';
import type { TaskRow } from '../../model/types';
import type { Form } from '../types';
import {
  HERO_UNIT,
  TICKS,
  afterLine,
  heroOf,
  nextLabel,
  splitTasks,
  stampsOf,
  ticksOf,
} from './card-rules';
import type { HeroFace, Ticks } from './card-rules';
import type { useCollapse } from './collapse';
import { TaskItem } from './TaskItem';

/* 「任务」在桌面上的卡片（有进行中的任务时；没有、加载中、连不上、取失败时用列表原来的提示，见 Tasks.tsx），分小、大两种形态（ViewProps.form），样式在 styles/tasks-card.css：
   - 主视觉（两种形态都有）：大字是距下一个任务还有多久（分钟后、小时后、天后），只有监听任务时是任务的个数；下面是刻度（触发前的最后一小时，一分钟一格）。
   - 小形态（1×1，不滚动）：大字、刻度，底下一行下一个任务（钟点加任务内容），再一行「之后还有 14 个」（有执行失败的监听任务时后面接红色的一截）；
   - 大形态：大字，下面一块固定的（下一个任务、刻度、刻度下面一行钟点），再往下（宽的排法是右边）是之后的任务排成的时间线（自己一个窗格滚动）：
     每一项就是任务部件里原来的那一行（TaskItem），照时间线的样子摆（左边一条竖线，定时任务是空心的点，监听任务是亮的点，执行失败的是红点）。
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
    <div className="tk-hero" data-kind={face.kind}>
      {on ? (
        <Roll className="tk-big w-big" value={face.n} />
      ) : (
        <span className="tk-big w-big">{face.n.toLocaleString()}</span>
      )}
      <span className="tk-unit">{HERO_UNIT[face.kind]}</span>
    </div>
  );
}

/* 刻度：60 格，走过的（l）是部件色、越靠近现在越亮，现在那一格（hd）高 16、白色带光，没走到的是暗的。入场时走过的格子长高，样式里写 */
function TickRow({ t }: { t: Ticks }) {
  return (
    <div className="tk-ticks" aria-hidden="true">
      {Array.from({ length: TICKS }, (_, n) => (
        <i
          key={n}
          className={t.head === n ? 'hd' : n < t.walked ? 'l' : undefined}
          style={{ '--n': n } as CSSProperties}
        />
      ))}
    </div>
  );
}

/* 下一个任务那一行：钟点（监听任务写「监听」）加任务内容 */
function Next({ task, label }: { task: TaskRow; label: string }) {
  return (
    <p className="tk-next" title={task.action}>
      <b>{label}</b>
      {' · '}
      {task.action}
    </p>
  );
}

/** 时间线里一项前面那个点：定时任务空心，监听任务亮的淡蓝，执行失败的监听任务红 */
const dotKind = (t: TaskRow) => (t.monitor ? (t.monitor.failing ? 'bad' : 'mon') : 'sched');

export function TasksCard({
  form,
  active,
  now,
  collapse,
  whereOf,
  tail,
  expanded,
  onExpand,
}: {
  form: Form;
  /** 进行中的任务（至少一个） */
  active: TaskRow[];
  /** 任务那一行里「今天、明天」用的时刻，由部件每 30 秒更新 */
  now: number;
  /** 行进出场的动画参数（Tasks.tsx 里和全屏列表同一套） */
  collapse: ReturnType<typeof useCollapse>;
  whereOf: (c: TaskRow['conversation']) => string;
  /** 时间线最后接着的东西（「已结束」） */
  tail: ReactNode;
  /** 展开着的监听任务（任务 id）和展开、收起的回调：小形态里没有时间线，从大形态切过去再切回来时这些行重新挂上，展开的状态不能丢（留在 Tasks.tsx 里） */
  expanded: ReadonlySet<number>;
  onExpand: (id: number, open: boolean) => void;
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
  const g = useGlide('.task-row.is-live');
  const next = split.next!;
  const ticks = nextAt === null ? { walked: 0, head: null } : ticksOf(nextAt, nowMs);
  const label = nextLabel(next, nowMs, tz);
  const stamps = nextAt === null ? null : stampsOf(nextAt, nowMs, tz);
  const line = afterLine(split.after.length, failingCount(active));
  const hero = (
    <SwapStack
      items={items}
      className="tk-hs"
      render={(v, on) => <Hero face={faceOf(v, on)} on={on} />}
    />
  );
  if (form === 'small')
    return (
      <div className="tk" data-form="small">
        {hero}
        <div className="tk-prog w-up">
          <TickRow t={ticks} />
        </div>
        <div className="tk-foot">
          <Next task={next} label={label} />
          {line && (
            <p className="tk-after w-q">
              {line.rest}
              {line.rest && line.bad && ' · '}
              {line.bad && <span className="tk-bad">{line.bad}</span>}
            </p>
          )}
        </div>
      </div>
    );
  return (
    <div className="tk" data-form="large">
      {hero}
      <div className="tk-blk w-up">
        <Next task={next} label={label} />
        <div className="tk-prog">
          <TickRow t={ticks} />
        </div>
        {stamps && (
          <div className="tk-pt" aria-hidden="true">
            {stamps.start && <span>{stamps.start}</span>}
            {stamps.now && <span>{stamps.now}</span>}
            <span>{stamps.end}</span>
          </div>
        )}
      </div>
      <Pane className="tk-list">
        <div
          className="tasks tk-tl ll-pane-sc"
          ref={(el) => {
            g.list.current = el;
          }}
        >
          <i className="ll-glide" ref={(el) => void (g.glide.current = el)} aria-hidden="true" />
          <ol className="tk-line">
            <AnimatePresence initial={false}>
              {split.after.map((t) => (
                <motion.li key={t.id} className="tk-li" data-kind={dotKind(t)} {...collapse(t.id)}>
                  <TaskItem
                    task={t}
                    now={now}
                    where={whereOf(t.conversation)}
                    open={expanded.has(t.id)}
                    onOpenChange={(v) => onExpand(t.id, v)}
                  />
                </motion.li>
              ))}
            </AnimatePresence>
          </ol>
          {tail}
        </div>
      </Pane>
    </div>
  );
}
