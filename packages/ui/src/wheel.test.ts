import { describe, expect, it } from 'vitest';
import { WheelMotion, wheelPixels, WheelStream } from './wheel';
import type { WheelHost, WheelLike } from './wheel';

/* 假的滚动区和时钟：一帧一帧往前走。scrollTop 夹在 [0, max]；round 为真时像浏览器一样把写进去的值取整到整数像素 */
function rig(start = 0, max = 100000, round = false) {
  let t = 0;
  let pending: (() => void) | null = null;
  const st = { top: start, max };
  const writes: number[] = [];
  const host: WheelHost = {
    get: () => st.top,
    set: (v) => {
      const w = round ? Math.round(v) : v;
      st.top = Math.min(st.max, Math.max(0, w));
      writes.push(st.top);
    },
    max: () => st.max,
    now: () => t,
    raf: (cb) => {
      pending = cb;
      return 1;
    },
    caf: () => {
      pending = null;
    },
  };
  let idle = 0;
  let alive = true;
  const m = new WheelMotion(host, { onIdle: () => idle++, alive: () => alive });
  const run = (ms: number, dt = 1000 / 144) => {
    const end = t + ms;
    while (t < end - 1e-9 && pending) {
      t += dt;
      const cb = pending;
      pending = null;
      cb();
    }
  };
  return {
    m,
    st,
    run,
    writes,
    now: () => t,
    advance: (ms: number) => (t += ms),
    idle: () => idle,
    kill: () => (alive = false),
  };
}

const ev = (o: Partial<WheelLike> = {}): WheelLike => ({
  deltaX: 0,
  deltaY: 120,
  deltaMode: 0,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  ...o,
});

describe('WheelMotion：一格', () => {
  it('走的总量恰好等于 deltaY（含小数），0.3 秒走掉 96%，剩下不到 0.5 px 时一步走完，不超过', () => {
    for (const dy of [120, 100, 119.9999974, 53.37, -120, -87.21]) {
      const r = rig(5000);
      r.m.add(dy);
      r.run(300);
      expect(Math.abs(r.st.top - 5000) / Math.abs(dy)).toBeGreaterThan(0.96);
      r.run(400);
      expect(r.st.top).toBeCloseTo(5000 + dy, 9);
      expect(r.m.active).toBe(false);
      for (const w of r.writes) {
        const lo = Math.min(5000, 5000 + dy) - 1e-9;
        const hi = Math.max(5000, 5000 + dy) + 1e-9;
        expect(w).toBeGreaterThanOrEqual(lo);
        expect(w).toBeLessThanOrEqual(hi);
      }
    }
  });

  it('写进 scrollTop 的值被浏览器取整，总行程也不丢像素（内部用浮点数记）', () => {
    // 每格 53.4 px，连滚 7 格，一格之间 40 毫秒；取整的屏上最后停在 round(起点 + 总和)
    const r = rig(1000, 100000, true);
    for (let i = 0; i < 7; i++) {
      r.m.add(53.4);
      r.run(40);
    }
    r.run(1500);
    expect(r.st.top).toBe(Math.round(1000 + 7 * 53.4));
  });
});

describe('WheelMotion：连滚、反向、到头', () => {
  it('滚到底：超出的清掉，不攒着，之后往上滚一格立刻有反应', () => {
    const r = rig(950, 1000);
    r.m.add(120);
    r.m.add(120);
    r.m.add(120);
    expect(r.m.pending).toBe(50);
    r.run(2000);
    expect(r.st.top).toBe(1000);
    expect(r.m.active).toBe(false);
    r.m.add(-120);
    r.run(7);
    expect(r.st.top).toBeLessThan(1000);
    r.run(2000);
    expect(r.st.top).toBeCloseTo(880, 9);
  });
});

describe('WheelMotion：别处也动了位置', () => {
  it('外部把位置挪了（虚拟器补偿、取回更早的消息后校正）：剩下的距离不变，总行程 = deltaY 之和', () => {
    const r = rig(4000);
    r.m.add(120);
    r.run(60);
    const moved = r.st.top - 4000;
    expect(moved).toBeGreaterThan(20);
    r.st.top += 700; // 顶上插进来一批消息，位置被往下补偿了 700
    r.run(2000);
    expect(r.st.top).toBeCloseTo(4000 + 700 + 120, 9);
    // 往回补偿也一样
    const q = rig(4000);
    q.m.add(-150);
    q.run(40);
    q.st.top -= 500;
    q.run(2000);
    expect(q.st.top).toBeCloseTo(4000 - 500 - 150, 9);
  });
});

describe('wheelPixels：事件的距离换成滚动区的像素', () => {
  it('wheelPixels：像素原样，行按 40 px，页按可视高度', () => {
    expect(wheelPixels({ deltaY: 119.9999974, deltaMode: 0 }, 500)).toBe(119.9999974);
    expect(wheelPixels({ deltaY: 3, deltaMode: 1 }, 500)).toBe(120);
    expect(wheelPixels({ deltaY: -1, deltaMode: 2 }, 500)).toBe(-500);
  });
  it('wheelPixels：滚动区在 CSS zoom 里，像素和行除以缩放（视口 100 px 是 scrollTop 的 71.4），页不除', () => {
    expect(wheelPixels({ deltaY: 100, deltaMode: 0 }, 500, 1.4)).toBeCloseTo(71.428571, 5);
    expect(wheelPixels({ deltaY: -100, deltaMode: 0 }, 500, 1.25)).toBe(-80);
    expect(wheelPixels({ deltaY: 3, deltaMode: 1 }, 500, 1.25)).toBe(96);
    // 页：可视高度（clientHeight）本来就是滚动区自己的 css px
    expect(wheelPixels({ deltaY: 1, deltaMode: 2 }, 500, 1.4)).toBe(500);
  });
});

describe('WheelStream：同一串事件接不接管只判一次', () => {
  /** 一串事件，事件之间隔 12 毫秒，返回每个事件接不接管 */
  const decideAll = (evs: Partial<WheelLike>[]) => {
    const st = new WheelStream();
    return evs.map((o, i) => st.decide(ev(o), true, 1000 + i * 12));
  };
  const dys = (...v: number[]) => v.map((deltaY) => ({ deltaY }));

  it('先大后小：整串都接管', () => {
    expect(decideAll(dys(120, 20, 10, 5, 1))).toEqual([true, true, true, true, true]);
  });
});

/* 把一串事件按 scroll/install-wheel.ts 的做法喂给假的滚动区：接管的加进剩下的距离，不接管的清掉余量、由「浏览器」原样滚。
   事件之间隔 gap 毫秒，帧是 144 Hz，同时记下事件进行当中每一帧走了多少 */
function playback(seq: number[], gap: number, start = 5000) {
  const r = rig(start);
  const st = new WheelStream();
  const taken: boolean[] = [];
  const steps: number[] = [];
  const frame = () => {
    let prev = r.st.top;
    const n0 = r.writes.length;
    return () => {
      const w = r.writes;
      for (let i = n0; i < w.length; i++) {
        steps.push(w[i] - prev);
        prev = w[i];
      }
    };
  };
  for (const d of seq) {
    const take = st.decide(ev({ deltaY: d }), true, r.now());
    taken.push(take);
    if (take) r.m.add(d);
    else {
      r.m.cancel();
      r.st.top += d; // 浏览器原生一下子滚过去
    }
    const done = frame();
    if (r.m.active) r.run(gap);
    else r.advance(gap);
    done();
  }
  const inGesture = steps.length;
  r.run(3000);
  return { r, taken, steps, inGesture, sum: seq.reduce((a, b) => a + b, 0), start };
}

describe('一串大小混在一起的事件：总行程 = deltaY 之和，没有一脉一脉的毛刺', () => {
  // 触控板甩动的事件序列（快甩、中速两串），事件之间隔 12 毫秒
  const mid = [60, 52, 46, 41, 39, 43, 37, 42, 36, 40, 35, 30, 25, 20, 15, 10, 5];

  it('中速（40 上下徘徊）：整串接管，走完恰好是事件之和，事件进行当中每帧的位移起伏很小', () => {
    const p = playback(mid, 12);
    expect(p.taken.every((v) => v)).toBe(true);
    expect(p.r.st.top).toBeCloseTo(p.start + p.sum, 6);
    // 暖起来以后（前 8 帧之后）到事件还在 40 上下的那一段（约 130 毫秒），每帧的位移都不低于峰值的 60%：
    // 大的缓动、小的原生时，位移会是 39, 3, 3, 37, 4, 2, 36 这样的脉冲
    const steady = p.steps.slice(8, 18);
    expect(steady.length).toBe(10);
    const peak = Math.max(...p.steps);
    for (const v of steady) expect(v).toBeGreaterThan(peak * 0.6);
  });
});
