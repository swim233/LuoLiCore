import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Part } from '../../src/web/dev/copy/api.js';
import { build, checkParts } from './render.js';
import { parse, partsOf } from './scan.js';

const FILE = 'a.tsx';
/** 没有这个文件，只用来找仓库的 prettier 配置 */
const PATH = fileURLToPath(new URL(`../../${FILE}`, import.meta.url));
/** 每个位的字；变量写成 1、2……（从 0 起） */
const read = (code: string) =>
  parse(FILE, code).slots.map((s) => partsOf(s).map((p) => (typeof p === 'string' ? p : p.v)));
const v = (n: number): Part => ({ v: n });
/** 改第 n 个位，回排版好的全文；build 自己核对过每个位的字和别处的代码 */
const write = async (code: string, edits: Record<number, Part[]>) =>
  (
    await build(
      parse(FILE, code),
      new Map(Object.entries(edits).map(([n, p]) => [Number(n), p])),
      PATH,
    )
  ).now.text;

describe('找出每一句', () => {
  it('字符串、模板、属性、JSX 的一句，按先后编号，外层的在前', () => {
    expect(
      read('const a = <p title="甲">共 {n} 条<b>{`第 ${i} 页`}</b></p>; const b = \'乙\';'),
    ).toEqual([['甲'], ['共 ', 0, ' 条', 1], ['第 ', 0, ' 页'], ['乙']]);
  });

  it('JSX 的字照显示的样子：折掉换行和缩进，解开实体，花括号里的字面量接上，注释不算', () => {
    expect(
      read("const a = <p>\n  第一行\n  第二行{' '}\n  {/* 注 */}\n  <b />&nbsp;尾 &lt;\n</p>;"),
    ).toEqual([['第一行 第二行 ', 0, '\u00a0尾 <']]);
  });
});

describe('写回', () => {
  const nasty = `'"\`\${x} <b> {y} &nbsp; & \\ \\n 换\n行  两个空格 \t\u00a0\u3000`;

  it.each([
    ['字符串', "const a = '甲';"],
    ['不带变量的模板', 'const a = `甲`;'],
    ['属性', 'const a = <p title="甲" />;'],
    ['JSX 的一句', 'const a = <p>甲</p>;'],
  ])('特殊的字符写回去读出来一字不差：%s', async (_, code) => {
    for (const text of [nasty, ` ${nasty} `, ' 首尾 ', '{', '}', '//', "'", '"', '\\', '${'])
      expect(read(await write(code, { 0: [text] }))).toEqual([[text]]);
  });

  it('带变量的一句：特殊的字符、变量换次序，变量里的代码照抄', async () => {
    const parts = [v(1), nasty, v(0), ' 尾 '];
    const tpl = await write('const a = `共 ${f(n)} 条，${m} 个`;', { 0: parts });
    expect(read(tpl)).toEqual([[0, nasty, 1, ' 尾 ']]);
    expect(tpl).toMatch(/^const a = `\$\{m\}[^]*\$\{f\(n\)\}/);
    const jsx = await write('const a = <p>共 {f(n)} 条，<b id="x">乙</b> 个</p>;', { 0: parts });
    expect(read(jsx)).toEqual([[0, nasty, 1, ' 尾 '], ['x'], ['乙']]);
  });

  it('变量里面的字也改了：外层换次序时跟着走', async () => {
    const code = "const a = <p>甲{x ? '乙' : '丙'}丁<b>戊</b></p>;";
    const { now, order } = await build(
      parse(FILE, code),
      new Map<number, Part[]>([
        [0, [v(1), '新', v(0)]],
        [2, ['丙丙']],
      ]),
      PATH,
    );
    expect(now.slots.map(partsOf)).toEqual([[v(0), '新', v(1)], ['戊'], ['乙'], ['丙丙']]);
    expect(order).toEqual([0, 3, 1, 2]);
  });

  it.each([
    ['属性', 'const a = <p title="甲" />;', 'const a = <p title="" />;'],
    ['JSX 的一句', 'const a = <p>甲</p>;', "const a = <p>{''}</p>;"],
  ])('改成空的：%s', async (_, code, want) => {
    expect(await write(code, { 0: [] })).toBe(`${want}\n`);
  });

  it('改成空的 JSX：注释留着，里外两层一起改也各是一句，别的位还是原来的编号', async () => {
    const code = [
      'const a = (',
      '  <p>',
      '    {/* 注 */}',
      '    甲',
      '    <b>乙</b>',
      '    <i title="丙">丁</i>',
      '  </p>',
      ');',
      '',
    ].join('\n');
    const now = await write(code, { 0: [v(0), v(1)], 1: [], 3: [] });
    expect(now).toBe(code.replace(/甲|乙|丁/g, "{''}"));
    expect(read(now)).toEqual([[0, 1], [], ['丙'], []]);
  });

  it('只动改的那一句，注释留着', async () => {
    const code = [
      'const a = (',
      '  <p>',
      '    {/* 注 */}',
      '    甲',
      '    <b />乙',
      '  </p>',
      ');',
      "const b = '不动'; // 注",
      '',
    ].join('\n');
    expect(await write(code, { 0: ['新', v(0), '乙'] })).toBe(code.replace('甲', '新'));
  });
});

describe('检查交来的字', () => {
  it.each<[string, Part[]]>([
    ['缺少变量 {n}', []],
    ['缺少变量 {n}', [' ']],
    ['缺少变量 {m}', ['甲', v(0)]],
    ['变量 {n} 重复', ['甲', v(0), v(0), v(1)]],
  ])('%s', (message, input) => {
    expect(() => checkParts(input, ['{n}', '{m}'])).toThrow(message);
  });
});
