import { describe, expect, it } from 'vitest';
import { convSub, FILTERS, filterConvs, namedIn } from './conv-rules';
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

describe('会话名下面的一行', () => {
  const now = new Date(2026, 11, 31, 20, 30).getTime();
  const at = (day: number, h: number) => new Date(2026, 11, day, h, 21).getTime();

  it('忙着时是状态；不忙时是上次回复，不是今天的带上哪天', () => {
    expect(convSub({ state: 'thinking', last: at(31, 20), known: true }, now)).toBe('思考中');
    expect(convSub({ last: at(31, 20), known: true }, now)).toBe('上次回复 20:21');
    expect(convSub({ last: at(30, 20), known: true }, now)).toBe('上次回复 昨天 20:21');
    expect(convSub({ last: at(9, 8), known: true }, now)).toBe('上次回复 12-09 08:21');
  });

  it('没回复过写空闲；消息还没取到、说不准时先空着', () => {
    expect(convSub({ last: null, known: true }, now)).toBe('空闲');
    expect(convSub({ last: null, known: false }, now)).toBe('');
    expect(convSub({ last: at(31, 20), known: false }, now)).toBe('上次回复 20:21');
  });
});

describe('写不写名字', () => {
  it('群里写；别的会话只有一个人说话时不写，不止一个人时写', () => {
    expect(namedIn('group', ['a'])).toBe(true);
    expect(namedIn('other', [])).toBe(true);
    expect(namedIn('private', ['a', undefined, 'a'])).toBe(false);
    expect(namedIn('cli', ['a', undefined, 'b'])).toBe(true);
  });

  it('没记是谁说的不算另一个人', () => {
    expect(namedIn('cli', ['', 'a', ''])).toBe(false);
  });
});
