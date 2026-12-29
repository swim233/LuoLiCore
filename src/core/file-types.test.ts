import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createConversation,
  createMemoryFileStore,
  fileTypeOfUrl,
  fileTypes,
  fileTypesMatching,
  imageMediaTypeOf,
  isStickerMotion,
  isSupportedImage,
  isSupportedImageType,
  openFileStore,
  stickerMotionKindOf,
  type Conversation,
  type FileStore,
} from './index.js';
import { assertImage, imageUrlOf, isStorableFile, isUtf8Text, matchesSignature } from './files.js';
import { testPrompts } from './test-prompts.js';
import { fixedSettings, answer, readAll, type StreamPart } from './test-kit.js';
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

describe('核对内容', () => {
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

describe('文件存储收新的类型（目录）', () => {
  const openStore = async () => openFileStore(join(await tempDir(), 'files'));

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

  describe('会话', () => {
    const alice = { id: 'u-alice', name: 'Alice' };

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

    function setup(languageModel: MockLanguageModelV4, fileStore: FileStore) {
      const store = createMemoryStore();
      const conversation = createConversation({
        settings: fixedSettings({ model: languageModel }),
        prompts: testPrompts('你是测试助手'),
        store,
        fileStore,
        conversationId: 'c1',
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
  });
});
