import { describe, expect, it } from 'vitest';
import { SizeFollower } from './follow';

/* 假的时钟：按 hz 一帧一帧往前走，target(t) 给出此刻的目标大小 */
function run(
  target: (t: number) => [number, number],
  from: [number, number],
  ms: number,
  hz = 144,
) {
  const f = new SizeFollower(from[0], from[1]);
  const dt = 1000 / hz;
  const out: { t: number; w: number; h: number; tw: number; th: number }[] = [];
  for (let t = 0; t <= ms; t += dt) {
    const [tw, th] = target(t);
    const [w, h] = f.step(tw, th, dt);
    out.push({ t, w, h, tw, th });
  }
  return out;
}

describe('SizeFollower：宽度', () => {
  /* 逐字：每 28 毫秒出一个字，自然宽度跳 13.5 px（匀速每秒 482 px） */
  const typing = (t: number): [number, number] => [100 + (Math.floor(t / 28) + 1) * 13.5, 40];

  /* 落后量是「台阶刚跳上去那一帧」的值，帧率越高，台阶被摊得越开，峰值越大（60 Hz 1.8、144 Hz 7.3、240 Hz 10.6）；
     平均落后只有 1～4 px。用户的屏是 144 Hz，上限按 8 px 卡 */
  it('匀速增长的输入下，稳态落后不超过 8 px（144 Hz 及以下），永远不超过目标', () => {
    for (const hz of [60, 90, 120, 144]) {
      const rows = run(typing, [100, 40], 2000, hz).filter((r) => r.t > 150);
      const lag = Math.max(...rows.map((r) => r.tw - r.w));
      expect(lag).toBeLessThanOrEqual(8);
      for (const r of rows) expect(r.w).toBeLessThanOrEqual(r.tw + 1e-9);
    }
    for (const hz of [165, 240]) {
      const rows = run(typing, [100, 40], 2000, hz).filter((r) => r.t > 150);
      expect(Math.max(...rows.map((r) => r.tw - r.w))).toBeLessThanOrEqual(11);
    }
  });

  it('13.5 px 的台阶被摊到几帧里：144 Hz 下每帧的变化有上限，没有来回', () => {
    const rows = run(typing, [100, 40], 2000, 144);
    let maxStep = 0;
    for (let i = 1; i < rows.length; i++) {
      const d = rows[i].w - rows[i - 1].w;
      expect(d).toBeGreaterThanOrEqual(-1e-9);
      maxStep = Math.max(maxStep, d);
    }
    expect(maxStep).toBeLessThanOrEqual(7);
  });
});
