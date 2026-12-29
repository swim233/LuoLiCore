import { describe, expect, it } from 'vitest';
import type { RichPart } from './markdown.js';
import { type InputRichBlock } from './rich.js';
import { measureBlock, richLimits, splitMessage, splitRich } from './split.js';

const paragraph = (text: string): InputRichBlock => ({ type: 'paragraph', text });
const part = (block: InputRichBlock, raw: string): RichPart => ({ block, raw });

describe('数一个块', () => {
  it('字数：块里所有字符串的长度之和，按 UTF-16 码元（汉字 1 个，emoji 2 个）', () => {
    expect(measureBlock(paragraph('abc')).chars).toBe(3);
    expect(measureBlock(paragraph('你好👍')).chars).toBe(4);
    expect(
      measureBlock({
        type: 'paragraph',
        text: [
          '看 ',
          { type: 'bold', text: '粗' },
          { type: 'url', text: '这', url: 'https://a.com/' },
          { type: 'mathematical_expression', expression: 'x^2' },
        ],
      }).chars,
    ).toBe(2 + 1 + 1 + 'https://a.com/'.length + 3);
    expect(measureBlock({ type: 'pre', text: 'x = 1', language: 'py' }).chars).toBe(5 + 2);
    expect(measureBlock({ type: 'mathematical_expression', expression: 'E=mc^2' }).chars).toBe(6);
    expect(measureBlock({ type: 'heading', text: '标题', size: 2 }).chars).toBe(2);
    expect(measureBlock({ type: 'divider' })).toEqual({ chars: 0, blocks: 1, depth: 0 });
  });

  it('块数、层数：引用里的块；列表、列表项、项里的块；表格的每一行', () => {
    // 引用一层 + 段落一层
    expect(measureBlock({ type: 'blockquote', blocks: [paragraph('a'), paragraph('b')] })).toEqual({
      chars: 2,
      blocks: 3,
      depth: 2,
    });
    // 块数：列表 1 + 两项 2 + 项里的段落 2；层数：列表连同列表项一层 + 段落一层
    expect(
      measureBlock({
        type: 'list',
        items: [{ blocks: [paragraph('一')] }, { blocks: [paragraph('二')] }],
      }),
    ).toEqual({ chars: 2, blocks: 5, depth: 2 });
    // 嵌套：引用 > 列表 > 项 > 引用 > 段落
    expect(
      measureBlock({
        type: 'blockquote',
        blocks: [
          {
            type: 'list',
            items: [{ blocks: [{ type: 'blockquote', blocks: [paragraph('深')] }] }],
          },
        ],
      }),
    ).toEqual({ chars: 1, blocks: 5, depth: 4 });
    // 表格：自己 1 + 每一行 1；格子不算块，格子的字算；表格一层，行和格子不算
    const cell = (text: string) => ({ text, align: 'left' as const, valign: 'top' as const });
    expect(
      measureBlock({
        type: 'table',
        cells: [
          [cell('名字'), cell('年龄')],
          [cell('小明'), cell('12')],
          [cell('小红'), cell('13')],
        ],
        is_bordered: true,
      }),
    ).toEqual({ chars: 12, blocks: 4, depth: 1 });
  });
});

describe('在顶层的块之间拆成几条', () => {
  it('每条的原文：去掉开头的空行，末尾的换行连同只有空白的行；第一行行首、最后一行行尾的空格留着', () => {
    const ideographicSpace = String.fromCharCode(0x3000);
    const raw = ` \t\n\n    缩进的第一行\n\n中间\n最后一行  \n \t\n${ideographicSpace}\n\n`;
    const trimmed = '    缩进的第一行\n\n中间\n最后一行  ';
    expect(splitRich([part(paragraph('x'), raw)])).toEqual([
      { rich: [paragraph('x')], raw: trimmed },
    ]);
    // 单独超限、发原文的那一条也一样
    expect(splitRich([part(paragraph('长'.repeat(richLimits.chars)), raw)])).toEqual([
      { raw: trimmed },
    ]);
    // 只有一行、没有换行的原样
    expect(splitRich([part(paragraph('x'), '  x  ')])).toEqual([
      { rich: [paragraph('x')], raw: '  x  ' },
    ]);
  });
});

describe('长消息拆分', () => {
  it('优先在后半段的换行处断开；没有合适的换行时按长度断', () => {
    expect(splitMessage('12345678\n12345', 10)).toEqual(['12345678\n', '12345']);
    expect(splitMessage('12\n345678901234', 10)).toEqual(['12\n3456789', '01234']);
  });

  it('换行恰好在第 limit + 1 个字符处：不把它塞进第一段，每段都不超过上限', () => {
    expect(splitMessage('1234567890\nab', 10)).toEqual(['1234567890', '\nab']);
    expect(splitMessage('123456789\nab', 10)).toEqual(['123456789\n', 'ab']);
  });

  it('不拆开代理对，拼回去与原文相同', () => {
    const text = `${'a'.repeat(9)}😀${'b'.repeat(5)}`;
    const chunks = splitMessage(text, 10);
    expect(chunks).toEqual(['a'.repeat(9), `😀${'b'.repeat(5)}`]);
    expect(chunks.join('')).toBe(text);
  });
});
