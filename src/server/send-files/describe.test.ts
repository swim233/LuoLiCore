import { describe, expect, it } from 'vitest';
import { fileTypes } from '../../core/index.js';
import { fileLine, formatOf, formatSize, kindOf, kindTitles, textFileLine } from './describe.js';
import { textMediaTypeOf } from './text-files.js';

describe('种类', () => {
  it('图片、动图（GIF）、视频、音频、文档（PDF、Office、OpenDocument、文本）、压缩包', () => {
    const kinds = Object.fromEntries(
      fileTypes.map((type) => [type.extension, kindTitles[kindOf(type)]]),
    );
    expect(kinds).toEqual({
      jpg: '图片',
      png: '图片',
      webp: '图片',
      gif: '动图',
      mp4: '视频',
      webm: '视频',
      mov: '视频',
      mp3: '音频',
      m4a: '音频',
      ogg: '音频',
      wav: '音频',
      flac: '音频',
      pdf: '文档',
      docx: '文档',
      xlsx: '文档',
      pptx: '文档',
      doc: '文档',
      xls: '文档',
      ppt: '文档',
      odt: '文档',
      ods: '文档',
      odp: '文档',
      zip: '压缩包',
      txt: '文档',
      md: '文档',
      csv: '文档',
      json: '文档',
      html: '文档',
    });
  });
});

describe('格式', () => {
  it('类型表里每一种都有写法', () => {
    expect(
      Object.fromEntries(fileTypes.map((type) => [type.extension, formatOf(type.mediaType)])),
    ).toEqual({
      jpg: 'JPEG',
      png: 'PNG',
      webp: 'WebP',
      gif: 'GIF',
      mp4: 'MP4',
      webm: 'WebM',
      mov: 'MOV',
      mp3: 'MP3',
      m4a: 'M4A',
      ogg: 'OGG',
      wav: 'WAV',
      flac: 'FLAC',
      pdf: 'PDF',
      docx: 'Word',
      xlsx: 'Excel',
      pptx: 'PowerPoint',
      doc: 'Word',
      xls: 'Excel',
      ppt: 'PowerPoint',
      odt: 'OpenDocument 文本',
      ods: 'OpenDocument 表格',
      odp: 'OpenDocument 演示',
      zip: 'ZIP',
      txt: 'TXT',
      md: 'Markdown',
      csv: 'CSV',
      json: 'JSON',
      html: 'HTML',
    });
  });

  it('她写的文本文件照扩展名：md、markdown 是 Markdown，csv、json、html、htm 各是各的，代码等其余的是 TXT', () => {
    const format = (extension: string) => formatOf(textMediaTypeOf(extension)!);
    expect(format('md')).toBe('Markdown');
    expect(format('MARKDOWN')).toBe('Markdown');
    expect(format('csv')).toBe('CSV');
    expect(format('json')).toBe('JSON');
    expect(format('html')).toBe('HTML');
    expect(format('htm')).toBe('HTML');
    for (const extension of ['txt', 'py', 'sh', 'ts', 'yaml', 'srt', 'tsv', 'jsonl', 'xml']) {
      expect(format(extension), extension).toBe('TXT');
    }
  });
});

describe('大小的写法', () => {
  it('不到 1 KB 写 B；不到 10 KB 带一位小数；不到 1 MB 取整的 KB；再大写 MB，一位小数；KB、MB 末尾的 .0 都去掉', () => {
    expect(formatSize(0)).toBe('0 B');
    expect(formatSize(860)).toBe('860 B');
    expect(formatSize(1023)).toBe('1023 B');
    expect(formatSize(1024)).toBe('1 KB');
    expect(formatSize(3277)).toBe('3.2 KB');
    expect(formatSize(3072)).toBe('3 KB');
    // 3.04 KB：一位小数是 3.0，去掉 .0
    expect(formatSize(Math.round(3.04 * 1024))).toBe('3 KB');
    expect(formatSize(Math.round(9.94 * 1024))).toBe('9.9 KB');
    expect(formatSize(10 * 1024)).toBe('10 KB');
    expect(formatSize(220 * 1024 + 300)).toBe('220 KB');
    expect(formatSize(1024 * 1024)).toBe('1 MB');
    expect(formatSize(Math.round(12.4 * 1024 * 1024))).toBe('12.4 MB');
    expect(formatSize(3 * 1024 * 1024)).toBe('3 MB');
    expect(formatSize(50 * 1024 * 1024)).toBe('50 MB');
  });

  it('四舍五入进到下一档时照下一档写', () => {
    // 9.96 KB：一位小数是 10.0，照取整写
    expect(formatSize(Math.round(9.96 * 1024))).toBe('10 KB');
    // 1023.6 KB：取整是 1024，照 MB 写
    expect(formatSize(Math.round(1023.6 * 1024))).toBe('1 MB');
    expect(formatSize(1024 * 1024 - 1)).toBe('1 MB');
    // 1023.4 KB：取整是 1023，仍写 KB
    expect(formatSize(Math.round(1023.4 * 1024))).toBe('1023 KB');
    // 2.96 MB：一位小数是 3.0
    expect(formatSize(Math.round(2.96 * 1024 * 1024))).toBe('3 MB');
  });
});

describe('结果里一个文件的那一行', () => {
  it('send_file：种类、文件名、格式、宽高（只有图片，读得出时）、大小', () => {
    expect(
      fileLine({
        name: 'cat.jpg',
        mediaType: 'image/jpeg',
        category: 'image',
        bytes: 220 * 1024,
        width: 1280,
        height: 960,
      }),
    ).toBe('图片 cat.jpg（JPEG，1280×960，220 KB）');
    expect(
      fileLine({
        name: 'fun.gif',
        mediaType: 'image/gif',
        category: 'image',
        bytes: 900,
        width: 10,
        height: 20,
      }),
    ).toBe('动图 fun.gif（GIF，10×20，900 B）');
    expect(
      fileLine({ name: 'x.png', mediaType: 'image/png', category: 'image', bytes: 2048 }),
    ).toBe('图片 x.png（PNG，2 KB）');
    expect(
      fileLine({
        name: 'clip.mp4',
        mediaType: 'video/mp4',
        category: 'video',
        bytes: Math.round(12.4 * 1024 * 1024),
        width: 1080,
        height: 1920,
      }),
    ).toBe('视频 clip.mp4（MP4，12.4 MB）');
    // 视频读得出宽高也不写（按种类判断）
    expect(
      fileLine({
        name: 'old.mov',
        mediaType: 'video/quicktime',
        category: 'video',
        bytes: 3000,
        width: 640,
        height: 480,
      }),
    ).toBe('视频 old.mov（MOV，2.9 KB）');
    expect(
      fileLine({
        name: '报告.ods',
        mediaType: 'application/vnd.oasis.opendocument.spreadsheet',
        category: 'document',
        bytes: 5000,
      }),
    ).toBe('文档 报告.ods（OpenDocument 表格，4.9 KB）');
    expect(
      fileLine({ name: 'a.zip', mediaType: 'application/zip', category: 'archive', bytes: 10 }),
    ).toBe('压缩包 a.zip（ZIP，10 B）');
    expect(
      fileLine({ name: 'data.csv', mediaType: 'text/csv', category: 'text', bytes: 1126 }),
    ).toBe('文档 data.csv（CSV，1.1 KB）');
  });

  it('send_text_file：文件名、格式、大小', () => {
    expect(textFileLine({ name: '方案.md', mediaType: 'text/markdown', bytes: 3277 })).toBe(
      '方案.md（Markdown，3.2 KB）',
    );
    expect(textFileLine({ name: '数据.csv', mediaType: 'text/csv', bytes: 1126 })).toBe(
      '数据.csv（CSV，1.1 KB）',
    );
    expect(textFileLine({ name: 'run.sh', mediaType: 'text/plain', bytes: 12 })).toBe(
      'run.sh（TXT，12 B）',
    );
  });
});
