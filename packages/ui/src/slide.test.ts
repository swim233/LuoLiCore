import { describe, expect, it } from 'vitest';
import { Slider } from './slide';
import type { EndReason, SlideHost } from './slide';

/* 假的滚动区和时钟：一帧一帧往前走，scrollTop 夹在 [0, max] 里；round 为真时像浏览器一样把写进去的值取整到整数像素；
   onStart、onDone 交给 Slider */
function rig(
  start = 0,
  max = 100000,
  o: { round?: boolean; onStart?: () => void; onDone?: () => void } = {},
) {
  let t = 0;
  let pending: (() => void) | null = null;
  const log: number[] = [];
  const st = { top: start, max };
  const host: SlideHost = {
    get: () => st.top,
    set: (v) => {
      st.top = Math.min(st.max, Math.max(0, o.round ? Math.round(v) : v));
      log.push(st.top);
    },
    now: () => t,
    raf: (cb) => {
      pending = cb;
      return 1;
    },
    caf: () => {
      pending = null;
    },
  };
  const slider = new Slider(host, { onStart: o.onStart, onDone: o.onDone });
  /** 往前走 ms 毫秒，每帧 dt 毫秒 */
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
    slider,
    st,
    run,
    log,
    now: () => t,
    advance: (ms: number) => (t += ms),
    hasFrame: () => pending !== null,
  };
}

describe('Slider：ease（固定时长，ease-out）', () => {
  it('在时长内到位，单调，前半程走得比后半程多', () => {
    const r = rig(0);
    const ends: EndReason[] = [];
    r.slider.to(1000, { kind: 'ease', ms: 400 }, (e) => ends.push(e));
    r.run(190);
    expect(r.st.top).toBeGreaterThan(500);
    r.run(300);
    expect(r.st.top).toBe(1000);
    expect(ends).toEqual(['done']);
    expect(r.slider.active).toBe(false);
    for (let i = 1; i < r.log.length; i++) expect(r.log[i]).toBeGreaterThanOrEqual(r.log[i - 1]);
  });

  it('快滑完时目标一下子长了一大截：位置不跟着跳，新长的部分接着滑完', () => {
    const r = rig(0);
    let bottom = 1000;
    r.slider.to(() => bottom, { kind: 'ease', ms: 300 });
    r.run(270); // 进度 90%，位置已经几乎到了
    const before = r.st.top;
    const from = r.log.length;
    bottom += 80; // 回复的气泡换上来，底部又往下 80
    r.run(1);
    // 这一帧只往前走一点，不是一步跳 80
    expect(r.st.top - before).toBeLessThan(40);
    r.run(40);
    const mid = r.st.top;
    expect(mid).toBeLessThan(bottom);
    r.run(600);
    expect(r.st.top).toBe(bottom);
    expect(r.slider.active).toBe(false);
    // 全程单调，没有任何一帧的位移超过 60 px（起步那几帧最快）
    for (let i = 1; i < r.log.length; i++) {
      expect(r.log[i]).toBeGreaterThanOrEqual(r.log[i - 1] - 1e-9);
    }
    const tail = r.log.slice(from);
    for (let i = 1; i < tail.length; i++) expect(tail[i] - tail[i - 1]).toBeLessThan(40);
  });
});

describe('Slider：exp（逐帧趋近）', () => {
  it('不从 scrollTop 读回来：每帧不到 1 px 的挪动也不会停在半路（读回来会取整）', () => {
    const r = rig(0, 100000, { round: true }); // 假装 scrollTop 只存整数
    r.slider.to(40, { kind: 'exp', tau: 90 });
    r.run(3000);
    expect(r.st.top).toBe(40);
  });
});

describe('Slider：exp 卡了一帧', () => {
  it('新消息挂上的那一帧很长：头一步只走一小截，不跳过去', () => {
    const r = rig(0);
    r.slider.to(200, { kind: 'exp', tau: 31, passthrough: true });
    r.run(1, 40);
    expect(r.st.top).toBeGreaterThan(20);
    expect(r.st.top).toBeLessThan(60);
  });
});

describe('Slider：换目标、放手', () => {
  it('中途换目标：从此刻的位置接着走，不回起点也不跳到新目标', () => {
    const r = rig(0);
    const ends: EndReason[] = [];
    r.slider.to(1000, { kind: 'exp', tau: 60 }, (e) => ends.push(e));
    r.run(100);
    const before = r.st.top;
    r.slider.to(1500, { kind: 'exp', tau: 60 }, (e) => ends.push(e));
    expect(ends).toEqual(['replace']);
    r.run(1);
    // 换目标的那一帧只在原位置附近往前动一点
    expect(r.st.top).toBeGreaterThanOrEqual(before);
    expect(r.st.top - before).toBeLessThan(100);
    r.run(1000);
    expect(r.st.top).toBe(1500);
    expect(ends).toEqual(['replace', 'done']);
  });
});

describe('Slider：passthrough（目标一直在长）', () => {
  it('目标每帧往下走一点（内容逐字长高）：开始时已有的差距按时间常数滑完，长高的部分原样跟上，滑动能结束', () => {
    const r = rig(0);
    let bottom = 200; // 新来的一条把底部推下去 200
    r.slider.to(() => bottom, { kind: 'exp', tau: 40, passthrough: true });
    const lag: number[] = [];
    let frames = 0;
    while (r.slider.active && frames < 200) {
      bottom += 3; // 每帧长 3 px
      r.run(1);
      frames++;
      if (r.slider.active) lag.push(bottom - r.st.top);
    }
    expect(r.slider.active).toBe(false);
    // 约 0.2 秒（144 Hz 下 30 帧左右）滑完，不是一直拖着
    expect(frames).toBeLessThan(45);
    expect(r.st.top).toBe(bottom);
    // 差距从 200 左右单调变小
    expect(lag[0]).toBeGreaterThan(150);
    for (let i = 1; i < lag.length; i++) expect(lag[i]).toBeLessThanOrEqual(lag[i - 1] + 1e-6);

    // 不带 passthrough 时，目标一直在长就永远追不上：差距稳定在 τ × 速度（每毫秒 0.43 px × 40 ms ≈ 17 px）左右，滑动停不下来
    const q = rig(0);
    let b2 = 200;
    q.slider.to(() => b2, { kind: 'exp', tau: 40 });
    for (let i = 0; i < 80; i++) {
      b2 += 3;
      q.run(1);
    }
    expect(q.slider.active).toBe(true);
    expect(b2 - q.st.top).toBeGreaterThan(12);
  });

  it('skipTarget：目标变了但不是内容的变化，位置不跟着动，差距按新的目标滑完', () => {
    const r = rig(0);
    let bottom = 200;
    r.slider.to(() => bottom, { kind: 'exp', tau: 40, passthrough: true });
    r.run(20);
    const before = r.st.top;
    // 可见的高度变大 60，「最底下」往上走了 60：位置不该因此往回退
    bottom -= 60;
    r.slider.skipTarget(-60);
    r.run(1000 / 144);
    expect(r.st.top).toBeGreaterThanOrEqual(before);
    r.run(500);
    expect(r.st.top).toBe(140);
    expect(r.slider.active).toBe(false);

    // 不扣的话，这一段会原样加到位置上：位置往回退
    const q = rig(0);
    let b2 = 200;
    q.slider.to(() => b2, { kind: 'exp', tau: 40, passthrough: true });
    q.run(20);
    const before2 = q.st.top;
    b2 -= 60;
    q.run(1000 / 144);
    expect(q.st.top).toBeLessThan(before2);

    // ease：位置同样不动，目标的新位置到了就停在那里，不先超过再退回来
    const e = rig(0);
    let b3 = 200;
    e.slider.to(() => b3, { kind: 'ease', ms: 300 });
    e.run(60);
    const before3 = e.st.top;
    b3 -= 60;
    e.slider.skipTarget(-60);
    const seen: number[] = [];
    for (let i = 0; i < 80; i++) {
      e.run(1000 / 144);
      seen.push(e.st.top);
    }
    expect(seen[0]).toBeGreaterThanOrEqual(before3 - 1e-6);
    for (let i = 1; i < seen.length; i++)
      expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1] - 1e-6);
    expect(e.st.top).toBe(140);

    // 没在滑、不带 passthrough 时什么也不做
    const n = rig(5);
    n.slider.skipTarget(-60);
    expect(n.st.top).toBe(5);
  });

  it('skipTarget：ease 里 main 不够扣时，不够的从 extra 里扣，位置不先退一截再上来', () => {
    const r = rig(0);
    let bottom = 100;
    r.slider.to(() => bottom, { kind: 'ease', ms: 300 });
    r.run(250); // main 已经剩不多
    bottom += 142; // 新条目把底部推下去
    r.run(1000 / 144);
    const before = r.st.top;
    bottom -= 86; // 同时可见的高度变大 86，「最底下」往上走
    r.slider.skipTarget(-86);
    const seen: number[] = [];
    for (let i = 0; i < 120; i++) {
      r.run(1000 / 144);
      seen.push(r.st.top);
    }
    expect(seen[0]).toBeGreaterThanOrEqual(before - 1e-6);
    for (let i = 1; i < seen.length; i++)
      expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1] - 1e-6);
    expect(r.st.top).toBe(bottom);
  });

  it('别处也写了 scrollTop（被夹住、别的代码在写）：差按原样算进位置，不被旧的内部位置盖回去', () => {
    const r = rig(0);
    r.slider.to(2000, { kind: 'exp', tau: 200 });
    r.run(30);
    r.st.top += 100; // 别处把位置往下挪了 100
    const before = r.st.top;
    r.run(7);
    expect(r.st.top).toBeGreaterThanOrEqual(before);
  });
});
