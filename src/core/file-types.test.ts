import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { APICallError, simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createConversation,
  createMemoryFileStore,
  defineTool,
  fileTypeOf,
  fileTypeOfUrl,
  fileTypes,
  fileTypesMatching,
  imageMediaTypeOf,
  installTools,
  isStickerMotion,
  isSupportedImage,
  isSupportedImageType,
  openFileStore,
  stickerMotionKindOf,
  TextAndImages,
  type Conversation,
  type FileStore,
  type InstalledTool,
  type Message,
  type NewFile,
} from './index.js';
import {
  assertImage,
  imageUrlOf,
  inlineFiles,
  isStorableFile,
  isUtf8Text,
  matchesSignature,
} from './files.js';
import { testPrompts } from './test-prompts.js';
import { fixedSettings, finish, answer, readAll, type StreamPart } from './test-kit.js';
import { createMemoryStore } from './storage/memory.js';

// 文件存储收图片以外的类型（ADR-0024）：类型的表、核对内容、地址；原来只认图片的地方照旧只认图片

const opened: Conversation[] = [];
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const conversation of opened.splice(0)) await conversation.close();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'luolicore-file-types-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0));
const bytes = (...parts: Array<number[] | string>) =>
  Uint8Array.from(parts.flatMap((part) => (typeof part === 'string' ? ascii(part) : part)));
const utf8 = (text: string) => new TextEncoder().encode(text);
const u32 = (value: number) => [
  value >>> 24,
  (value >> 16) & 0xff,
  (value >> 8) & 0xff,
  value & 0xff,
];

/** ftyp 盒子：主品牌、兼容品牌，后面接一点别的数据 */
const ftyp = (major: string, ...compatible: string[]) =>
  bytes(
    u32(16 + compatible.length * 4),
    'ftyp',
    major,
    [0, 0, 2, 0],
    ...compatible,
    [0, 0, 0, 8],
    'free',
  );

/** EBML 头，文档类型是 docType */
const ebml = (docType: string) =>
  bytes(
    [0x1a, 0x45, 0xdf, 0xa3, 0x80 | (23 + docType.length)],
    [
      0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81, 0x01, 0x42, 0xf2, 0x81, 0x04, 0x42, 0xf3, 0x81,
      0x08,
    ],
    [0x42, 0x82, 0x80 | docType.length],
    docType,
    [0x42, 0x87, 0x81, 0x02],
  );

const pk = bytes([0x50, 0x4b, 0x03, 0x04, 0x14, 0, 0, 0], '[Content_Types].xml');
const ole = bytes([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]);
const gzip = bytes([0x1f, 0x8b, 0x08, 0, 0, 0, 0, 0, 0, 3]);

/** 每种类型一份内容对得上的样本（只有文件头，后面随意） */
const samples: Record<string, Uint8Array> = {
  'image/jpeg': bytes([0xff, 0xd8, 0xff, 0xe0, 1, 2]),
  'image/png': bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]),
  'image/webp': bytes('RIFF', [0x24, 0, 0, 0], 'WEBPVP8 '),
  'image/gif': bytes('GIF89a', [1, 2]),
  'video/mp4': ftyp('isom', 'isom', 'iso2', 'avc1', 'mp41'),
  'video/webm': ebml('webm'),
  'video/quicktime': ftyp('qt  ', 'qt  '),
  'audio/mpeg': bytes('ID3', [4, 0, 0, 0, 0, 0, 0]),
  'audio/mp4': ftyp('M4A ', 'M4A ', 'mp42', 'isom'),
  'audio/ogg': bytes('OggS', [0, 2, 0, 0]),
  'audio/wav': bytes('RIFF', [0x24, 0, 0, 0], 'WAVEfmt '),
  'audio/flac': bytes('fLaC', [0, 0, 0, 0x22]),
  'application/pdf': bytes('%PDF-1.7\n%âãÏÓ'),
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': pk,
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': pk,
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': pk,
  'application/msword': ole,
  'application/vnd.ms-excel': ole,
  'application/vnd.ms-powerpoint': ole,
  'application/vnd.oasis.opendocument.text': pk,
  'application/vnd.oasis.opendocument.spreadsheet': pk,
  'application/vnd.oasis.opendocument.presentation': pk,
  'application/zip': pk,
  'text/plain': utf8('print("你好")\n'),
  'text/markdown': utf8('# 标题\n\n正文'),
  'text/csv': utf8('名字,年龄\n小明,12\n'),
  'application/json': utf8('{"a":1}'),
  'text/html': utf8('<!doctype html><p>你好</p>'),
};

describe('类型的表', () => {
  it('每种类型有一份样本；媒体类型、扩展名各不相同；大类只有六种', () => {
    expect(Object.keys(samples).sort()).toEqual(fileTypes.map((type) => type.mediaType).sort());
    expect(new Set(fileTypes.map((type) => type.mediaType)).size).toBe(fileTypes.length);
    expect(new Set(fileTypes.map((type) => type.extension)).size).toBe(fileTypes.length);
    expect(new Set(fileTypes.map((type) => type.category))).toEqual(
      new Set(['image', 'video', 'audio', 'document', 'archive', 'text']),
    );
  });

  it('扩展名与大类照约定', () => {
    const table = Object.fromEntries(
      fileTypes.map((type) => [type.mediaType, `${type.extension} ${type.category}`]),
    );
    expect(table).toEqual({
      'image/jpeg': 'jpg image',
      'image/png': 'png image',
      'image/webp': 'webp image',
      'image/gif': 'gif image',
      'video/mp4': 'mp4 video',
      'video/webm': 'webm video',
      'video/quicktime': 'mov video',
      'audio/mpeg': 'mp3 audio',
      'audio/mp4': 'm4a audio',
      'audio/ogg': 'ogg audio',
      'audio/wav': 'wav audio',
      'audio/flac': 'flac audio',
      'application/pdf': 'pdf document',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx document',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx document',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx document',
      'application/msword': 'doc document',
      'application/vnd.ms-excel': 'xls document',
      'application/vnd.ms-powerpoint': 'ppt document',
      'application/vnd.oasis.opendocument.text': 'odt document',
      'application/vnd.oasis.opendocument.spreadsheet': 'ods document',
      'application/vnd.oasis.opendocument.presentation': 'odp document',
      'application/zip': 'zip archive',
      'text/plain': 'txt text',
      'text/markdown': 'md text',
      'text/csv': 'csv text',
      'application/json': 'json text',
      'text/html': 'html text',
    });
  });

  it('别名和原型链上的名字不认', () => {
    for (const name of [
      'audio/x-wav',
      'audio/x-flac',
      'audio/mp3',
      'image/jpg',
      'constructor',
      '',
    ]) {
      expect(fileTypeOf(name), name).toBeUndefined();
      expect(isStorableFile({ data: samples['audio/wav']!, mediaType: name })).toBe(false);
    }
  });
});

describe('核对内容', () => {
  it('每份样本对得上自己的类型', () => {
    for (const [mediaType, data] of Object.entries(samples)) {
      expect(isStorableFile({ data, mediaType }), mediaType).toBe(true);
      expect(matchesSignature(data, fileTypeOf(mediaType)!.signature)).toBe(true);
    }
  });

  it('PK 头对上 ZIP、Office 的新格式和 OpenDocument，分不出是哪一种；OLE 头对上 Office 的旧格式', () => {
    expect(fileTypesMatching(pk).map((type) => type.extension)).toEqual([
      'docx',
      'xlsx',
      'pptx',
      'odt',
      'ods',
      'odp',
      'zip',
    ]);
    // 空的 ZIP、分卷的 ZIP 也是 ZIP
    expect(matchesSignature(bytes([0x50, 0x4b, 0x05, 0x06]), 'zip')).toBe(true);
    expect(matchesSignature(bytes([0x50, 0x4b, 0x07, 0x08]), 'zip')).toBe(true);
    expect(matchesSignature(bytes([0x50, 0x4b, 0x03]), 'zip')).toBe(false);
    expect(fileTypesMatching(ole).map((type) => type.extension)).toEqual(['doc', 'xls', 'ppt']);
  });

  it('MP4、M4A 看 ftyp 的品牌（主品牌或兼容品牌）；QuickTime 是 qt 品牌；别的 ftyp 不算', () => {
    expect(fileTypesMatching(ftyp('isom', 'isom')).map((type) => type.extension)).toEqual([
      'mp4',
      'm4a',
    ]);
    expect(matchesSignature(ftyp('mp42', 'mp42', 'isom'), 'iso-media')).toBe(true);
    // 主品牌不认识、兼容品牌里有 isom
    expect(matchesSignature(ftyp('XYZW', 'isom'), 'iso-media')).toBe(true);
    // QuickTime 只有 qt 品牌：不是 MP4
    expect(fileTypesMatching(ftyp('qt  ', 'qt  ')).map((type) => type.extension)).toEqual(['mov']);
    // HEIF 图片、3GPP 都是 ftyp，但不是这几种
    expect(fileTypesMatching(ftyp('heic', 'mif1', 'heic'))).toEqual([]);
    expect(fileTypesMatching(ftyp('3gp5', '3gp5'))).toEqual([]);
    // ftyp 不在偏移 4、文件太短
    expect(matchesSignature(bytes([0, 0, 0, 0x18], 'free', 'isom'), 'iso-media')).toBe(false);
    expect(matchesSignature(bytes([0, 0, 0, 0x18], 'ftyp'), 'iso-media')).toBe(false);
  });

  it('WebM 是 EBML 头加 webm 文档类型；Matroska（mkv）不算', () => {
    expect(matchesSignature(ebml('webm'), 'webm')).toBe(true);
    expect(matchesSignature(ebml('matroska'), 'webm')).toBe(false);
    expect(matchesSignature(bytes([0x1a, 0x45, 0xdf]), 'webm')).toBe(false);
  });

  it('MP3 是 ID3v2 标签的头或 MPEG 音频的帧头；AAC 的 ADTS 头、保留值不算', () => {
    // MPEG-1 第三层，128 kbps，44.1 kHz
    expect(matchesSignature(bytes([0xff, 0xfb, 0x90, 0x64]), 'mp3')).toBe(true);
    // MPEG-2 第三层
    expect(matchesSignature(bytes([0xff, 0xf3, 0x48, 0xc4]), 'mp3')).toBe(true);
    // ADTS：层是 00
    expect(matchesSignature(bytes([0xff, 0xf1, 0x50, 0x80]), 'mp3')).toBe(false);
    // 版本是保留值 01
    expect(matchesSignature(bytes([0xff, 0xeb, 0x90, 0x64]), 'mp3')).toBe(false);
    // 码率 1111、采样率 11
    expect(matchesSignature(bytes([0xff, 0xfb, 0xf0, 0x64]), 'mp3')).toBe(false);
    expect(matchesSignature(bytes([0xff, 0xfb, 0x9c, 0x64]), 'mp3')).toBe(false);
    expect(matchesSignature(bytes([0xff, 0xfb]), 'mp3')).toBe(false);
  });

  it('ID3v2 的头：主版本 2 到 4、修订号不是 0xFF、标志的低 4 位是 0、大小字节的最高位都是 0；开头碰巧是「ID3」的文本不算', () => {
    // 主版本、修订号、标志、四个大小字节
    const id3 = (...rest: number[]) => bytes('ID3', rest);
    expect(matchesSignature(id3(2, 0, 0, 0, 0, 0, 0), 'mp3')).toBe(true);
    expect(matchesSignature(id3(3, 0, 0x80, 0, 0, 0x02, 0x7f), 'mp3')).toBe(true);
    expect(matchesSignature(id3(4, 1, 0xf0, 0x7f, 0x7f, 0x7f, 0x7f), 'mp3')).toBe(true);
    // 主版本不对
    expect(matchesSignature(id3(1, 0, 0, 0, 0, 0, 0), 'mp3')).toBe(false);
    expect(matchesSignature(id3(5, 0, 0, 0, 0, 0, 0), 'mp3')).toBe(false);
    // 修订号 0xFF、标志的低 4 位不是 0、大小字节的最高位是 1
    expect(matchesSignature(id3(3, 0xff, 0, 0, 0, 0, 0), 'mp3')).toBe(false);
    expect(matchesSignature(id3(3, 0, 0x01, 0, 0, 0, 0), 'mp3')).toBe(false);
    expect(matchesSignature(id3(3, 0, 0, 0, 0x80, 0, 0), 'mp3')).toBe(false);
    // 不满 10 字节
    expect(matchesSignature(id3(3, 0, 0, 0, 0, 0), 'mp3')).toBe(false);
    // 开头是「ID3」的文本：是文本，不是 MP3
    const text = utf8('ID3 tags only, nothing else');
    expect(matchesSignature(text, 'mp3')).toBe(false);
    expect(fileTypesMatching(text).map((type) => type.mediaType)).toContain('text/plain');
    expect(fileTypesMatching(text).map((type) => type.mediaType)).not.toContain('audio/mpeg');
  });

  it('RIFF 头：WAVE 是 WAV，WEBP 是 WebP，互不相认', () => {
    expect(fileTypesMatching(samples['audio/wav']!).map((type) => type.mediaType)).toEqual([
      'audio/wav',
    ]);
    expect(fileTypesMatching(samples['image/webp']!).map((type) => type.mediaType)).toEqual([
      'image/webp',
    ]);
  });

  it('文本：合法的 UTF-8、不含 NUL；对上全部五种文本', () => {
    expect(isUtf8Text(utf8('中文、emoji 😀、\t制表符\r\n'))).toBe(true);
    // 带 BOM 也是合法的 UTF-8
    expect(isUtf8Text(bytes([0xef, 0xbb, 0xbf], 'abc'))).toBe(true);
    // 不完整的多字节序列、GBK 的「你好」、超长编码、代理项、NUL
    for (const data of [
      bytes([0xe4, 0xbd]),
      bytes([0xc4, 0xe3, 0xba, 0xc3]),
      bytes([0xc0, 0xaf]),
      bytes([0xed, 0xa0, 0x80]),
      bytes('a', [0], 'b'),
    ]) {
      expect(isUtf8Text(data)).toBe(false);
    }
    expect(fileTypesMatching(utf8('a,b\n1,2')).map((type) => type.extension)).toEqual([
      'txt',
      'md',
      'csv',
      'json',
      'html',
    ]);
    // 二进制的文件头不是文本
    expect(isUtf8Text(samples['image/png']!)).toBe(false);
    expect(isUtf8Text(ole)).toBe(false);
  });

  it('内容对不上声明的类型：文件头不符、比文件头短、空的', () => {
    const text = utf8('这其实是一段文字');
    for (const type of fileTypes.filter((type) => type.category !== 'text')) {
      expect(isStorableFile({ data: text, mediaType: type.mediaType }), type.mediaType).toBe(false);
      expect(isStorableFile({ data: new Uint8Array(), mediaType: type.mediaType })).toBe(false);
      const sample = samples[type.mediaType]!;
      expect(isStorableFile({ data: sample.subarray(0, 2), mediaType: type.mediaType })).toBe(
        false,
      );
    }
    expect(
      isStorableFile({ data: samples['application/pdf']!, mediaType: 'application/zip' }),
    ).toBe(false);
  });
});

describe.each([
  ['目录', async () => openFileStore(join(await tempDir(), 'files'))],
  ['内存', async () => createMemoryFileStore()],
])('文件存储收新的类型（%s）', (_name, openStore) => {
  it('每种类型存得进、读得出；地址的扩展名照表；has 为 true；按地址认回类型', async () => {
    const store = await openStore();

    for (const type of fileTypes) {
      const data = samples[type.mediaType]!;
      const url = await store.save({ data, mediaType: type.mediaType });

      expect(url).toMatch(new RegExp(`^luoli-file:[0-9a-f]{64}\\.${type.extension}$`));
      expect(await store.read(url)).toEqual(data);
      expect(await store.has(url)).toBe(true);
      expect(fileTypeOfUrl(url)).toEqual(type);
    }
  });

  it('动态贴纸的 .tgs：存得进、读得出、按地址认得回类型；内容不是 gzip 的存不进', async () => {
    const store = await openStore();
    const mediaType = 'application/x-tgsticker';
    const url = await store.save({ data: gzip, mediaType });

    expect(url).toMatch(/^luoli-file:[0-9a-f]{64}\.tgs$/);
    expect(await store.read(url)).toEqual(gzip);
    expect(await store.has(url)).toBe(true);
    expect(fileTypeOfUrl(url)).toMatchObject({ mediaType, extension: 'tgs' });
    await expect(store.save({ data: utf8('{"v":"5.5.2"}'), mediaType })).rejects.toThrow(
      '文件内容与媒体类型不符',
    );
  });

  it('同样的字节存成不同的文本类型：各是各的地址', async () => {
    const store = await openStore();
    const data = utf8('# 标题');

    const md = await store.save({ data, mediaType: 'text/markdown' });
    const txt = await store.save({ data, mediaType: 'text/plain' });

    expect(md.replace(/\.md$/, '')).toBe(txt.replace(/\.txt$/, ''));
    expect(md).not.toBe(txt);
  });

  it('文件头不对的、不是合法 UTF-8 的文本存不进', async () => {
    const store = await openStore();
    const rejected: NewFile[] = [
      { data: utf8('不是 PDF'), mediaType: 'application/pdf' },
      { data: samples['image/png']!, mediaType: 'video/mp4' },
      { data: ebml('matroska'), mediaType: 'video/webm' },
      { data: bytes([0xff, 0xf1, 0x50, 0x80]), mediaType: 'audio/mpeg' },
      { data: bytes([0xc4, 0xe3, 0xba, 0xc3]), mediaType: 'text/plain' },
      { data: bytes('{"a":', [0], '}'), mediaType: 'application/json' },
    ];

    for (const file of rejected) {
      await expect(store.save(file), file.mediaType).rejects.toThrow('文件内容与媒体类型不符');
    }
    await expect(
      store.save({ data: utf8('MZ'), mediaType: 'application/x-msdownload' }),
    ).rejects.toThrow('不支持的文件类型');
  });

  it('地址：扩展名不在表里、带路径、不是这个格式的读不到，也认不出类型', async () => {
    const store = await openStore();
    const url = await store.save({
      data: samples['application/pdf']!,
      mediaType: 'application/pdf',
    });
    const hash = url.slice('luoli-file:'.length, -'.pdf'.length);

    for (const bad of [
      `luoli-file:${hash}.exe`,
      `luoli-file:${hash}.PDF`,
      `luoli-file:${hash}.pdf.png`,
      `luoli-file:../${hash}.pdf`,
      `luoli-file:${hash.slice(1)}.pdf`,
      `https://example.com/${hash}.pdf`,
    ]) {
      expect(await store.read(bad), bad).toBeUndefined();
      expect(await store.has(bad)).toBe(false);
      expect(fileTypeOfUrl(bad)).toBeUndefined();
    }
  });
});

describe('目录里的新类型', () => {
  it('<哈希>.<扩展名>，不留临时文件', async () => {
    const dir = join(await tempDir(), 'files');
    const store = openFileStore(dir);

    await store.save({ data: samples['application/pdf']!, mediaType: 'application/pdf' });
    await store.save({ data: samples['video/mp4']!, mediaType: 'video/mp4' });
    await store.save({ data: samples['text/csv']!, mediaType: 'text/csv' });

    const names = (await readdir(dir)).sort();
    expect(names).toHaveLength(3);
    expect(names.every((name) => /^[0-9a-f]{64}\.(pdf|mp4|csv)$/.test(name))).toBe(true);
  });
});

describe('贴纸的原文件', () => {
  it('只收 .tgs 和 WebM，内容要对得上；按地址认出怎么播，别的类型没有', async () => {
    const tgs = { data: gzip, mediaType: 'application/x-tgsticker' };
    const webm = { data: samples['video/webm']!, mediaType: 'video/webm' };
    const mp4 = { data: samples['video/mp4']!, mediaType: 'video/mp4' };
    expect([tgs, webm, mp4].map(isStickerMotion)).toEqual([true, true, false]);
    expect(isStickerMotion({ ...tgs, data: webm.data })).toBe(false);
    expect(isStickerMotion({ ...webm, data: gzip })).toBe(false);

    const store = createMemoryFileStore();
    const kinds = await Promise.all(
      [tgs, webm, mp4].map(async (file) => stickerMotionKindOf(await store.save(file))),
    );
    expect(kinds).toEqual(['lottie', 'video', undefined]);
    expect(stickerMotionKindOf('https://example.com/a.tgs')).toBeUndefined();
  });

  it('gzip 不算进内容对得上的类型，也不算图片：别处遇到 gzip 文件照旧认不出', () => {
    expect(fileTypesMatching(gzip)).toEqual([]);
    expect(isSupportedImage({ data: gzip, mediaType: 'application/x-tgsticker' })).toBe(false);
    expect(isSupportedImageType('application/x-tgsticker')).toBe(false);
  });
});

describe('原来只认图片的地方照旧只认图片', () => {
  it('图片的几个判断只认图片：别的类型的内容对得上也不算', async () => {
    const store = createMemoryFileStore();
    for (const type of fileTypes) {
      const file = { data: samples[type.mediaType]!, mediaType: type.mediaType };
      const image = type.category === 'image';
      expect(isSupportedImageType(type.mediaType), type.mediaType).toBe(image);
      expect(isSupportedImage(file)).toBe(image);
      expect(imageUrlOf(file) !== undefined).toBe(image);
      expect(imageMediaTypeOf(await store.save(file))).toBe(image ? type.mediaType : undefined);
      if (image) expect(() => assertImage(file)).not.toThrow();
      else expect(() => assertImage(file)).toThrow(`不支持的文件类型：${type.mediaType}`);
    }
    expect(() => assertImage({ data: utf8('x'), mediaType: 'image/png' })).toThrow(
      '文件内容与媒体类型不符：image/png',
    );
  });

  it('inlineFiles：文件存储里有的 PDF 也不换成 data URL，当作读不到', async () => {
    const store = createMemoryFileStore();
    const pdf = await store.save({
      data: samples['application/pdf']!,
      mediaType: 'application/pdf',
    });
    const missing: string[] = [];

    const inlined = await inlineFiles(
      {
        id: 'm1',
        role: 'user',
        parts: [
          { type: 'text', text: '看' },
          { type: 'file', mediaType: 'application/pdf', url: pdf },
        ],
      },
      store,
      (url) => missing.push(url),
    );

    expect(inlined.parts).toEqual([
      { type: 'text', text: '看' },
      { type: 'text', text: '[图片已丢失]' },
    ]);
    expect(missing).toEqual([pdf]);
  });

  describe('会话', () => {
    const alice = { id: 'u-alice', name: 'Alice' };
    const callSnap: StreamPart[] = [
      { type: 'tool-call', toolCallId: 'call-snap', toolName: 'snap', input: '{}' },
      finish('tool-calls'),
    ];

    function model(...replies: Array<StreamPart[] | Error>) {
      let index = 0;
      return new MockLanguageModelV4({
        doStream: async () => {
          const next = replies[index++] ?? answer('好');
          if (next instanceof Error) throw next;
          return { stream: simulateReadableStream({ chunks: next }) };
        },
      });
    }

    function setup(
      languageModel: MockLanguageModelV4,
      fileStore: FileStore,
      tools: InstalledTool[] = [],
    ) {
      const store = createMemoryStore();
      const conversation = createConversation({
        settings: fixedSettings({ model: languageModel }),
        prompts: testPrompts('你是测试助手'),
        store,
        fileStore,
        conversationId: 'c1',
        tools,
      });
      opened.push(conversation);
      return { conversation, store };
    }

    it('append：PDF 照旧报错、不写入；引用文件存储里的 PDF 的消息发给模型时是「[图片已丢失]」', async () => {
      const fileStore = createMemoryFileStore();
      const pdf = { data: samples['application/pdf']!, mediaType: 'application/pdf' };
      const languageModel = model(answer('好'));
      const { conversation, store } = setup(languageModel, fileStore);

      await expect(
        conversation.append({ author: alice, text: '文件', files: [pdf] }),
      ).rejects.toThrow('不支持的文件类型：application/pdf');
      expect(await store.list()).toEqual([]);
      expect(fileStore.names()).toEqual([]);

      const url = await fileStore.save(pdf);
      await conversation.append({
        author: alice,
        text: '看',
        files: [{ url, mediaType: 'application/pdf' }],
      });
      await readAll(conversation.reply());

      const request = JSON.stringify(languageModel.doStreamCalls[0]!.prompt);
      expect(request).toContain('[图片已丢失]');
      expect(request).not.toContain(Buffer.from(pdf.data).toString('base64'));
      expect(request).not.toContain('application/pdf');
    });

    it('引用 PDF 的消息被拒收（400）：PDF 不算可疑的图片，不换占位重试', async () => {
      const fileStore = createMemoryFileStore();
      const url = await fileStore.save({
        data: samples['application/pdf']!,
        mediaType: 'application/pdf',
      });
      const rejected = new APICallError({
        message: 'bad request',
        url: 'http://fake.test/v1/chat/completions',
        requestBodyValues: {},
        statusCode: 400,
        isRetryable: false,
      });
      const languageModel = model(rejected, answer('好'));
      const { conversation, store } = setup(languageModel, fileStore);
      await conversation.append({ author: alice, files: [{ url, mediaType: 'application/pdf' }] });

      const chunks = await readAll(conversation.reply());

      expect(chunks.some((chunk) => chunk.type === 'error')).toBe(true);
      expect(languageModel.doStreamCalls).toHaveLength(1);
      expect((await store.list())[0]?.metadata?.unreadableFiles).toBeUndefined();
    });

    it('工具结果里的 PDF 照旧存不了：换成「[图片无法保存：类型]」，文件存储里没有它', async () => {
      const fileStore = createMemoryFileStore();
      const pdf = { data: samples['application/pdf']!, mediaType: 'application/pdf' };
      const snap = defineTool({
        name: 'snap',
        description: '截一张图',
        input: z.object({}),
        execute: async () => new TextAndImages({ text: '文件', images: [pdf] }),
      });
      const languageModel = model(callSnap, answer('好'));
      const { conversation } = setup(languageModel, fileStore, installTools([snap], {}).tools);
      await conversation.append({ author: alice, text: '截图' });

      await readAll(conversation.reply());

      const tool = languageModel.doStreamCalls[1]!.prompt.find(
        (message) => message.role === 'tool',
      );
      expect(tool?.content).toMatchObject([
        {
          type: 'tool-result',
          output: {
            type: 'content',
            value: [
              { type: 'text', text: '文件' },
              { type: 'text', text: '[图片无法保存：application/pdf]' },
            ],
          },
        },
      ]);
      expect(fileStore.names()).toEqual([]);
    });

    it('历史里的工具结果有一张指向 PDF 的「图片」：交给模型的是「[图片已丢失]」，真的图片照常', async () => {
      const fileStore = createMemoryFileStore();
      const pdf = await fileStore.save({
        data: samples['application/pdf']!,
        mediaType: 'application/pdf',
      });
      const png = samples['image/png']!;
      const image = await fileStore.save({ data: png, mediaType: 'image/png' });
      const snap = defineTool({
        name: 'snap',
        description: '截一张图',
        input: z.object({}),
        execute: async () => '不会被调用',
      });
      const languageModel = model(answer('好'));
      const { conversation, store } = setup(
        languageModel,
        fileStore,
        installTools([snap], {}).tools,
      );
      // 现有的代码写不出这样的结果，直接写进历史
      await store.add({
        id: 'old-reply',
        role: 'assistant',
        metadata: { createdAt: '2026-10-30T06:00:00.000Z' },
        parts: [
          { type: 'step-start' },
          {
            type: 'tool-snap',
            toolCallId: 'old',
            state: 'output-available',
            input: {},
            output: {
              type: 'luoli-content',
              parts: [
                { type: 'image', url: pdf, mediaType: 'application/pdf', bytes: 10 },
                { type: 'image', url: image, mediaType: 'image/png', bytes: png.length },
              ],
            },
          },
          { type: 'text', text: '看过了', state: 'done' },
        ],
      } as Message);
      await conversation.append({ author: alice, text: '再说说' });

      await readAll(conversation.reply());

      const tool = languageModel.doStreamCalls[0]!.prompt.find(
        (message) => message.role === 'tool',
      );
      expect(tool?.content).toMatchObject([
        {
          type: 'tool-result',
          output: {
            type: 'content',
            value: [
              { type: 'text', text: '[图片已丢失]' },
              { type: 'file', mediaType: 'image/png', data: { type: 'data', data: png } },
            ],
          },
        },
      ]);
      expect(JSON.stringify(languageModel.doStreamCalls[0]!.prompt)).not.toContain(
        'application/pdf',
      );
    });
  });
});
