import { describe, expect, it } from 'vitest';
import { markdownBlocks } from './markdown.js';
import type { InputRichBlock } from './rich.js';

/** 一段原文转成的块（不看各块的原文） */
const blocks = (text: string): InputRichBlock[] => markdownBlocks(text).map((part) => part.block);
/** 只有一个段落时它的文字 */
const para = (text: string) => {
  const [only, ...rest] = blocks(text);
  expect(rest).toEqual([]);
  expect(only?.type).toBe('paragraph');
  return (only as { text: unknown }).text;
};

describe('段落与行内的样式', () => {
  it('删除线只认 ~~：单个 ~ 是普通的字（范围、语气），~~删除~~ 照旧', () => {
    const reply = '后面几天\n・明天 多云 22~28°C\n・后天 可能还有阵雨，21~27°C';
    expect(para(reply)).toBe(reply);
    expect(para('好的~ 明天见~，a~b~c')).toBe('好的~ 明天见~，a~b~c');
    expect(para('~~删除~~')).toEqual({ type: 'strikethrough', text: '删除' });
    expect(para('明天 22~28°C，~~周五有雨~~')).toEqual([
      '明天 22~28°C，',
      { type: 'strikethrough', text: '周五有雨' },
    ]);
    expect(para('~~22~28~~')).toEqual({ type: 'strikethrough', text: '22~28' });
  });
});

describe('块', () => {
  it('一个字都没有的标题（Telegram 不收）：改成段落，文字是原文；只有空格、只有一个行内公式的照常是标题', () => {
    expect(blocks('#')).toEqual([{ type: 'paragraph', text: '#' }]);
    // 后面紧跟着下一个块时原文带着换行：段落里去掉
    expect(blocks('#\n# 标题')).toEqual([
      { type: 'paragraph', text: '#' },
      { type: 'heading', text: '标题', size: 1 },
    ]);
    expect(blocks('##   \n\n正文')).toEqual([
      { type: 'paragraph', text: '##   ' },
      { type: 'paragraph', text: '正文' },
    ]);
    // 链接的字是空的：标题里还是一个字都没有
    expect(blocks('# [](https://a.com)\n')).toEqual([
      { type: 'paragraph', text: '# [](https://a.com)' },
    ]);
    // 引用、列表里的也一样
    expect(blocks('> #')).toEqual([
      { type: 'blockquote', blocks: [{ type: 'paragraph', text: '#' }] },
    ]);
    // 原文照旧，退路发的还是它
    expect(markdownBlocks('#\n\n正文').map((part) => part.raw)).toEqual(['#\n\n', '正文']);
    const nbsp = String.fromCharCode(0xa0);
    expect(blocks('# &nbsp;')).toEqual([{ type: 'heading', text: nbsp, size: 1 }]);
    // 有字，另外夹着一个字是空的链接：照常是标题
    expect(blocks('# 标题 [](https://a.com)')).toEqual([
      {
        type: 'heading',
        text: ['标题 ', { type: 'url', text: '', url: 'https://a.com/' }],
        size: 1,
      },
    ]);
    expect(blocks('## $x$')).toEqual([
      { type: 'heading', text: { type: 'mathematical_expression', expression: 'x' }, size: 2 },
    ]);
  });

  it('里面什么都没有的代码块（Telegram 不收）：改成段落，文字是原文；只有空格、只有换行的照常是代码块', () => {
    expect(blocks('```\n```')).toEqual([{ type: 'paragraph', text: '```\n```' }]);
    expect(blocks('```py\n```\n\n后面')).toEqual([
      { type: 'paragraph', text: '```py\n```' },
      { type: 'paragraph', text: '后面' },
    ]);
    // 后面紧跟着下一个块时原文带着换行：段落里去掉
    expect(blocks('```\n```\n# 标题')).toEqual([
      { type: 'paragraph', text: '```\n```' },
      { type: 'heading', text: '标题', size: 1 },
    ]);
    expect(blocks('```math\n```')).toEqual([{ type: 'paragraph', text: '```math\n```' }]);
    // 没写完的；后面跟着空行时原文末尾有两个换行，段落里都去掉
    expect(blocks('```')).toEqual([{ type: 'paragraph', text: '```' }]);
    expect(blocks('```\n\n')).toEqual([{ type: 'paragraph', text: '```' }]);
    expect(blocks('```\n  \n```')).toEqual([{ type: 'pre', text: '  ' }]);
    expect(blocks('```\n\n\n```')).toEqual([{ type: 'pre', text: '\n' }]);
  });

  it('超过 20 列的表格改成代码块，文字是这张表的原文；20 列的照常是表格', () => {
    const table = (columns: number) =>
      [
        `| ${Array.from({ length: columns }, (_, i) => `h${i}`).join(' | ')} |`,
        `|${'---|'.repeat(columns)}`,
        `| ${Array.from({ length: columns }, (_, i) => `${i}`).join(' | ')} |`,
      ].join('\n');
    expect(blocks(`${table(21)}\n\n后面`)).toEqual([
      { type: 'pre', text: table(21) },
      { type: 'paragraph', text: '后面' },
    ]);
    // 后面紧跟着别的块（不空行）时，表格的原文带着末尾的换行：代码块里去掉
    expect(blocks(`${table(21)}\n# 标题`)).toEqual([
      { type: 'pre', text: table(21) },
      { type: 'heading', text: '标题', size: 1 },
    ]);
    expect(blocks(table(20))[0]?.type).toBe('table');
  });

  it('原始 HTML 的块里夹着十万个换行：文字是原文，只去掉末尾的换行', () => {
    const html = `<!--${'\n'.repeat(100_000)}x -->`;
    expect(blocks(`${html}\n`)).toEqual([{ type: 'paragraph', text: html }]);
  });
});

describe('链接', () => {
  it('别的协议、带用户名密码的：整个显示原文', () => {
    expect(para('[点我](javascript:alert(1))')).toBe('[点我](javascript:alert(1))');
    expect(para('[文件](ftp://example.com/a)')).toBe('[文件](ftp://example.com/a)');
    expect(para('[登录](https://user:pw@example.com/)')).toBe(
      '[登录](https://user:pw@example.com/)',
    );
  });
});

describe('每个块对应的原文', () => {
  it('块的原文连着它后面的空行、链接定义；全部连起来就是原文', () => {
    const text = '# 标题\n\n第一段\n\n[ref]: https://a.com\n\n- 项\n\n$$\nx\n$$\n';
    const parts = markdownBlocks(text);
    expect(parts.map((part) => part.raw)).toEqual([
      '# 标题\n\n',
      '第一段\n\n[ref]: https://a.com\n\n',
      '- 项\n\n',
      '$$\nx\n$$\n',
    ]);
    expect(parts.map((part) => part.raw).join('')).toBe(text);
  });
});
