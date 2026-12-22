import { easeLinear } from './ease';
import type { Ease } from './ease';
import type { Cue, Upd } from './cues';

/* 一个数的补间：从 from 走到 to，有起点、时长、曲线。数字、横条的宽、图里每一根的高度、淡入的程度都是一个 Tw。
   值变了（新数据）不重来：从当前画到的值接着走（retarget）。
   纯逻辑、不碰 DOM：时间由调用的人传进来（performance.now 的时间轴），要看的钟只用下面四项（引擎的 Clock 满足它）。 */
export interface TwClock {
  /** 钟每回到入场之前（reset）、每次开始入场（begin）加 1：Tw 看到变了就回到入场之前 */
  epoch: number;
  /** 入场开始了没有 */
  started: boolean;
  /** 动画关着：一律直接到位 */
  instant: boolean;
  /** 入场开始的时刻 */
  t0: number;
}

export class Tw {
  /** pre：入场还没开始（数不写、图不画）；run：在走（含还没到起点的等待，以及走完停在目标上） */
  phase: 'pre' | 'run' = 'pre';
  from = 0;
  to = 0;
  start = 0;
  dur = 0;
  ease: Ease = easeLinear;
  private epoch = -1;
  /** 入场开始以后才挂上的（比如排行里新出现的一行、过了整点新长出来的一根）：不等「入场的钟」，从挂上那一刻起走 */
  private late: boolean | null = null;

  get pre() {
    return this.phase === 'pre';
  }
  value(now: number): number {
    if (this.phase === 'pre') return 0;
    if (this.dur <= 0 || now >= this.start + this.dur) return this.to;
    if (now <= this.start) return this.from;
    return this.from + (this.to - this.from) * this.ease((now - this.start) / this.dur);
  }
  /** 走完的时刻（pre 时是 0） */
  end() {
    return this.phase === 'run' ? this.start + this.dur : 0;
  }
  /** 每次渲染都调（反复调结果一样）：照钟的状态、目标值把自己摆对 */
  sync(clock: TwClock, target: number, cue: Cue, upd: Upd, now: number) {
    if (this.late === null) this.late = clock.started;
    if (this.epoch !== clock.epoch) {
      this.epoch = clock.epoch;
      this.phase = 'pre';
    }
    if (!clock.started) {
      this.phase = 'pre';
      this.to = target;
      return;
    }
    if (this.phase === 'pre') {
      this.from = 0;
      this.to = target;
      if (clock.instant) {
        this.from = target;
        this.start = now;
        this.dur = 0;
      } else {
        this.start = this.late ? Math.max(now, clock.t0 + cue.delay) : clock.t0 + cue.delay;
        this.dur = cue.dur;
        this.ease = cue.ease;
      }
      this.phase = 'run';
      return;
    }
    if (target === this.to) return;
    /* 新数据来了：还没到起点就换目标；在走就从当前画到的值接着走（时长取剩下的和更新的时长里长的）；已经走完就按更新的时长走 */
    if (clock.instant) {
      this.from = target;
      this.to = target;
      this.start = now;
      this.dur = 0;
      return;
    }
    if (now < this.start) {
      this.to = target;
      return;
    }
    const cur = this.value(now);
    const remain = this.start + this.dur - now;
    this.from = cur;
    this.to = target;
    this.start = now;
    this.dur = remain > 0 ? Math.max(remain, upd.dur) : upd.dur;
    this.ease = upd.ease;
  }
  /** 挂上时就从 0 走一遍（点切换换了一张图）：不看入场的钟，从现在起等 cue.delay。入场还没开始时什么也不做 */
  enter(clock: TwClock, target: number, cue: Cue, now: number) {
    if (!clock.started) return;
    this.epoch = clock.epoch;
    this.late = true;
    this.phase = 'run';
    this.from = clock.instant ? target : 0;
    this.to = target;
    this.start = clock.instant ? now : now + cue.delay;
    this.dur = clock.instant ? 0 : cue.dur;
    this.ease = cue.ease;
  }
  /** 直接到位，不走：值的变化不是新数据（卡片里每小时画几根换了、对应的根换了意思）时用。入场还没开始时什么也不做（那时本来就是 pre） */
  jump(clock: TwClock, target: number, now: number) {
    if (!clock.started) return;
    this.epoch = clock.epoch;
    this.late = true;
    this.phase = 'run';
    this.from = target;
    this.to = target;
    this.start = now;
    this.dur = 0;
  }
}
