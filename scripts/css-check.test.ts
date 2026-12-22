import { describe, expect, it } from 'vitest';
import {
  checkCss,
  compareBaseline,
  formatComparison,
  formatUnexplained,
  parseBaseline,
  planUpdate,
  serializeBaseline,
  toBaseline,
  unexplained,
} from './css-check.js';
import type { BaselineEntry } from './css-check.js';

/** 一段样式里不合的 (属性: 值) 列表 */
const bad = (css: string) => checkCss('a.css', css).map((v) => `${v.prop}: ${v.value}`);

describe('样式检查：字号', () => {
  it('别的变量不行（哪怕备用值是刻度变量）；备用值写死的 px 也不行', () => {
    expect(
      bad('a { font-size: var(--my-size); } b { font-size: var(--ll-text-sm, 13px); }'),
    ).toEqual(['font-size: var(--my-size)', 'font-size: var(--ll-text-sm, 13px)']);
  });

  it('calc 里面的 px 也查，乘数和 em 不查', () => {
    expect(
      bad('a { font-size: calc(var(--ll-text-md) * 1.2); font-size: calc(1em + 2px); }'),
    ).toEqual(['font-size: calc(1em + 2px)']);
  });

  it('font 简写里的字号也查，字重也查', () => {
    expect(
      bad(`a {
        font: 12px/1.45 var(--ll-font-mono);
        font: 500 var(--ll-text-sm)/1.4 var(--ll-font-ui);
        font: inherit;
        font: 300 var(--ll-text-sm) var(--ll-font-ui);
      }`),
    ).toEqual([
      'font: 12px/1.45 var(--ll-font-mono)',
      'font: 300 var(--ll-text-sm) var(--ll-font-ui)',
    ]);
  });
});

describe('样式检查：字重', () => {
  it('300、650、800 不行', () => {
    expect(bad('a { font-weight: 300; } b { font-weight: 650; } c { font-weight: 800; }')).toEqual([
      'font-weight: 300',
      'font-weight: 650',
      'font-weight: 800',
    ]);
  });
});

describe('样式检查：圆角', () => {
  it('四个角分开写的也查', () => {
    expect(
      bad(`a {
        border-top-left-radius: 5px;
        border-bottom-right-radius: var(--ll-radius-sm);
      }`),
    ).toEqual(['border-top-left-radius: 5px']);
  });

  it('calc 只许由圆角变量和 0、50% 拼；混进 px 就不行', () => {
    expect(
      bad(`a {
        border-radius: calc(var(--ll-radius-lg) * 0.5);
        border-radius: calc(var(--ll-radius-lg) - 2px);
      }`),
    ).toEqual(['border-radius: calc(var(--ll-radius-lg) - 2px)']);
  });

  it('不是圆角的变量不行，50% 以外的百分比也不行', () => {
    expect(bad('a { border-radius: var(--gap); } b { border-radius: 40%; }')).toEqual([
      'border-radius: var(--gap)',
      'border-radius: 40%',
    ]);
  });
});

describe('样式检查：间距', () => {
  it('刻度里的数行（0、2、4、6、8、10、12、14、16、20、24），负的也行', () => {
    expect(
      bad(`a {
        padding: 0 2px 4px 6px;
        margin: 8px 10px 12px 14px;
        gap: 16px 20px;
        padding-left: 24px;
        margin-top: -4px;
      }`),
    ).toEqual([]);
  });

  it('不在刻度里的不行，一条声明里有一个就算', () => {
    expect(bad('a { padding: 5px; } b { margin: 0 auto 7px; } c { gap: 8px 18px; }')).toEqual([
      'padding: 5px',
      'margin: 0 auto 7px',
      'gap: 8px 18px',
    ]);
  });

  it('变量、auto、百分比、calc 里的刻度值都行', () => {
    expect(
      bad(`a {
        padding: var(--ll-space-8) 12px;
        margin: 0 auto;
        padding-inline: 5%;
        gap: calc(var(--ll-space-8) * 2);
        padding-top: max(16px, env(safe-area-inset-top, 0px));
        margin-left: calc(100% - 24px);
      }`),
    ).toEqual([]);
  });

  it('calc 里不在刻度里的 px 不行；em 也不在刻度里', () => {
    expect(bad('a { margin-left: calc(100% - 7px); } b { padding: 0 0.4em; }')).toEqual([
      'margin-left: calc(100% - 7px)',
      'padding: 0 0.4em',
    ]);
  });

  it('每个分写的属性都查', () => {
    expect(
      bad(`a {
        padding-top: 5px; padding-right: 5px; padding-bottom: 5px; padding-left: 5px;
        padding-block: 5px; padding-inline: 5px;
        margin-top: 5px; margin-right: 5px; margin-bottom: 5px; margin-left: 5px;
        margin-block: 5px; margin-inline: 5px;
        row-gap: 5px; column-gap: 5px;
      }`),
    ).toHaveLength(14);
  });

  it('inset 里一条声明有一个不在刻度里就算；top、left 这样的单个方向不查', () => {
    expect(
      bad('a { inset: 0 7px 0 0; } b { top: 7px; left: 13px; right: 5px; bottom: 9px; }'),
    ).toEqual(['inset: 0 7px 0 0']);
  });
});

describe('样式检查：不该查的', () => {
  it('注释、字符串、url() 里的内容不当声明', () => {
    expect(
      bad(`/* a { font-size: 13px; } */
        a {
          content: 'font-size: 13px;';
          background: url(data:image/svg+xml;utf8,<svg padding="5px"/>);
        }`),
    ).toEqual([]);
  });

  it('嵌在 @layer、@media、@container 里的照样查', () => {
    expect(
      bad(`@layer ll.controls {
        @media (min-width: 600px) {
          .a { font-size: 13px; }
        }
        @container tk (min-width: 560px) { .b { padding: 5px; } }
      }`),
    ).toEqual(['font-size: 13px', 'padding: 5px']);
  });

  it('!important 不影响判断，值里不带它', () => {
    expect(bad('a { font-size: 13px !important; }')).toEqual(['font-size: 13px']);
    expect(bad('a { font-size: inherit !important; }')).toEqual([]);
  });
});

describe('样式检查：报出的位置', () => {
  const css = `/* 第一行是注释 */
.a {
  color: red;
  font-size: 13px;
}

/* 多行的值，行号是属性所在的那一行 */
.b {
  padding:
    5px
    8px;
}
`;

  it('写明文件、行号、属性、值', () => {
    const v = checkCss('src/web/styles/x.css', css);
    expect(v.map((x) => [x.file, x.line, x.prop, x.value])).toEqual([
      ['src/web/styles/x.css', 4, 'font-size', '13px'],
      ['src/web/styles/x.css', 9, 'padding', '5px 8px'],
    ]);
  });
});

describe('基线清单', () => {
  const css = `a { font-size: 13px; }
b { font-size: 13px; }
c { padding: 5px; }`;
  const violations = checkCss('f.css', css);

  it('按文件、属性、值合并，记现有几处，排好序', () => {
    expect(toBaseline(violations)).toEqual([
      { file: 'f.css', prop: 'font-size', value: '13px', count: 2 },
      { file: 'f.css', prop: 'padding', value: '5px', count: 1 },
    ]);
    const two = [...checkCss('b.css', 'a { gap: 3px; }'), ...violations];
    expect(toBaseline(two).map((e) => e.file)).toEqual(['b.css', 'f.css', 'f.css']);
  });

  it('比清单多一条没记过的：每一处写出文件、行号、属性、值、原因', () => {
    const now = checkCss('f.css', `${css}\nd { border-radius: 7px; }`);
    const lines = formatComparison(compareBaseline(now, toBaseline(violations)));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^f\.css:4: border-radius: 7px — /);
    expect(lines[0]).toContain('7px');
    expect(lines[0]).toContain('清单里没有');
  });

  it('同一个值比清单里记的处数多：这个值现有的每一处都列出来', () => {
    const now = checkCss('f.css', `${css}\nd { font-size: 13px; }`);
    const lines = formatComparison(compareBaseline(now, toBaseline(violations)));
    expect(lines).toHaveLength(3);
    expect(
      lines.every((l) => l.includes('font-size: 13px') && l.includes('清单里只记了 2 处')),
    ).toBe(true);
  });

  it('比清单少（改掉了一处）：也算不过，提示去更新清单', () => {
    const now = checkCss('f.css', 'a { font-size: 13px; }\nc { padding: 5px; }');
    const c = compareBaseline(now, toBaseline(violations));
    expect(c.extra).toEqual([]);
    expect(c.fewer).toEqual([
      { entry: { file: 'f.css', prop: 'font-size', value: '13px', count: 2 }, actual: 1 },
    ]);
    const lines = formatComparison(c);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('清单要更新');
    expect(lines[0]).toContain('f.css');
    expect(lines[0]).toContain('font-size: 13px');
  });

  it('一边多、一边少，两种都报', () => {
    const now = checkCss(
      'f.css',
      'a { font-size: 13px; }\nb { font-size: 13px; }\nd { gap: 3px; }',
    );
    const lines = formatComparison(compareBaseline(now, toBaseline(violations)));
    expect(lines.some((l) => l.startsWith('f.css:3: gap: 3px'))).toBe(true);
    expect(lines.some((l) => l.includes('清单要更新') && l.includes('padding: 5px'))).toBe(true);
  });
});

describe('重写清单', () => {
  const css = 'a { font-size: 13px; }\nb { font-size: 13px; }\nc { padding: 5px; }';
  const old: BaselineEntry[] = toBaseline(checkCss('f.css', css));

  it('多出了条目：不许写，列出新增的', () => {
    const plan = planUpdate(checkCss('f.css', `${css}\nd { gap: 3px; }`), old);
    expect(plan.entries).toBeNull();
    expect(plan.additions).toEqual([{ file: 'f.css', prop: 'gap', value: '3px', count: 1 }]);
  });

  it('某条的处数变多：也不许写', () => {
    const plan = planUpdate(checkCss('f.css', `${css}\nd { padding: 5px; }`), old);
    expect(plan.entries).toBeNull();
    expect(plan.additions).toEqual([{ file: 'f.css', prop: 'padding', value: '5px', count: 2 }]);
  });

  it('清单的文件格式：一条一行，能读回来；写错了的报错', () => {
    const text = serializeBaseline(old);
    expect(text.split('\n').filter((l) => l.includes('"file"'))).toHaveLength(old.length);
    expect(parseBaseline(text)).toEqual(old);
    expect(serializeBaseline([])).toBe('[]\n');
    expect(() => parseBaseline('{}')).toThrow();
    expect(() => parseBaseline('[{"file":"a.css"}]')).toThrow();
  });
});

describe('清单里的说明', () => {
  const css = 'a { font-size: 13px; }\nb { font-size: 13px; }\nc { padding: 5px; }';
  const entry = (e: Partial<BaselineEntry>): BaselineEntry => ({
    file: 'f.css',
    prop: 'padding',
    value: '5px',
    count: 1,
    ...e,
  });

  it('没有说明（或只有空白）的条目：每一条都报，写明文件、属性、值', () => {
    const list = [
      entry({ note: '按字宽排' }),
      entry({ prop: 'gap' }),
      entry({ prop: 'margin', note: '  ' }),
    ];
    expect(unexplained(list).map((e) => e.prop)).toEqual(['gap', 'margin']);
    const lines = formatUnexplained(unexplained(list));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('清单里没有说明');
    expect(lines[0]).toContain('f.css');
    expect(lines[0]).toContain('gap: 5px');
  });

  it('说明能写进文件、读回来；不是字符串的报错；说明不影响和样式的比较', () => {
    const list = [entry({ note: '按字宽排' }), entry({ prop: 'gap' })];
    expect(parseBaseline(serializeBaseline(list))).toEqual(list);
    expect(() =>
      parseBaseline('[{"file":"a.css","prop":"gap","value":"5px","count":1,"note":3}]'),
    ).toThrow();
    const now = checkCss('f.css', 'a { padding: 5px; }');
    expect(formatComparison(compareBaseline(now, [entry({ note: '按字宽排' })]))).toEqual([]);
  });

  it('重写清单：留下的条目带着旧清单里的说明，没有说明的照旧没有', () => {
    const old = toBaseline(checkCss('f.css', css)).map((e) =>
      e.prop === 'font-size' ? { ...e, note: '改到刻度上会差 1px' } : e,
    );
    const plan = planUpdate(checkCss('f.css', 'a { font-size: 13px; }\nc { padding: 5px; }'), old);
    expect(plan.entries).toEqual([
      { file: 'f.css', prop: 'font-size', value: '13px', count: 1, note: '改到刻度上会差 1px' },
      { file: 'f.css', prop: 'padding', value: '5px', count: 1 },
    ]);
  });
});
