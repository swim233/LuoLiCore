import { describe, expect, it } from 'vitest';
import { timeline } from './cues';
import type { Cue } from './cues';

const end = (c: Cue) => c.delay + c.dur;

describe('入场的时间表', () => {
  it('卡片：各块几乎同时开始（最多错开 40 毫秒），数字 1 秒，整个入场约 1 秒多一点', () => {
    const tl = timeline('card');
    const starts = [
      tl.cell.count.delay,
      tl.tick(0, 72).delay,
      tl.use.count.delay,
      tl.rank.count.delay,
    ];
    expect(Math.max(...starts) - Math.min(...starts)).toBeLessThanOrEqual(40);
    expect(tl.cell.count.dur).toBe(1000);
    for (const c of [tl.cell.count, tl.use.count, tl.rank.count, tl.tick(71, 72)])
      expect(end(c)).toBeLessThanOrEqual(1100);
  });

  it('卡片的竖条从左往右一根接一根：每小时几根，整排错开的总时长都一样，根数多了每根错得更密', () => {
    const last = (m: number) =>
      timeline('card').tick(m - 1, m).delay - timeline('card').tick(0, m).delay;
    for (const m of [48, 72, 96]) {
      expect(timeline('card').tick(5, m).delay).toBeGreaterThan(timeline('card').tick(4, m).delay);
      expect(last(m)).toBeCloseTo((288 * (m - 1)) / m, 6);
    }
    const step = (m: number) =>
      timeline('card').tick(1, m).delay - timeline('card').tick(0, m).delay;
    expect(step(96)).toBeLessThan(step(48));
    // 每小时 3 根时每根错开 4 毫秒（每小时一根时的 12 毫秒 ÷ 3）
    expect(step(72)).toBeCloseTo(4, 6);
  });

  it('「现在」那一根在竖条长完时变白', () => {
    const tl = timeline('card');
    expect(tl.dot.delay).toBeGreaterThanOrEqual(tl.tick(0, 72).delay + tl.tick(0, 72).dur);
  });

  it('全屏的竖条和卡片走同一套：一样的时长、一样从左往右错开', () => {
    for (const j of [0, 30, 71])
      expect(timeline('full').tick(j, 72)).toEqual(timeline('card').tick(j, 72));
  });

  it('白点在「现在」这一根柱子长完时淡入', () => {
    const tl = timeline('card', 4);
    for (const bar of [tl.tick(15, 24), tl.swap(15, 24)]) expect(tl.mark(bar).delay).toBe(end(bar));
  });

  it('点切换比入场快：整排错开约 160 毫秒，每根约 420 毫秒', () => {
    const tl = timeline('card');
    for (const m of [24, 48, 72, 96]) {
      expect(tl.swap(0, m).delay).toBe(0);
      expect(tl.swap(m - 1, m).delay).toBeLessThan(160);
      expect(tl.swap(1, m).delay).toBeGreaterThan(0);
      expect(tl.swap(0, m).dur).toBe(420);
    }
  });

  it('全屏：读数格、图、token 消耗分布、排行也几乎同时开始', () => {
    const tl = timeline('full');
    const starts = [
      tl.cell.count.delay,
      tl.tick(0, 72).delay,
      tl.use.count.delay,
      tl.rank.count.delay,
    ];
    expect(Math.max(...starts) - Math.min(...starts)).toBeLessThanOrEqual(40);
  });

  it('slow 把所有的时间放慢（调试用），曲线不变', () => {
    const a = timeline('card');
    const b = timeline('card', 10);
    expect(b.cell.count.dur).toBe(a.cell.count.dur * 10);
    expect(b.tick(7, 72).delay).toBeCloseTo(a.tick(7, 72).delay * 10, 6);
    expect(b.upd.num.dur).toBe(a.upd.num.dur * 10);
    expect(b.cell.count.ease).toBe(a.cell.count.ease);
  });
});

describe('更新的时间表', () => {
  it('数字 0.7 秒、横条 0.7 秒、图 0.6 秒；曲线都是 0 到 1 的单调进度', () => {
    const { upd } = timeline('card');
    expect(upd.num.dur).toBe(700);
    expect(upd.bar.dur).toBe(700);
    expect(upd.chart.dur).toBe(600);
    for (const u of [upd.num, upd.bar, upd.chart]) {
      expect(u.ease(0)).toBe(0);
      expect(u.ease(1)).toBe(1);
      let last = 0;
      for (let i = 1; i <= 10; i++) {
        const v = u.ease(i / 10);
        expect(v).toBeGreaterThanOrEqual(last);
        last = v;
      }
    }
  });
});
