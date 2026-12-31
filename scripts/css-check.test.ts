import { describe, expect, it } from 'vitest';
import {
  checkCss,
  compareBaseline,
  formatComparison,
  planUpdate,
  toBaseline,
} from './css-check.js';
import type { BaselineEntry } from './css-check.js';

/** 一段样式里不合的 (属性: 值) 列表 */
const bad = (css: string) => checkCss('a.css', css).map((v) => `${v.prop}: ${v.value}`);

describe('样式检查：间距', () => {
  it('不在刻度里的不行，一条声明里有一个就算', () => {
    expect(bad('a { padding: 7px; } b { margin: 0 auto 7px; } c { gap: 8px 22px; }')).toEqual([
      'padding: 7px',
      'margin: 0 auto 7px',
      'gap: 8px 22px',
    ]);
  });
});

describe('基线清单', () => {
  const css = `a { font-size: 13px; }
b { font-size: 13px; }
c { padding: 7px; }`;
  const violations = checkCss('f.css', css);

  it('比清单多一条没记过的：每一处写出文件、行号、属性、值、原因', () => {
    const now = checkCss('f.css', `${css}\nd { border-radius: 7px; }`);
    const lines = formatComparison(compareBaseline(now, toBaseline(violations)));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^f\.css:4: border-radius: 7px — /);
    expect(lines[0]).toContain('7px');
    expect(lines[0]).toContain('清单里没有');
  });

  it('比清单少（改掉了一处）：也算不过，提示去更新清单', () => {
    const now = checkCss('f.css', 'a { font-size: 13px; }\nc { padding: 7px; }');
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
});

describe('重写清单', () => {
  const css = 'a { font-size: 13px; }\nb { font-size: 13px; }\nc { padding: 7px; }';
  const old: BaselineEntry[] = toBaseline(checkCss('f.css', css));

  it('多出了条目：不许写，列出新增的', () => {
    const plan = planUpdate(checkCss('f.css', `${css}\nd { gap: 9px; }`), old);
    expect(plan.entries).toBeNull();
    expect(plan.additions).toEqual([{ file: 'f.css', prop: 'gap', value: '9px', count: 1 }]);
  });
});
