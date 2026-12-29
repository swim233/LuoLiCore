import { describe, expect, it } from 'vitest';
import { ToolError } from '../../core/index.js';
import { maxTextFileBytes, prepareTextFiles } from './text-files.js';

const file = (filename: string, content = '内容') => ({ filename, content });

/** 准备时报的错（ToolError 的说明）；没报错时为 undefined */
function errorOf(files: Array<{ filename: string; content: string }>): string | undefined {
  try {
    prepareTextFiles(files);
    return undefined;
  } catch (error) {
    expect(error).toBeInstanceOf(ToolError);
    return (error as ToolError).message;
  }
}

describe('她写的文本文件', () => {
  it('准备好：名称、媒体类型、大类、字节、UTF-8 的内容（原样，不加 BOM、不改换行），都按文件发', () => {
    const content = '# 方案\r\n\r\n第一节\n';
    const [md, csv] = prepareTextFiles([file('方案.md', content), file('数据.csv', 'a,b\n1,2')]);

    expect(md).toEqual({
      index: 0,
      name: '方案.md',
      mediaType: 'text/markdown',
      category: 'text',
      bytes: new TextEncoder().encode(content).length,
      data: new TextEncoder().encode(content),
      send: 'document',
    });
    expect(new TextDecoder().decode(md!.data)).toBe(content);
    expect(md!.data[0]).toBe('#'.charCodeAt(0));
    expect(csv).toMatchObject({
      index: 1,
      name: '数据.csv',
      mediaType: 'text/csv',
      send: 'document',
    });
  });

  it('文件名照规矩整理，扩展名用她给的', () => {
    const [first, second] = prepareTextFiles([
      file('  ../../tmp/报告.TXT  '),
      file('a\nb.py', 'print(1)'),
    ]);
    expect(first!.name).toBe('报告.TXT');
    expect(first!.mediaType).toBe('text/plain');
    expect(second!.name).toBe('ab.py');
  });

  it('1 MB 按 UTF-8 编码以后的字节数：正好 1 MB 的收，汉字按 3 个字节算', () => {
    expect(errorOf([file('a.txt', 'x'.repeat(maxTextFileBytes))])).toBeUndefined();
    const chinese = '字'.repeat(Math.floor(maxTextFileBytes / 3) + 1);
    expect(chinese.length).toBeLessThan(maxTextFileBytes);
    expect(errorOf([file('a.txt', chinese)])).toBe('第 1 个文件：内容超过 1 MB');
  });
});
