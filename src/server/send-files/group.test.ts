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

  it('照片和视频放一组；文件一组；音频一组；组里照原来的先后', () => {
    const groups = groupFiles([
      item('v1', 'video'),
      item('m1', 'audio'),
      item('p1', 'photo'),
      item('f1', 'document'),
      item('m2', 'audio'),
      item('v2', 'video'),
      item('f2', 'document'),
    ]);
    expect(names(groups)).toEqual([
      ['v1', 'p1', 'v2'],
      ['m1', 'm2'],
      ['f1', 'f2'],
    ]);
  });

  it('动图各自单独一组，排在它出现的位置', () => {
    const groups = groupFiles([
      item('g1', 'animation'),
      item('p1', 'photo'),
      item('g2', 'animation'),
      item('p2', 'photo'),
    ]);
    expect(names(groups)).toEqual([['g1'], ['p1', 'p2'], ['g2']]);
  });

  it('一组只有一个文件、全在一组、没有文件', () => {
    expect(names(groupFiles([item('a', 'document')]))).toEqual([['a']]);
    const ten = Array.from({ length: 10 }, (_, i) => item(`p${i}`, 'photo'));
    expect(groupFiles(ten)).toEqual([ten]);
    expect(groupFiles([])).toEqual([]);
  });

  it('带着别的字段的文件原样放进组里', () => {
    const file = { name: 'a', send: 'photo' as const, bytes: 3 };
    expect(groupFiles([file])[0]![0]).toBe(file);
  });
});
