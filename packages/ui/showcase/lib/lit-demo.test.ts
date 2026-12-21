import { describe, expect, it } from 'vitest';
import { LIT_PRESETS, LIT_SAMPLES } from '../data/lit-samples';
import { PART_HUES } from '../data/part-hues';
import { LIT_DIM_HUE, litDemoState } from './lit-demo';

describe('光面演示卡片的状态', () => {
  it('平时：用选的颜色，不入场', () => {
    expect(litDemoState({ hover: false, dim: false, hue: '#5eead4' })).toEqual({
      hue: '#5eead4',
      entered: false,
      label: '平时',
    });
  });
  it('鼠标在上面且没有暗着：入场', () => {
    expect(litDemoState({ hover: true, dim: false, hue: '#5eead4' })).toMatchObject({
      entered: true,
      label: '入场',
    });
  });
  it('暗着：颜色是库的暗着色，鼠标在上面也不入场，换了预设色也还是它', () => {
    for (const hover of [false, true]) {
      expect(litDemoState({ hover, dim: true, hue: '#f29fd0' })).toEqual({
        hue: LIT_DIM_HUE,
        entered: false,
        label: '暗着',
      });
    }
  });
});

describe('光面演示的预设', () => {
  it('每个部件的颜色各有一张、不重复，各张的延迟不同；预设里有这几种，另外有金和红', () => {
    expect(LIT_SAMPLES.map((s) => s.hue).sort()).toEqual(Object.values(PART_HUES).sort());
    expect(new Set(LIT_SAMPLES.map((s) => s.delay)).size).toBe(LIT_SAMPLES.length);
    for (const s of LIT_SAMPLES) expect(LIT_PRESETS.some((p) => p.hue === s.hue)).toBe(true);
    expect(LIT_PRESETS.map((p) => p.name)).toEqual(
      expect.arrayContaining(['金', '红', ...LIT_SAMPLES.map((s) => s.name)]),
    );
  });
});
