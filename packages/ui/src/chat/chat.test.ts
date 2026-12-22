import { describe, expect, it } from 'vitest';

describe('每个人的名字颜色', () => {
  it('同一个 key 永远同一个颜色，颜色取自 --ll-who-0…9', async () => {
    const { colorOf } = await import('./colors');
    expect(colorOf('u1')).toBe(colorOf('u1'));
    expect(colorOf('u1')).toMatch(/^var\(--ll-who-[0-9]\)$/);
    const seen = new Set(Array.from({ length: 200 }, (_, i) => colorOf('user' + i)));
    expect(seen.size).toBe(10);
  });
});
