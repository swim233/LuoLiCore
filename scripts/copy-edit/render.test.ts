import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Part } from '../../src/web/dev/copy/api.js';
import { Invalid, build, checkParts, keepNbsp } from './render.js';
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

  it('变量里面的字各算各的，+ 拼起来的各段各算各的', () => {
    expect(read("const a = <p>有{n ? '条未读' : `共 ${n} 条`}</p>;")).toEqual([
      ['有', 0],
      ['条未读'],
      ['共 ', 0, ' 条'],
    ]);
    expect(read("const a = '甲' + n + '乙';")).toEqual([['甲'], ['乙']]);
  });

  it('JSX 的字照显示的样子：折掉换行和缩进，解开实体，花括号里的字面量接上，注释不算', () => {
    expect(
      read("const a = <p>\n  第一行\n  第二行{' '}\n  {/* 注 */}\n  <b />&nbsp;尾 &lt;\n</p>;"),
    ).toEqual([['第一行 第二行 ', 0, '\u00a0尾 <']]);
  });

  it('全是变量、没有字的元素不是一句；属性写不写花括号是同一种', () => {
    expect(read('const a = <p title={"甲"}>\n  {x}\n  <b />\n</p>;')).toEqual([['甲']]);
  });

  it('类型里的字面量、import 的路径、带标签的模板不算', () => {
    expect(
      read(
        "import x from '甲'; type T = '乙'; interface I { a: '丙' } const a = tag`丁${'戊'}` as '己';",
      ),
    ).toEqual([['戊']]);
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

  it('能直接写的直接写，不能的才加花括号', async () => {
    const code = 'const a = <p title="甲">甲</p>;\n';
    expect(await write(code, { 0: ['乙'], 1: ['丙 "丁"'] })).toBe(
      'const a = <p title="乙">丙 "丁"</p>;\n',
    );
    expect(await write(code, { 0: ['乙{'], 1: ['<丙>'] })).toBe(
      "const a = <p title={'乙{'}>{'<丙>'}</p>;\n",
    );
  });

  it('模板里的换行：原来直接换行的照样直接换行，否则写成 \\n', async () => {
    expect(await write('const a = `甲\n${n}`;', { 0: ['乙\n丙', v(0)] })).toContain('乙\n丙');
    expect(await write('const a = `甲${n}`;', { 0: ['乙\n丙', v(0)] })).toContain('乙\\n丙');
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

  it('落单的半个字符写到磁盘上会变，不写', async () => {
    await expect(write("const a = '甲';", { 0: ['乙\ud83d'] })).rejects.toThrow(Invalid);
  });
});

describe('检查交来的字', () => {
  it('合并挨着的字、去掉空的字', () => {
    expect(checkParts(['甲', '', '乙', v(0), ''], ['{n}'])).toEqual(['甲乙', v(0)]);
  });

  it.each<[string, unknown]>([
    ['新文不能为空', []],
    ['新文不能为空', [' ', v(0), v(1)]],
    ['缺少变量 {m}', ['甲', v(0)]],
    ['变量 {n} 重复', ['甲', v(0), v(0), v(1)]],
    ['请求内容无效', ['甲', v(0), v(1), v(2)]],
    ['请求内容无效', ['甲', null]],
    ['请求内容无效', '甲'],
  ])('%s', (message, input) => {
    expect(() => checkParts(input, ['{n}', '{m}'])).toThrow(message);
  });
});

describe('原文的不换行空格，新文写成普通空格的换回来', () => {
  const N = '\u00a0';
  it.each<[string, Part[], Part[], Part[]]>([
    ['挨着变量的', [v(0), `${N}条未读`], [v(0), ' 条新消息'], [v(0), `${N}条新消息`]],
    ['一句的开头、结尾', [`${N}甲${N}`], [' 乙 '], [`${N}乙${N}`]],
    [
      '变量换了次序：跟着变量走',
      ['共', v(0), `${N}条，`, v(1)],
      [v(1), ' 里有 ', v(0), ' 条'],
      [v(1), ' 里有 ', v(0), `${N}条`],
    ],
    ['两个变量之间的', ['甲', v(0), N, v(1)], ['乙', v(0), ' ', v(1)], ['乙', v(0), N, v(1)]],
    ['几个空格一个一个对', [`甲 ${N}`, v(0)], ['乙   ', v(0)], [`乙  ${N}`, v(0)]],
    ['新文那里没有空格：不加', [v(0), `${N}条`], [v(0), '条'], [v(0), '条']],
    ['原文是普通空格、在字中间：不动', [v(0), ` 甲${N}乙`], [v(0), ' 甲 乙'], [v(0), ' 甲 乙']],
  ])('%s', (_, original, input, want) => {
    expect(keepNbsp(input, original)).toEqual(want);
  });
});
