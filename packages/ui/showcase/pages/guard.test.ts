import { describe, expect, it } from 'vitest';
import type { ButtonProps } from '../../src/controls';
import type { fx } from '../../src/fx';
import { definePage, methodsTable, propsTable } from './types';

/* 页面定义的类型守卫：下面每一行 @ts-expect-error 都是一处故意写错的地方，类型检查必须在那里报错。
   守卫失效（比如属性表的名字不再受检）时，这一行没有错可报，类型检查会反过来说「没用到的 @ts-expect-error」，这个文件自己就过不了 pnpm typecheck。 */

const base = {
  zoom: 1,
  Stage: () => null,
  usage: () => '',
  table: propsTable<ButtonProps>([]),
} as const;
const controls = [
  { key: 'text', label: '文字', kind: 'text', init: '' },
  { key: 'on', label: '开', kind: 'switch', init: false },
  { key: 'size', label: '尺寸', kind: 'seg', options: [['a', 'a']], init: 'a' },
] as const;

describe('属性表、方法表的名字对着类型', () => {
  it('写对的名字照常通过', () => {
    const table = propsTable<ButtonProps>([{ name: 'variant', type: 'string' }], 'Rest');
    expect(table).toEqual({
      kind: 'props',
      rows: [{ name: 'variant', type: 'string' }],
      rest: 'Rest',
    });
    const methods = methodsTable<typeof fx, 'fx'>([
      { name: 'burst', sig: 'fx.burst(x, y)', type: 'T' },
    ]);
    expect(methods.kind).toBe('methods');
  });

  it('属性名写错：ButtonProps 里没有 varient', () => {
    // @ts-expect-error 属性名写错
    propsTable<ButtonProps>([{ name: 'varient', type: 'string' }]);
  });

  it('方法名写错：fx 里没有 brust', () => {
    // @ts-expect-error 方法名写错
    methodsTable<typeof fx, 'fx'>([{ name: 'brust', sig: 'fx.brust(x, y)', type: '' }]);
  });

  it('显示用的写法和方法名对不上', () => {
    // @ts-expect-error burst 的写法不能是 fx.scatter(
    methodsTable<typeof fx, 'fx'>([{ name: 'burst', sig: 'fx.scatter(rect)', type: '' }]);
  });
});

describe('相关条目、各项的名字、各项的值', () => {
  it('相关条目写了不存在的 id', () => {
    // @ts-expect-error 没有叫 no-such-entry 的条目
    definePage({ ...base, controls: [], related: ['no-such-entry'] });
  });

  it('聚光、用法里读了没有的项', () => {
    // @ts-expect-error 项里没有 colour
    definePage({ ...base, controls, spot: (v) => String(v.colour) });
    // @ts-expect-error 项里没有 colour
    definePage({ ...base, controls, usage: (v) => String(v.colour) });
  });

  it('各项的值带着类型：文字是字符串，不能当数用', () => {
    // @ts-expect-error 文字项的值是字符串，没有 toFixed
    definePage({ ...base, controls, spot: (v) => v.text.toFixed(2) });
  });

  it('脚本改了没有的项、改成了类型不对的值', () => {
    // @ts-expect-error 项里没有 colour
    definePage({ ...base, controls, script: [{ wait: 1, set: { colour: 'x' } }] });
    // @ts-expect-error 开关项的值是布尔值
    definePage({ ...base, controls, script: [{ wait: 1, set: { on: 'yes' } }] });
  });

  it('预设取了没有的项、不是下拉分段的项', () => {
    // @ts-expect-error 项里没有 colour
    definePage({ ...base, controls, preset: 'colour' });
    // @ts-expect-error 开关项没有选项，不能做预设
    definePage({ ...base, controls, preset: 'on' });
    expect(definePage({ ...base, controls, preset: 'size' }).preset).toBe('size');
  });

  it('没写的字段有默认：没有引入、只有 styles.css、没有相关条目', () => {
    const page = definePage({ ...base, controls });
    expect(page.imports({})).toBe('');
    expect(page.styles).toEqual(['@luoli/ui/styles.css']);
    expect(page.related).toEqual([]);
  });
});
