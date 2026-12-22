import { describe, expect, it } from 'vitest';
import { easeLinear } from './ease';
import type { Cue, Upd } from './cues';
import { Tw } from './tween';
import type { TwClock } from './tween';

const clock = (over: Partial<TwClock> = {}): TwClock => ({
  epoch: 0,
  started: false,
  instant: false,
  t0: 0,
  ...over,
});
const cue = (delay: number, dur: number): Cue => ({ delay, dur, ease: easeLinear });
const upd = (dur: number): Upd => ({ dur, ease: easeLinear });

describe('Tw：一个数的补间', () => {
  it('enter（点切换换了一张图）：不看入场的钟，从现在起等 delay，从 0 走到目标；之后数变了照常走', () => {
    const tw = new Tw();
    const c = clock({ started: true, t0: 0, epoch: 1 });
    tw.enter(c, 10, cue(100, 400), 5000);
    tw.sync(c, 10, cue(100, 400), upd(500), 5000);
    expect(tw.value(5100)).toBe(0);
    expect(tw.value(5300)).toBeCloseTo(5, 6);
    expect(tw.value(5500)).toBe(10);
    tw.sync(c, 20, cue(100, 400), upd(500), 6000);
    expect(tw.value(6000)).toBe(10);
    expect(tw.value(6500)).toBe(20);
  });

  it('enter：入场还没开始时什么也不做；动画关着时直接到位', () => {
    const tw = new Tw();
    tw.enter(clock(), 10, cue(0, 400), 0);
    expect(tw.pre).toBe(true);
    tw.enter(clock({ started: true, instant: true }), 10, cue(100, 400), 0);
    expect(tw.value(0)).toBe(10);
  });

  it('入场开始以前是 pre，值是 0（数不写、图不画）', () => {
    const tw = new Tw();
    tw.sync(clock(), 10, cue(0, 1000), upd(500), 0);
    expect(tw.pre).toBe(true);
    expect(tw.value(5000)).toBe(0);
    expect(tw.end()).toBe(0);
  });

  it('入场开始以后：等 delay，再按时长从 0 走到目标，走完停在目标上', () => {
    const tw = new Tw();
    const c = clock({ started: true, t0: 1000, epoch: 1 });
    tw.sync(c, 10, cue(100, 1000), upd(500), 1000);
    expect(tw.pre).toBe(false);
    expect(tw.value(1000)).toBe(0);
    expect(tw.value(1100)).toBe(0);
    expect(tw.value(1600)).toBeCloseTo(5, 6);
    expect(tw.value(2100)).toBe(10);
    expect(tw.value(9999)).toBe(10);
    expect(tw.end()).toBe(2100);
  });

  it('反复调 sync 结果一样（每次渲染都调）', () => {
    const tw = new Tw();
    const c = clock({ started: true, t0: 0, epoch: 1 });
    tw.sync(c, 10, cue(0, 1000), upd(500), 0);
    const a = [tw.from, tw.to, tw.start, tw.dur];
    tw.sync(c, 10, cue(0, 1000), upd(500), 300);
    tw.sync(c, 10, cue(0, 1000), upd(500), 600);
    expect([tw.from, tw.to, tw.start, tw.dur]).toEqual(a);
  });

  it('新数据来了：从当前画到的值接着走，不从 0 重来；时长取剩下的和更新的里长的', () => {
    const tw = new Tw();
    const c = clock({ started: true, t0: 0, epoch: 1 });
    tw.sync(c, 10, cue(0, 1000), upd(300), 0);
    // 走到一半（5）时目标变成 20：从 5 走，剩下 500、更新 300，取 500
    tw.sync(c, 20, cue(0, 1000), upd(300), 500);
    expect(tw.value(500)).toBeCloseTo(5, 6);
    expect(tw.value(750)).toBeCloseTo(12.5, 6);
    expect(tw.value(1000)).toBe(20);
  });

  it('走完以后来了新数据：按更新的时长从旧值走到新值', () => {
    const tw = new Tw();
    const c = clock({ started: true, t0: 0, epoch: 1 });
    tw.sync(c, 10, cue(0, 1000), upd(400), 0);
    tw.sync(c, 30, cue(0, 1000), upd(400), 2000);
    expect(tw.value(2000)).toBe(10);
    expect(tw.value(2200)).toBeCloseTo(20, 6);
    expect(tw.value(2400)).toBe(30);
  });

  it('还没到起点（在等 delay）就换目标：直接换，起点不变', () => {
    const tw = new Tw();
    const c = clock({ started: true, t0: 0, epoch: 1 });
    tw.sync(c, 10, cue(200, 1000), upd(300), 0);
    tw.sync(c, 40, cue(200, 1000), upd(300), 100);
    expect(tw.start).toBe(200);
    expect(tw.value(700)).toBeCloseTo(20, 6);
    expect(tw.value(1200)).toBe(40);
  });

  it('动画关着（instant）：入场、更新都直接到位', () => {
    const tw = new Tw();
    const c = clock({ started: true, t0: 0, epoch: 1, instant: true });
    tw.sync(c, 10, cue(0, 1000), upd(400), 0);
    expect(tw.value(0)).toBe(10);
    tw.sync(c, 30, cue(0, 1000), upd(400), 10);
    expect(tw.value(10)).toBe(30);
  });

  it('入场开始以后才挂上的（新长出来的一根）：不等入场的钟，从挂上那一刻起走', () => {
    const tw = new Tw();
    const c = clock({ started: true, t0: 0, epoch: 1 });
    tw.sync(c, 10, cue(100, 1000), upd(400), 5000);
    expect(tw.value(5000)).toBe(0);
    expect(tw.value(5500)).toBeCloseTo(5, 6);
    expect(tw.value(6000)).toBe(10);
  });

  it('钟回到入场之前（epoch 变了、started 变 false）：回到 pre，再开始再走一遍', () => {
    const tw = new Tw();
    const c = clock({ started: true, t0: 0, epoch: 1 });
    tw.sync(c, 10, cue(0, 1000), upd(400), 0);
    c.started = false;
    c.epoch = 2;
    tw.sync(c, 10, cue(0, 1000), upd(400), 3000);
    expect(tw.pre).toBe(true);
    expect(tw.value(3000)).toBe(0);
    c.started = true;
    c.epoch = 3;
    c.t0 = 4000;
    tw.sync(c, 10, cue(0, 1000), upd(400), 4000);
    expect(tw.value(4500)).toBeCloseTo(5, 6);
  });

  it('jump：直接到位不走（每小时画几根换了的时候）；入场还没开始时什么也不做', () => {
    const tw = new Tw();
    const c = clock({ started: true, t0: 0, epoch: 1 });
    tw.sync(c, 10, cue(0, 1000), upd(400), 0);
    tw.jump(c, 3, 100);
    expect(tw.value(100)).toBe(3);
    tw.sync(c, 3, cue(0, 1000), upd(400), 200);
    expect(tw.value(200)).toBe(3);

    const idle = new Tw();
    idle.jump(clock(), 3, 0);
    expect(idle.pre).toBe(true);
  });

  it('jump 之后目标再变是新数据，照常走', () => {
    const tw = new Tw();
    const c = clock({ started: true, t0: 0, epoch: 1 });
    tw.jump(c, 10, 0);
    tw.sync(c, 20, cue(0, 1000), upd(400), 1000);
    expect(tw.value(1200)).toBeCloseTo(15, 6);
    expect(tw.value(1400)).toBe(20);
  });
});
