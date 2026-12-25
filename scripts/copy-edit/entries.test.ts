import { describe, expect, it } from 'vitest';
import { fileArea, slotAreas, SCHEMA } from './areas.js';
import {
  isListed,
  isLocked,
  judgedWords,
  labelsOf,
  serviceIndex,
  testIndex,
  whereIs,
} from './entries.js';
import { parse, partsOf } from './scan.js';

const file = (code: string, name = 'a.tsx') => parse(name, code);
const shown = (s: ReturnType<typeof file>['slots'][number]) =>
  partsOf(s)
    .map((p) => (typeof p === 'string' ? p : '…'))
    .join('');

describe('列给用户的', () => {
  const listed = (code: string) => file(code).slots.filter(isListed).map(shown);

  it('含中文的都列；不含中文的只列 JSX 里有字母的字，和 label、title 这类名目的值', () => {
    expect(
      listed("const a = f('甲', 'x', `${n} 条`); const b = <p id=\"i\">API <b>·</b></p>;"),
    ).toEqual(['甲', '… 条', 'API …']);
    expect(
      listed(
        "const a = { label: 'API key', id: 'x', unit: '', 'aria-label': n ? 'On' : 'Off' }; const b = <i title=\"Esc\" alt={x ?? 'pic'} className=\"c\" />;",
      ),
    ).toEqual(['API key', 'On', 'Off', 'Esc', 'pic']);
  });

  it('正则不列', () => {
    expect(listed("new RegExp('甲'); new RegExp(`乙${x}`, 'g'); f('丙');")).toEqual(['丙']);
  });
});

describe('锁住', () => {
  const locked = (...codes: string[]) => {
    const files = codes.map((c) => file(c));
    const words = judgedWords(files);
    return files.flatMap((f) => f.slots.filter((s) => isLocked(s, words)).map(shown));
  };

  it.each([
    "x === '甲'",
    "(x ?? y) !== '甲'",
    "x === (n ? '甲' : '')",
    "x.startsWith('甲')",
    "x.split('甲')",
    "['甲'].includes(x)",
    "new RegExp('甲')",
    "'甲'[i]",
    "'甲'.length",
    "x['甲']",
    "({ '甲': 1 })",
    "({ ['甲']: 1 })",
  ])('拿来比较、判断的：%s', (code) => {
    expect(locked(`f(${code});`)).toContain('甲');
  });

  it('case 也是；别处整句一模一样的也锁，只是包含的不锁', () => {
    expect(
      locked(
        "switch (x) { case '甲': break; }",
        'const a = <p title="甲">甲</p>; const b = \'甲乙\';',
      ),
    ).toEqual(['甲', '甲', '甲']);
  });

  it('选择器里写着的属性值也锁', () => {
    expect(
      locked(
        'el.querySelector(\'[aria-label="关闭"]\')',
        'const a = <b aria-label="关闭" title="关" />;',
      ),
    ).toEqual(['[aria-label="关闭"]', '关闭']);
  });

  it('抛错的字、交给普通函数的字不锁', () => {
    expect(locked("throw new Error('甲');", "toast('乙'); const a = n ? '丙' : '丁';")).toEqual([]);
  });
});

describe('变量的写法', () => {
  const labels = (code: string) => {
    const f = file(code);
    return labelsOf(f, f.slots[0]!);
  };

  it('短的照源代码写；长的、带花括号的、重名的、子元素一起编号', () => {
    expect(
      labels('const a = <p>共 {n} {n} {some.very.long.expression(1)} {f({ a })}<b />条<i /></p>;'),
    ).toEqual(['{n}', '{变量 1}', '{变量 2}', '{变量 3}', '{变量 4}', '{变量 5}']);
  });

  it('源代码里带着字、带引号的编号', () => {
    expect(labels("const a = <p>有 {n ? '甲' : ''}{f('x')}{甲}{n}</p>;")).toEqual([
      '{变量 1}',
      '{变量 2}',
      '{变量 3}',
      '{n}',
    ]);
  });

  it('不和这一句原有的字撞上', () => {
    expect(labels('const a = `填 {n} 或 ${n}`;')).toEqual(['{变量 1}']);
  });
});

describe('所在的代码', () => {
  it('行号指到字的那一行，代码去掉共同的缩进', () => {
    const f = file('const a = (\n    <p>\n      甲\n    </p>\n);\n');
    expect(whereIs(f, f.slots[0]!)).toEqual({ line: 3, context: '<p>\n  甲\n</p>' });
  });
});

describe('别处一样的字', () => {
  it('核心服务里 4 个字以上、一模一样的，变量是什么不管', () => {
    const service = serviceIndex([file("f('网络错误', '错误', `共有 ${n} 条`);", 's.ts')]);
    expect(service(['网络错误'])).toEqual(['s.ts']);
    expect(service(['共有 ', { v: 0 }, ' 条'])).toEqual(['s.ts']);
    expect(service(['错误'])).toEqual([]);
    expect(service(['网络'])).toEqual([]);
  });

  it('测试里一模一样的，或包含着 4 个字以上的一段；用例的标题不算', () => {
    const tests = testIndex([
      file(
        "it('保存失败了', () => {\n  f('保存');\n  f('出错：保存失败了 3 次');\n});",
        'a.test.ts',
      ),
    ]);
    expect(tests(['保存']).map((t) => t.line)).toEqual([2]);
    expect(tests(['保存失败', { v: 0 }]).map((t) => t.line)).toEqual([3]);
    expect(tests(['失败'])).toEqual([]);
  });
});

describe('范围', () => {
  it('schema.ts 里的字按它所在的那一组分，GROUPS 外面的几份表另有归处', () => {
    const p = file(
      "export const GROUPS = [{ id: 'model', name: '模型', f: [{ label: '甲' }] }, { id: 'logs', name: '日志' }];\nexport const PROMPT_COPY = { a: '乙' };\nexport const X = '丙';",
      SCHEMA,
    );
    const area = slotAreas(p);
    expect(p.slots.filter(isListed).map((s) => [shown(s), area(s)])).toEqual([
      ['模型', 'set-model'],
      ['甲', 'set-model'],
      ['日志', 'set-logs'],
      ['乙', 'set-prompts'],
      ['丙', 'set'],
    ]);
  });

  it('表里没有的归「其他」', () => {
    expect(fileArea('src/web/new-dir/x.ts')).toBe('other');
    expect(fileArea('src/web/widgets/settings/new.tsx')).toBe('set');
    expect(fileArea('packages/ui/src/x.tsx')).toBe('ui');
  });
});
