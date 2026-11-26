import { describe, expect, it } from 'vitest';
import * as icons from '../../src/icons';
import { ICON_LIST, iconOf } from './icon-list';

/* 图标页、图标按钮页用的清单和库的转出一一对上：库里加了图标，这里不加就报 */
describe('图标清单', () => {
  const exported = Object.entries(icons)
    .filter(([name, value]) => typeof value === 'function' && /^(Icon|Star4)/.test(name))
    .map(([name]) => name);

  it('和 @luoli/ui/icons 里的图标组件一一对上，共 20 个', () => {
    expect(ICON_LIST).toHaveLength(20);
    expect(ICON_LIST.map(([name]) => name).sort()).toEqual([...exported].sort());
  });

  it('每个名字取到的就是库里那个组件；不认识的名字退成四角星', () => {
    for (const [name, Icon] of ICON_LIST) expect(iconOf(name)).toBe(Icon);
    expect(iconOf('IconNope')).toBe(icons.Star4);
  });
});
