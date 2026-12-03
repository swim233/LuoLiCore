import { describe, expect, it } from 'vitest';
import { burstAnimates, hueOfState, TIER_HUE, tierOf } from './now-rules';
import { replayOnly, swapAnimates } from './swap-rules';
import type { FxMark } from './now-rules';
import type { State } from './status';

const ALL: State[] = [
  'offline',
  'idle',
  'waiting',
  'thinking',
  'replying',
  'tool',
  'retry',
  'error',
];
const mark = (tier: FxMark['tier'], live: number, replay: number): FxMark => ({
  tier,
  live,
  replay,
});

describe('状态分三档', () => {
  it('空闲、离线是平静；出错是红；别的五种是金', () => {
    expect(tierOf('idle')).toBe('calm');
    expect(tierOf('offline')).toBe('calm');
    expect(tierOf('error')).toBe('red');
    for (const s of ['waiting', 'thinking', 'replying', 'tool', 'retry'] as const)
      expect(tierOf(s)).toBe('gold');
  });
  it('八种状态每一种都有部件色，三档三种颜色', () => {
    for (const s of ALL) expect(hueOfState(s)).toMatch(/^#[0-9a-f]{6}$/i);
    expect(new Set(Object.values(TIER_HUE)).size).toBe(3);
    expect(hueOfState('idle')).toBe('#9fb0ff');
    expect(hueOfState('replying')).toBe('#e9c987');
    expect(hueOfState('error')).toBe('#e58a8a');
  });
});

describe('什么时候放切换的动画', () => {
  it('实时的变化放：换字、档换了散星尘', () => {
    const a = mark('calm', 3, 1),
      b = mark('gold', 4, 1);
    expect(swapAnimates(a, b, true, true)).toBe(true);
    expect(burstAnimates(a, b, true)).toBe(true);
  });
  it('同一档里换状态：换字，不散星尘', () => {
    const a = mark('gold', 4, 0),
      b = mark('gold', 5, 0);
    expect(swapAnimates(a, b, true, true)).toBe(true);
    expect(burstAnimates(a, b, true)).toBe(false);
  });
  it('只是按现场补发的（刷新、重连）：不换字、不散星尘', () => {
    const a = mark('calm', 0, 0),
      b = mark('gold', 0, 2);
    expect(replayOnly(a, b)).toBe(true);
    expect(swapAnimates(a, b, true, true)).toBe(false);
    expect(burstAnimates(a, b, true)).toBe(false);
  });
  it('补发之外同时还有实时的变化：照常放', () => {
    const a = mark('calm', 0, 0),
      b = mark('gold', 1, 2);
    expect(replayOnly(a, b)).toBe(false);
    expect(burstAnimates(a, b, true)).toBe(true);
  });
  it('内容没换、关动画：不放', () => {
    const a = mark('calm', 0, 0),
      b = mark('gold', 1, 0);
    expect(swapAnimates(a, b, false, true)).toBe(false);
    expect(swapAnimates(a, b, true, false)).toBe(false);
    expect(burstAnimates(a, b, false)).toBe(false);
  });
});
