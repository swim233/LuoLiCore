import { describe, expect, it } from 'vitest';
import { CATEGORIES } from '../entries';
import { CATEGORY_HUE, FALLBACK_HUE, STAGE_LIT, litColor, litScale, stageLight } from './stage-lit';

describe('glow 的颜色换成光面的颜色', () => {
  it('rgba：去掉透明度当颜色，透明度折成强弱（0.3 是 1 倍）', () => {
    expect(litColor('rgba(138, 156, 240, 0.3)')).toEqual({
      hue: 'rgb(138, 156, 240)',
      strength: 1,
    });
    expect(litColor('rgba(138, 156, 240, 0.42)').strength).toBeCloseTo(1.4);
  });
  it('不带透明度的 rgb 算完全不透明，强弱到上限；逗号、空格、斜杠的写法都认', () => {
    expect(litColor('rgb(1, 2, 3)')).toEqual({
      hue: 'rgb(1, 2, 3)',
      strength: STAGE_LIT.strengthMax,
    });
    expect(litColor('rgb(1 2 3 / 0.3)')).toEqual({ hue: 'rgb(1, 2, 3)', strength: 1 });
  });
  it('强弱限在上下限之间', () => {
    expect(litColor('rgba(1, 2, 3, 0.01)').strength).toBe(STAGE_LIT.strengthMin);
    expect(litColor('rgba(1, 2, 3, 0.9)').strength).toBe(STAGE_LIT.strengthMax);
  });
  it('认不出的写法原样当颜色，强弱 1 倍', () => {
    expect(litColor('#8a9cf0')).toEqual({ hue: '#8a9cf0', strength: 1 });
    expect(litColor('color-mix(in srgb, red 30%, blue)')).toEqual({
      hue: 'color-mix(in srgb, red 30%, blue)',
      strength: 1,
    });
  });
});

describe('光的大小倍数', () => {
  it('随舞台的宽度变，限在上下限之间', () => {
    expect(litScale(800)).toBeCloseTo((800 / 340) * STAGE_LIT.scaleK);
    expect(litScale(10)).toBe(STAGE_LIT.scaleMin);
    expect(litScale(100000)).toBe(STAGE_LIT.scaleMax);
  });
  it('宽度不是有限的数（还没量到）时取下限', () => {
    expect(litScale(Number.NaN)).toBe(STAGE_LIT.scaleMin);
    expect(litScale(Infinity)).toBe(STAGE_LIT.scaleMin);
  });
});

describe('这一页的光', () => {
  it('写了 glow 的取 glow 的颜色，亮度乘强弱', () => {
    const l = stageLight('rgba(230, 120, 120, 0.26)', 'controls');
    expect(l.hue).toBe('rgb(230, 120, 120)');
    expect(l.bright).toBeCloseTo(STAGE_LIT.bright * (0.26 / 0.3));
  });
  it('没写 glow 的按类别取色，亮度是基础亮度；认不出的类别取备用色', () => {
    expect(stageLight(undefined, 'overlay')).toEqual({
      hue: CATEGORY_HUE.overlay,
      bright: STAGE_LIT.bright,
    });
    expect(stageLight(undefined, 'nope').hue).toBe(FALLBACK_HUE);
  });
  it('每个组件类别都有颜色（entries.tsx 里的类别 id 对着查，少一个就挂）', () => {
    const ids = CATEGORIES.map((c) => c.id).filter((id) => id !== 'base');
    for (const id of ids) expect(CATEGORY_HUE[id], id).toBeTruthy();
  });
});
