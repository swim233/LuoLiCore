import { describe, expect, it } from 'vitest';
import { fadeOf } from './sight';

describe('卡片一头淡出多高', () => {
  it.each([
    ['外面没有内容了，正淡着也马上没有', 0, 40, 32, 0],
    ['外面还有，离露全的那一行够远', 200, 40, 0, 32],
    ['停着时不淡到露全了的那一行', 200, 9, 0, 9],
    ['动着时先不减', 200, 9, 32, 32],
    ['快滚到头时跟着剩下的变矮', 12, 40, 32, 12],
    ['一行都没有露全', 200, Infinity, 0, 32],
  ])('%s', (_name, beyond, gap, held, height) => {
    expect(fadeOf(32, beyond, gap, held)).toBe(height);
  });
});
