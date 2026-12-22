import { expect, it } from 'vitest';
import { PART_HUES } from './part-hues';

/* 面板六个部件的颜色是用户定的，值只在这里钉一处；别处的测试都引 PART_HUES，不抄值。改颜色时这里跟着改 */
it('六个部件的颜色', () => {
  expect(PART_HUES).toEqual({
    sessions: '#6fb6ff',
    now: '#9fb0ff',
    settings: '#b4bfe6',
    tasks: '#f29fd0',
    stats: '#5eead4',
    conversation: '#a78bfa',
  });
});
