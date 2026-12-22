import { describe, expect, it } from 'vitest';
import { winAccent } from './win-colors';

const HUE = '#6fb6ff';

describe('一个窗口用的颜色', () => {
  it('同一个窗口每次给同一个对象，换了颜色是新的（写进上下文的值不变，里面的浮层不重画）', () => {
    expect(winAccent('sessions', HUE)).toBe(winAccent('sessions', HUE));
    expect(winAccent('sessions', '#111111')).not.toBe(winAccent('sessions', HUE));
  });
});
