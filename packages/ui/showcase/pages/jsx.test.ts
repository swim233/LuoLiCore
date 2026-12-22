import { describe, expect, it } from 'vitest';
import { badgeText } from './badge';
import { stateName } from './dot';
import {
  arrayState,
  jsx,
  jsxOpen,
  LINE_MAX,
  lit,
  lineWidth,
  multilineLit,
  stateBlock,
  stateDecl,
  strAttr,
} from './jsx';
import { meterUsage } from './meter';
import { segItems, segValue } from './seg';
import { statUsage } from './stat';

describe('JSX 的写法（预览右边那一栏窄）', () => {
  it('一行写得下就一行', () => {
    expect(jsx('Tag', [], '标签')).toBe('<Tag>标签</Tag>');
    expect(jsx('Dot', ['tone="ok"'])).toBe('<Dot tone="ok" />');
  });
  it('写不下就一个属性一行；有子内容时子内容另起一行', () => {
    const attrs = ['variant="soft"', 'tone="accent"', 'size="md"'];
    expect(jsx('Tag', attrs, '未保存')).toBe(
      '<Tag\n  variant="soft"\n  tone="accent"\n  size="md"\n>\n  未保存\n</Tag>',
    );
    expect(jsx('Spinner', ['tone="accent"', 'style={{ fontSize: 20 }}'])).toBe(
      '<Spinner\n  tone="accent"\n  style={{ fontSize: 20 }}\n/>',
    );
  });
  it('中日韩的字按 1.7 算宽；刚好放得下的一行', () => {
    expect(lineWidth('abc')).toBe(3);
    expect(lineWidth('未设置')).toBeCloseTo(5.1);
    expect(jsx('Tag', [], 'x'.repeat(LINE_MAX - 11))).toBe(
      `<Tag>${'x'.repeat(LINE_MAX - 11)}</Tag>`,
    );
  });
  it('没有属性、子内容又很长时：开闭标签各一行', () => {
    const long = 'x'.repeat(LINE_MAX);
    expect(jsx('Tag', [], long)).toBe(`<Tag>\n  ${long}\n</Tag>`);
  });
});

describe('JSX 的写法：缩进', () => {
  it('缩进以后放不下就换成一个属性一行，每一行都带缩进', () => {
    expect(jsx('Tab', ['value="base"'], '通用', 4)).toBe('    <Tab value="base">通用</Tab>');
    expect(jsx('Tab', ['value="base"', 'size="md"'], '通用', 4)).toBe(
      '    <Tab\n      value="base"\n      size="md"\n    >\n      通用\n    </Tab>',
    );
    expect(jsxOpen('TabList', ['variant="side"'], 2)).toEqual(['  <TabList variant="side">']);
    expect(jsxOpen('Tabs', ['value={tab}', 'onValueChange={setTab}'])).toEqual([
      '<Tabs',
      '  value={tab}',
      '  onValueChange={setTab}',
      '>',
    ]);
  });
});

describe('用法代码里的字符串和状态的写法', () => {
  it('lit：单引号字符串，转义反斜杠、单引号、换行', () => {
    expect(lit('洛璃')).toBe(`'洛璃'`);
    expect(lit(`it's`)).toBe(`'it\\'s'`);
    expect(lit('a\nb')).toBe(`'a\\nb'`);
    expect(lit('a\\b')).toBe(`'a\\\\b'`);
  });
  it('strAttr：平常写 name="值"；有双引号、换行时写成 name={\'…\'}', () => {
    expect(strAttr('placeholder', '助手名称')).toBe('placeholder="助手名称"');
    expect(strAttr('placeholder', '说"好"')).toBe(`placeholder={'说"好"'}`);
    expect(strAttr('placeholder', 'a\nb')).toBe(`placeholder={'a\\nb'}`);
  });
  it('stateDecl：一行放得下就一行，放不下在等号后面断开；setter 是 set 加首字母大写的名字', () => {
    expect(stateDecl('n', lit('a'))).toEqual([`const [n, setN] = useState('a');`]);
    expect(stateDecl('model', lit('demo-chat-fast'))).toEqual([
      `const [model, setModel] =`,
      `  useState('demo-chat-fast');`,
    ]);
    for (const l of stateDecl('text', lit('洛璃星空观测站')))
      expect(lineWidth(l)).toBeLessThanOrEqual(LINE_MAX);
  });
  it('stateDecl：断开以后还放不下，把初值单独放一行', () => {
    expect(stateDecl('text', lit('你是洛璃，一个群聊助手。'))).toEqual([
      'const [text, setText] =',
      '  useState(',
      `    '你是洛璃，一个群聊助手。'`,
      '  );',
    ]);
  });
  it('arrayState：一行放得下就一行，不然每项一行；空的带类型', () => {
    expect(arrayState('words', ['nori'])).toEqual([
      'const [words, setWords] =',
      `  useState(['nori']);`,
    ]);
    expect(arrayState('words', [])).toEqual([
      'const [words, setWords] =',
      '  useState<string[]>([]);',
    ]);
    expect(arrayState('tools', ['fetch', 'search', 'calc'])).toEqual([
      'const [tools, setTools] =',
      '  useState([',
      `    'fetch',`,
      `    'search',`,
      `    'calc',`,
      '  ]);',
    ]);
  });
  it('stateDecl 能带泛型参数', () => {
    expect(stateDecl('n', '1', 'number | null')).toEqual([
      `const [n, setN] =`,
      `  useState<number | null>(1);`,
    ]);
  });
  it('multilineLit：没有换行就是一个字符串；有换行一行一段、用加号连起来', () => {
    expect(multilineLit('一行')).toEqual([`'一行'`]);
    expect(multilineLit('甲\n乙\n丙')).toEqual([`'甲\\n' +`, `'乙\\n' +`, `'丙'`]);
  });
  it('stateBlock：初值占几行，等号后面另起一行，里面缩进', () => {
    expect(stateBlock('text', multilineLit('甲\n乙'))).toEqual([
      'const [text, setText] =',
      '  useState(',
      `    '甲\\n' +`,
      `    '乙'`,
      '  );',
    ]);
    expect(stateBlock('words', [`'nori',`, `'洛璃',`], '([', '])')).toEqual([
      'const [words, setWords] =',
      '  useState([',
      `    'nori',`,
      `    '洛璃',`,
      '  ]);',
    ]);
  });
});

describe('页面里做计算的小工具', () => {
  it('徽标的上限和空、状态名、分段的项数和当前项、能量槽的数值', () => {
    expect([0, 3, 99, 100].map(badgeText)).toEqual(['', '3', '99', '99+']);
    const tones = 'default accent state quote star tool warning danger ok'.split(' ');
    expect(new Set(tones.map(stateName)).size).toBe(tones.length);
    expect(segItems('3').map(([id]) => id)).toEqual(['system', 'on', 'off']);
    expect(segItems('2').map(([id]) => id)).toEqual(['on', 'off']);
    expect(segValue({ value: 'system', count: '2' })).toBe('on');
    expect(segValue({ value: 'off', count: '2' })).toBe('off');
    expect(meterUsage({ value: 32, tone: 'normal', size: 'md' })).toContain('value={0.32}');
    /* 统计格里的能量槽：数值对着 0 到 999 */
    const stat = statUsage({
      variant: 'tile',
      size: 'sm',
      label: '今天的回复',
      value: 999,
      unit: '次回复',
      meter: true,
    });
    expect(stat).toContain('value={1.00}');
  });
});
