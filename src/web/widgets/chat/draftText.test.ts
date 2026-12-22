import { describe, expect, it } from 'vitest';
import { textAfterFailure, textAfterSend } from './draftText';

describe('发出去以后输入框里留下的字', () => {
  it('和发出的一样：清空', () => {
    expect(textAfterSend('你好', '你好')).toBe('');
  });
  it('只差首尾的空白、换行：清空', () => {
    expect(textAfterSend('  你好 \n', '你好')).toBe('');
  });
  it('接在后面打的字留下，挨着的空白和换行去掉', () => {
    expect(textAfterSend('你好\n\n再问一句 ', '你好')).toBe('再问一句 ');
    expect(textAfterSend('你好吗', '你好')).toBe('吗');
  });
  it('插在开头的字留下', () => {
    expect(textAfterSend(' 对了，\n你好', '你好')).toBe(' 对了，');
  });
  it('发出的是多行时整段比对', () => {
    expect(textAfterSend('第一行\n第二行\n第三行', '第一行\n第二行')).toBe('第三行');
  });
  it('中间改过：整个留着', () => {
    expect(textAfterSend('今天天气怎么样', '今天怎么样')).toBe('今天天气怎么样');
  });
  it('发出的那段被删掉一部分：整个留着', () => {
    expect(textAfterSend('你', '你好')).toBe('你');
  });
  it('只发了图片：之后打的字原样留着', () => {
    expect(textAfterSend('这张呢 ', '')).toBe('这张呢 ');
    expect(textAfterSend(' \n', '')).toBe('');
  });
});

describe('没发成时放回输入框', () => {
  it('两边都有字：原来那句在前，换一行接现在的', () => {
    expect(textAfterFailure('第一句', '第二句')).toBe('第一句\n第二句');
  });
  it('框里空着（或只有空白）：就是原来那句', () => {
    expect(textAfterFailure('第一句', '')).toBe('第一句');
    expect(textAfterFailure('第一句', ' \n')).toBe('第一句');
  });
  it('原来只发了图片：框里的字不变', () => {
    expect(textAfterFailure('', '第二句')).toBe('第二句');
  });
});
