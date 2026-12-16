import { describe, expect, it } from 'vitest';
import { NOW, timeline } from './cues';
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
    for (const c of [tl.cell.count, tl.use.count, tl.rank.count, tl.tags, tl.tick(71, 72)])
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

  it('卡片：「现在」那一根在竖条长完时变白，右上角的小标签同时出现', () => {
    const tl = timeline('card');
    expect(tl.dot.delay).toBe(tl.tags.delay);
    expect(tl.dot.delay).toBeGreaterThanOrEqual(tl.tick(0, 72).delay + tl.tick(0, 72).dur);
  });

  it('全屏：曲线从左往右画 1.2 秒，画之前没有停顿；到了「现在」那一点才出现、光圈扩、小标签再淡入', () => {
    const tl = timeline('full');
    expect(tl.draw.delay).toBeLessThanOrEqual(40);
    expect(tl.draw.dur).toBe(1200);
    expect(tl.dot.delay).toBeGreaterThanOrEqual(end(tl.draw));
    expect(tl.burst.delay).toBe(tl.dot.delay);
    expect(tl.tags.delay).toBeGreaterThan(tl.dot.delay);
    // 曲线上的各点不纵向长，一开始形状就是对的
    expect(tl.tick(30, 24)).toEqual(NOW);
  });

  it('全屏：读数格、token 按用途、排行也几乎同时开始', () => {
    const tl = timeline('full');
    const starts = [tl.cell.count.delay, tl.draw.delay, tl.use.count.delay, tl.rank.count.delay];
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
