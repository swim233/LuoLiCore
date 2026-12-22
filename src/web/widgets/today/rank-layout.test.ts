import { describe, expect, it } from 'vitest';
import { RANK_SIZE, capTone, capWidth, nameAt, placeName } from './rank-layout';

const { full, card } = RANK_SIZE;
const row = 352;
const num = 30;
/* 全屏里名字最多显示到 352 - 14 - 30 - 10 = 298 */
const place = (f: number, name: number) => placeName({ size: full, row, f, name, num });

describe('两种大小', () => {
  it('名字从头像后面开始：全屏 42，卡片 35', () => {
    expect(nameAt(full)).toBe(42);
    expect(nameAt(card)).toBe(35);
  });
  it('头像和胶囊左端的圆头同心', () => {
    for (const s of [full, card]) expect(s.inset * 2 + s.avatar).toBe(s.h);
  });
});

describe('capWidth：胶囊的宽', () => {
  it('最短是一个圆，最多的那个满长，中间从圆后面按比例算', () => {
    expect(capWidth(full, row, 0)).toBe(36);
    expect(capWidth(full, row, 1)).toBe(352);
    expect(capWidth(full, row, 0.5)).toBe(194);
    expect(capWidth(card, 400, 0)).toBe(30);
    expect(capWidth(card, 400, 0.5)).toBe(215);
  });
});

describe('placeName：名字放在哪', () => {
  it('放得进胶囊的在里面', () => {
    expect(place(1, 40)).toBe('inside');
    expect(place(0.5, 100)).toBe('inside');
  });
  it('里外的分界：名字右边正好剩 14 算放得进', () => {
    expect(place(0.5, 194 - 42 - 14)).toBe('inside');
    expect(place(0.5, 194 - 42 - 14 + 1)).toBe('across');
  });
  it('放不进、后面显示得全的排在后面', () => {
    expect(place(0.05, 100)).toBe('behind');
  });
  it('后面的分界：正好到数字左边算显示得全', () => {
    const cap = capWidth(full, row, 0.1);
    expect(place(0.1, 298 - 10 - cap)).toBe('behind');
    expect(place(0.1, 298 - 10 - cap + 1)).toBe('across');
  });
  it('两样都不行的仍从头像后面开始', () => {
    expect(place(0.5, 200)).toBe('across');
  });
  it('名字超长：胶囊满长时按截断后的宽算在里面，短的时候跨着胶囊的边', () => {
    expect(place(1, 900)).toBe('inside');
    expect(place(0.5, 900)).toBe('across');
    expect(place(0.1, 900)).toBe('across');
  });
  it('只有一个会话（比例是 1）时短名字、长名字都在里面', () => {
    expect(place(1, 20)).toBe('inside');
    expect(place(1, 500)).toBe('inside');
  });
  it('卡片的大小：按 35 开始算', () => {
    const at = (name: number) => placeName({ size: card, row: 400, f: 0.5, name, num });
    expect(at(215 - 35 - 14)).toBe('inside');
    expect(at(215 - 35 - 14 + 1)).toBe('across');
  });
});

describe('capTone：颜色的深浅', () => {
  it('是比例的 0.8 次方，超出的截到 0 到 1', () => {
    expect(capTone(1)).toBe(1);
    expect(capTone(0)).toBe(0);
    expect(capTone(0.5)).toBeCloseTo(0.574, 3);
    expect(capTone(2)).toBe(1);
  });
});
