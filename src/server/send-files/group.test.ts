import { describe, expect, it } from 'vitest';
import { groupFiles } from './group.js';
import type { TelegramSend } from './types.js';

const item = (name: string, send: TelegramSend) => ({ name, send });
const names = (groups: Array<Array<{ name: string }>>) =>
  groups.map((group) => group.map((file) => file.name));

describe('分组', () => {
  it('例：[图片 a, PDF b, 图片 c, GIF d, MP3 e] → [a, c]、[b]、[d]、[e]', () => {
    const groups = groupFiles([
      item('a', 'photo'),
      item('b', 'document'),
      item('c', 'photo'),
      item('d', 'animation'),
      item('e', 'audio'),
    ]);
    expect(names(groups)).toEqual([['a', 'c'], ['b'], ['d'], ['e']]);
  });
});
