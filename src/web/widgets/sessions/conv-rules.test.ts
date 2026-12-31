import { describe, expect, it } from 'vitest';
import { FILTERS, filterConvs } from './conv-rules';
import type { ConvFilter } from './conv-rules';

describe('左列的筛选和搜索', () => {
  const list = [
    { title: '周末打球', kind: 'group' },
    { title: 'Bob 与周末', kind: 'private' },
    { title: '周末去哪', kind: 'web' },
    { title: 'Backup 脚本', kind: 'cli' },
    { title: '周末备忘', kind: 'other' },
  ] as const;
  const titles = (kind: ConvFilter, text = '') =>
    filterConvs(list, { kind, text }).map((c) => c.title);

  it.each<[string, ConvFilter, string, string[]]>([
    ['按种类', 'group', '', ['周末打球']],
    ['按名字，次序不变', 'all', '周末', ['周末打球', 'Bob 与周末', '周末去哪', '周末备忘']],
    ['不分大小写', 'all', 'BACK', ['Backup 脚本']],
    ['前后的空格不算', 'all', '  bob ', ['Bob 与周末']],
    ['两样一起', 'web', '周末', ['周末去哪']],
    ['都不合', 'cli', '周末', []],
  ])('%s', (_name, kind, text, want) => {
    expect(titles(kind, text)).toEqual(want);
  });

  it('种类是「其他」的只在「全部」里；只有空格等于没有搜', () => {
    expect(titles('all', '   ')).toEqual(list.map((c) => c.title));
    for (const kind of FILTERS.filter((k) => k !== 'all'))
      expect(titles(kind)).not.toContain('周末备忘');
  });
});
