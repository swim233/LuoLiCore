import { describe, expect, it } from 'vitest';
import {
  checkCss,
  compareBaseline,
  declarations,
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
  it('写死的 px 不行，不管整数还是小数', () => {
    expect(bad('a { font-size: 13px; } b { font-size: 12.5px; }')).toEqual([
      'font-size: 13px',
      'font-size: 12.5px',
    ]);
  });

  it('刻度变量、气泡和大数字的专用变量、inherit、em、% 都行', () => {
    expect(
      bad(`a {
        font-size: var(--ll-text-md);
        font-size: var(--ll-text-figure-lg);
        font-size: var(--ll-bubble-text);
        font-size: inherit;
        font-size: 0.95em;
        font-size: 100%;
      }`),
    ).toEqual([]);
  });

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
  it('只有 400、500、600、700，normal 和 bold 也行', () => {
    expect(
      bad(`a {
        font-weight: 400; font-weight: 500; font-weight: 600; font-weight: 700;
        font-weight: normal; font-weight: bold; font-weight: inherit;
      }`),
    ).toEqual([]);
  });

  it('300、650、800 不行', () => {
    expect(bad('a { font-weight: 300; } b { font-weight: 650; } c { font-weight: 800; }')).toEqual([
      'font-weight: 300',
      'font-weight: 650',
      'font-weight: 800',
    ]);
  });
});

describe('样式检查：圆角', () => {
  it('写死的 px 不行，包括 999px', () => {
    expect(bad('a { border-radius: 7px; } b { border-radius: 999px; }')).toEqual([
      'border-radius: 7px',
      'border-radius: 999px',
    ]);
  });

  it('圆角变量、0、50%、inherit 行，几个值混着写也行', () => {
    expect(
      bad(`a {
        border-radius: var(--ll-radius-md);
        border-radius: var(--ll-radius-full);
        border-radius: 0;
        border-radius: 50%;
        border-radius: inherit;
        border-radius: var(--ll-radius-xl) var(--ll-radius-xl) 0 0;
        border-radius: var(--ll-radius-sm) / 50%;
      }`),
    ).toEqual([]);
  });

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

  it('grid-gap 一类的旧写法也查：grid-gap、grid-row-gap、grid-column-gap', () => {
    expect(
      bad(`a { grid-gap: 18px; } b { grid-row-gap: 5px; } c { grid-column-gap: 7px; }
        d { grid-gap: 8px 16px; grid-row-gap: var(--ll-space-8); grid-column-gap: 12px; }`),
    ).toEqual(['grid-gap: 18px', 'grid-row-gap: 5px', 'grid-column-gap: 7px']);
  });

  it('scroll-padding、scroll-margin 的每个写法都查', () => {
    expect(
      bad(`a {
        scroll-padding: 5px; scroll-padding-top: 5px; scroll-padding-right: 5px;
        scroll-padding-bottom: 5px; scroll-padding-left: 5px;
        scroll-padding-block: 5px; scroll-padding-inline: 5px;
        scroll-padding-block-start: 5px; scroll-padding-block-end: 5px;
        scroll-padding-inline-start: 5px; scroll-padding-inline-end: 5px;
        scroll-margin: 5px; scroll-margin-top: 5px; scroll-margin-right: 5px;
        scroll-margin-bottom: 5px; scroll-margin-left: 5px;
        scroll-margin-block: 5px; scroll-margin-inline: 5px;
        scroll-margin-block-start: 5px; scroll-margin-block-end: 5px;
        scroll-margin-inline-start: 5px; scroll-margin-inline-end: 5px;
      }`),
    ).toHaveLength(22);
  });

  it('scroll-padding、scroll-margin 写刻度里的数、变量、auto、calc 都行', () => {
    expect(
      bad(`a {
        scroll-padding: 0 16px; scroll-padding-top: var(--ll-space-12);
        scroll-margin-block: calc(var(--ll-col-head-h) + var(--ll-space-8)) 24px;
        scroll-margin-top: auto; scroll-padding-inline: 5%;
      }`),
    ).toEqual([]);
  });

  it('inset 一类的都查：inset 和四个逻辑方向的分写，写刻度里的数、变量、auto、百分比、负的刻度值行', () => {
    expect(
      bad(`a {
        inset: 5px; inset-block: 5px; inset-inline: 5px;
        inset-block-start: 5px; inset-block-end: 5px;
        inset-inline-start: 5px; inset-inline-end: 5px;
      }`),
    ).toHaveLength(7);
    expect(
      bad(`a {
        inset: 0; inset: auto 16px 16px 16px; inset: 0 0 auto; inset: 0 58%;
        inset: 0 0 calc(var(--ll-space-24) * -1) 0; inset-block-start: -4px;
        inset-inline: var(--ll-space-8) auto;
      }`),
    ).toEqual([]);
  });

  it('inset 里一条声明有一个不在刻度里就算；top、left 这样的单个方向不查', () => {
    expect(
      bad('a { inset: 0 7px 0 0; } b { top: 7px; left: 13px; right: 5px; bottom: 9px; }'),
    ).toEqual(['inset: 0 7px 0 0']);
  });
});

describe('样式检查：不该查的', () => {
  it('别的属性不查，自定义属性里写的数也不查', () => {
    expect(
      bad(`a {
        width: 13px; height: 7px; top: 5px; border-width: 3px;
        --my-size: 13px; --my-radius: 7px;
        line-height: 1.55; letter-spacing: 0.06em;
      }`),
    ).toEqual([]);
  });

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

describe('样式检查：报出的位置和原因', () => {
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

  it('原因里写明哪个值不合、该怎么写', () => {
    const [size, pad] = checkCss('x.css', css);
    expect(size.reason).toContain('13px');
    expect(size.reason).toContain('var(--ll-text-');
    expect(pad.reason).toContain('5px');
    expect(pad.reason).toContain('刻度');
  });

  it('declarations 的行号：同一行有几条声明、声明挨着花括号', () => {
    const d = declarations('a{font-size:13px;padding:5px}\nb{\nmargin:7px}');
    expect(d.map((x) => [x.prop, x.line])).toEqual([
      ['font-size', 1],
      ['padding', 1],
      ['margin', 3],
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

  it('和清单一样：没有问题', () => {
    const c = compareBaseline(violations, toBaseline(violations));
    expect(c.extra).toEqual([]);
    expect(c.fewer).toEqual([]);
    expect(formatComparison(c)).toEqual([]);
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

  it('清单里记着、样式里整条没了：同样要更新', () => {
    const c = compareBaseline([], toBaseline(violations));
    expect(c.fewer.map((f) => f.actual)).toEqual([0, 0]);
    expect(formatComparison(c)).toHaveLength(2);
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

  it('第一次生成（没有旧清单）：照现状写', () => {
    const plan = planUpdate(checkCss('f.css', css), null);
    expect(plan.entries).toEqual(old);
    expect(plan.additions).toEqual([]);
  });

  it('改掉了一些：写成变小的清单', () => {
    const plan = planUpdate(checkCss('f.css', 'a { font-size: 13px; }'), old);
    expect(plan.entries).toEqual([{ file: 'f.css', prop: 'font-size', value: '13px', count: 1 }]);
  });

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

  it('条目都有说明：没有报错；清单是空的也没有', () => {
    expect(unexplained([entry({ note: '改到刻度上会差 1px' })])).toEqual([]);
    expect(formatUnexplained([])).toEqual([]);
    expect(unexplained([])).toEqual([]);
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
