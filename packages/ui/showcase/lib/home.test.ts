import { describe, expect, it } from 'vitest';
import {
  categoryCounts,
  centerInViewport,
  entryTotal,
  heroCode,
  pointerInBox,
  revealStep,
} from './home';

describe('逐字输出的下一步', () => {
  it('每次多到 speed 个字，到头了停在全部', () => {
    expect(revealStep(0, 40, 3)).toBe(3);
    expect(revealStep(30, 40, 8)).toBe(38);
    expect(revealStep(38, 40, 8)).toBe(40);
    expect(revealStep(40, 40, 8)).toBe(40);
  });

  it('空的回复一步就到头', () => {
    expect(revealStep(0, 0, 3)).toBe(0);
  });
});

describe('气泡的用法代码', () => {
  it('位置写进 side；开着毛玻璃时没有 glass 那一行', () => {
    const lines = heroCode({ side: 'end', blur: true }).split('\n');
    expect(lines).toContain('  side="end"');
    expect(lines.some((l) => l.includes('glass'))).toBe(false);
    expect(lines[0]).toBe('<ChatBubble');
    expect(lines.at(-1)).toBe('/>');
    expect(heroCode({ side: 'start', blur: true })).toContain('  side="start"');
  });

  it('关了毛玻璃多一行 glass={{ blur: false }}，在收尾的 /> 之前', () => {
    const on = heroCode({ side: 'end', blur: true }).split('\n');
    const off = heroCode({ side: 'end', blur: false }).split('\n');
    expect(off).toHaveLength(on.length + 1);
    expect(off.at(-2)).toBe('  glass={{ blur: false }}');
    expect(off.at(-1)).toBe('/>');
  });
});

describe('条目的数目', () => {
  const categories = [
    { id: 'a', title: '甲', entries: [{ id: 'a1' }, { id: 'a2' }] },
    { id: 'empty', title: '空', entries: [] },
    { id: 'b', title: '乙', entries: [{ id: 'b1' }] },
  ];

  it('各类别的数目，点了到这一类的第一个条目；空的类别不列', () => {
    expect(categoryCounts(categories)).toEqual([
      { id: 'a', title: '甲', count: 2, first: 'a1' },
      { id: 'b', title: '乙', count: 1, first: 'b1' },
    ]);
  });

  it('总数是各类别的数目之和', () => {
    expect(entryTotal(categories)).toBe(3);
    expect(entryTotal([])).toBe(0);
  });
});

describe('光标在不在视口里', () => {
  const rect = (left: number, top: number, w = 10, h = 20) => ({
    left,
    top,
    right: left + w,
    bottom: top + h,
  });

  it('中心点在视口里就算在', () => {
    expect(centerInViewport(rect(100, 100), 1600, 900)).toBe(true);
    expect(centerInViewport(rect(1595, 100), 1600, 900)).toBe(true);
  });

  it('页面滚走了（在视口上面或下面）、在视口左右之外都不算', () => {
    expect(centerInViewport(rect(100, -200), 1600, 900)).toBe(false);
    expect(centerInViewport(rect(100, 950), 1600, 900)).toBe(false);
    expect(centerInViewport(rect(-50, 100), 1600, 900)).toBe(false);
    expect(centerInViewport(rect(1700, 100), 1600, 900)).toBe(false);
  });
});

describe('鼠标在格子里的位置', () => {
  const box = { left: 200, top: 100, width: 400 };

  it('没有缩放：鼠标的位置减去格子的左上角', () => {
    expect(pointerInBox(250, 160, box, 400)).toEqual({ x: 50, y: 60 });
  });

  it('展示页放大 1.25 倍：屏幕上量的框是放大的，除掉倍数', () => {
    const p = pointerInBox(700, 350, { left: 200, top: 100, width: 500 }, 400);
    expect(p).toEqual({ x: 400, y: 200 });
  });

  it('量不出宽度时按没有缩放算', () => {
    expect(pointerInBox(250, 160, box, 0)).toEqual({ x: 50, y: 60 });
  });
});
