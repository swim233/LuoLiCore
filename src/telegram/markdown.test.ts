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
  it('一个字都没有的标题（Telegram 不收）：改成段落，文字是原文', () => {
    expect(blocks('#')).toEqual([{ type: 'paragraph', text: '#' }]);
  });

  it('里面什么都没有的代码块（Telegram 不收）：改成段落，文字是原文', () => {
    expect(blocks('```\n```')).toEqual([{ type: 'paragraph', text: '```\n```' }]);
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
