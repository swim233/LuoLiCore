import { describe, expect, it } from 'vitest';
import { ToolError } from '../../core/index.js';
import {
  maxTextFileBytes,
  prepareTextFiles,
  textExtensions,
  textMediaTypeOf,
} from './text-files.js';
import { isUtf8Text } from '../../core/files.js';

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

  it('媒体类型：md→text/markdown，csv→text/csv，json→application/json，html、htm→text/html，其余→text/plain', () => {
    expect(textMediaTypeOf('md')).toBe('text/markdown');
    expect(textMediaTypeOf('MD')).toBe('text/markdown');
    expect(textMediaTypeOf('csv')).toBe('text/csv');
    expect(textMediaTypeOf('json')).toBe('application/json');
    expect(textMediaTypeOf('html')).toBe('text/html');
    expect(textMediaTypeOf('htm')).toBe('text/html');
    for (const extension of ['txt', 'py', 'sh', 'yaml', 'srt', 'ts', 'sql', 'xml', 'jsonl']) {
      expect(textMediaTypeOf(extension), extension).toBe('text/plain');
    }
    for (const extension of ['docx', 'pdf', 'exe', 'png', 'zip', 'svg']) {
      expect(textMediaTypeOf(extension), extension).toBeUndefined();
    }
    expect(textExtensions.has('py') && textExtensions.has('sh')).toBe(true);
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

  it('报错的几句（第几个文件就写几）', () => {
    expect(errorOf([file('a.md'), file('   ')])).toBe('第 2 个文件：filename 不可为空');
    expect(errorOf([file('a.md'), file('../')])).toBe('第 2 个文件：filename 不可为空');
    expect(errorOf([file('a.md'), file('方案')])).toBe('第 2 个文件：filename 须带扩展名');
    expect(errorOf([file('a.md'), file('.bashrc')])).toBe('第 2 个文件：filename 须带扩展名');
    // 全是数字的不算扩展名
    expect(errorOf([file('a.md'), file('版本-1.2')])).toBe('第 2 个文件：filename 须带扩展名');
    expect(errorOf([file('a.md'), file('方案.docx')])).toBe(
      '第 2 个文件：不支持此扩展名（.docx），仅支持纯文本格式',
    );
    expect(errorOf([file('a.md'), file('方案.md', '')])).toBe('第 2 个文件：content 不可为空');
    expect(errorOf([file('a.md'), file('方案.md', ' \n\t ')])).toBe(
      '第 2 个文件：content 不可为空',
    );
    expect(errorOf([file('a.md'), file('方案.md', 'x'.repeat(maxTextFileBytes + 1))])).toBe(
      '第 2 个文件：内容超过 1 MB',
    );
    expect(errorOf([file('方案.md'), file('数据.csv'), file('方案.md')])).toBe(
      '文件名重复：方案.md',
    );
  });

  it('内容里的 NUL 去掉再存，不报错：存进文件存储时认得出是文本；只有 NUL 的算空', () => {
    const [prepared] = prepareTextFiles([file('a.txt', 'a\0b\0\0c\n')]);
    expect(new TextDecoder().decode(prepared!.data)).toBe('abc\n');
    expect(prepared!.bytes).toBe(4);
    expect(isUtf8Text(prepared!.data)).toBe(true);
    expect(errorOf([file('a.txt', '\0\0 \0')])).toBe('第 1 个文件：content 不可为空');
  });

  it('1 MB 按 UTF-8 编码以后的字节数：正好 1 MB 的收，汉字按 3 个字节算', () => {
    expect(errorOf([file('a.txt', 'x'.repeat(maxTextFileBytes))])).toBeUndefined();
    const chinese = '字'.repeat(Math.floor(maxTextFileBytes / 3) + 1);
    expect(chinese.length).toBeLessThan(maxTextFileBytes);
    expect(errorOf([file('a.txt', chinese)])).toBe('第 1 个文件：内容超过 1 MB');
  });

  it('文件名重复：整理以后相同、不分大小写、Unicode 规范化以后相同都算；报后面那个整理以后的名字', () => {
    expect(errorOf([file('方案.md'), file('dir/方案.md')])).toBe('文件名重复：方案.md');
    expect(errorOf([file('Notes.MD'), file('notes.md')])).toBe('文件名重复：notes.md');
    // é：组合好的一个字和 e 加组合符号
    expect(errorOf([file('caf\u00e9.txt'), file('cafe\u0301.txt')])).toBe(
      '文件名重复：cafe\u0301.txt',
    );
    expect(errorOf([file('方案.md'), file('方案.txt')])).toBeUndefined();
  });

  it('几处同时不对：照文件的先后，同一个文件里照上面的先后，只报第一条', () => {
    // 同一个文件：扩展名不收也没有内容，报扩展名
    expect(errorOf([file('方案.docx', '')])).toBe(
      '第 1 个文件：不支持此扩展名（.docx），仅支持纯文本格式',
    );
    // 第 2 个重复、第 3 个没有内容：报第 2 个
    expect(errorOf([file('a.md'), file('a.md'), file('b.md', '')])).toBe('文件名重复：a.md');
    // 第 1 个没有内容、第 2 个没有文件名：报第 1 个
    expect(errorOf([file('a.md', ''), file('')])).toBe('第 1 个文件：content 不可为空');
  });
});
