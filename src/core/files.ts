import { isUtf8 } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { missingImage, unreadableImage, type Message } from './message.js';

/**
 * 按内容存一份的文件：群友发的图片、动态和视频贴纸的原文件、工具结果里的图片、网页会话里她发的文件（ADR-0005、
 * ADR-0024）。消息里只存 `luoli-file:<哈希>.<扩展名>` 地址。能存的类型见 fileTypes，另外收 .tgs（见 tgsType）
 */
export type FileStore = {
  /**
   * 保存文件，返回地址。同样的内容只存一份。不支持的媒体类型、内容与媒体类型不符
   * （伪造或损坏的文件）时抛错
   */
  save(file: NewFile): Promise<string>;
  /** 读取地址指向的文件；文件不存在（或地址不是本存储的格式）时返回 undefined */
  read(url: string): Promise<Uint8Array | undefined>;
  /** 地址指向的文件在不在；不读内容。地址不是本存储的格式时为 false */
  has(url: string): Promise<boolean>;
  /** 地址指向的文件有多少字节；不读内容。文件不存在（或地址不是本存储的格式）时返回 undefined */
  size(url: string): Promise<number | undefined>;
  /**
   * 按范围读（ADR-0024，取文件的接口用）：range 的 start、end 都含在内（同 HTTP 的 Range），不给时是整个文件。
   * 边读边给，一次只读一小块，不把整个文件读进内存；没有人在读的时候不占着打开的文件，不读了、不取消都行。
   * 文件不存在（或地址不是本存储的格式）时返回 undefined；范围不在文件里（start 大于 end、end 不小于文件的
   * 大小、不是非负整数）时抛 RangeError，先用 size 核对。返回以后文件才没了的，流以错误结束
   */
  stream(url: string, range?: ByteRange): Promise<ReadableStream<Uint8Array> | undefined>;
};

/** 一段字节：start、end 都含在内（同 HTTP 的 Range） */
export type ByteRange = { start: number; end: number };

export type NewFile = { data: Uint8Array; mediaType: string };

/** 已经在文件存储里的文件（如网页先上传好的图片）：只有地址与媒体类型 */
export type FileRef = { url: string; mediaType: string };

const scheme = 'luoli-file:';

/** 文件的大类 */
export type FileCategory =
  'image' | 'video' | 'audio' | 'document' | 'archive' | 'text' | 'sticker';

/**
 * 内容的特征（怎么核对内容）。同一种特征可能对应几种类型：zip 是 ZIP、Office 的新格式和 OpenDocument，
 * iso-media 是 MP4 和 M4A，ole 是 Office 的旧格式，text 是各种文本。文件存储只核对内容对得上声明的
 * 类型的特征，不分辨是其中哪一种
 */
export type FileSignature =
  | 'jpeg'
  | 'png'
  | 'webp'
  | 'gif'
  | 'iso-media'
  | 'quicktime'
  | 'webm'
  | 'mp3'
  | 'ogg'
  | 'wav'
  | 'flac'
  | 'pdf'
  | 'zip'
  | 'gzip'
  | 'ole'
  | 'text';

/** 文件存储能存的一种类型 */
export type FileType = {
  /** 媒体类型（IANA 的标准写法；别名不认） */
  readonly mediaType: string;
  /** 文件存储里的扩展名，一种类型一个，各不相同 */
  readonly extension: string;
  readonly category: FileCategory;
  readonly signature: FileSignature;
};

/**
 * 文件存储能存的类型（贴纸专用的 .tgs 不在里面，见 tgsType）。媒体类型、扩展名都各不相同：按地址的扩展名换回媒体类型时一一对应。
 * 她写的代码文件存成 text/plain
 */
export const fileTypes: readonly FileType[] = Object.freeze(
  (
    [
      ['image/jpeg', 'jpg', 'image', 'jpeg'],
      ['image/png', 'png', 'image', 'png'],
      ['image/webp', 'webp', 'image', 'webp'],
      ['image/gif', 'gif', 'image', 'gif'],
      ['video/mp4', 'mp4', 'video', 'iso-media'],
      ['video/webm', 'webm', 'video', 'webm'],
      ['video/quicktime', 'mov', 'video', 'quicktime'],
      ['audio/mpeg', 'mp3', 'audio', 'mp3'],
      ['audio/mp4', 'm4a', 'audio', 'iso-media'],
      ['audio/ogg', 'ogg', 'audio', 'ogg'],
      ['audio/wav', 'wav', 'audio', 'wav'],
      ['audio/flac', 'flac', 'audio', 'flac'],
      ['application/pdf', 'pdf', 'document', 'pdf'],
      [
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'docx',
        'document',
        'zip',
      ],
      [
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'xlsx',
        'document',
        'zip',
      ],
      [
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        'pptx',
        'document',
        'zip',
      ],
      ['application/msword', 'doc', 'document', 'ole'],
      ['application/vnd.ms-excel', 'xls', 'document', 'ole'],
      ['application/vnd.ms-powerpoint', 'ppt', 'document', 'ole'],
      ['application/vnd.oasis.opendocument.text', 'odt', 'document', 'zip'],
      ['application/vnd.oasis.opendocument.spreadsheet', 'ods', 'document', 'zip'],
      ['application/vnd.oasis.opendocument.presentation', 'odp', 'document', 'zip'],
      ['application/zip', 'zip', 'archive', 'zip'],
      ['text/plain', 'txt', 'text', 'text'],
      ['text/markdown', 'md', 'text', 'text'],
      ['text/csv', 'csv', 'text', 'text'],
      ['application/json', 'json', 'text', 'text'],
      ['text/html', 'html', 'text', 'text'],
    ] as const
  ).map(([mediaType, extension, category, signature]) =>
    Object.freeze({ mediaType, extension, category, signature }),
  ),
);

/**
 * 动态贴纸的原文件（.tgs，gzip 压缩的 Lottie JSON）。只给贴纸用，所以不放进 fileTypes：send_file 照那张表认类型，
 * 放进去以后它遇到 gzip 文件的结果就变了
 */
const tgsType: FileType = Object.freeze({
  mediaType: 'application/x-tgsticker',
  extension: 'tgs',
  category: 'sticker',
  signature: 'gzip',
});

const storableTypes: readonly FileType[] = [...fileTypes, tgsType];

// 用 Map 查表：普通对象会把 constructor、__proto__ 等原型上的键也当成支持的类型
const byMediaType = new Map(storableTypes.map((type) => [type.mediaType, type]));
const byExtension = new Map(storableTypes.map((type) => [type.extension, type]));

/** 媒体类型对应的能存的类型；不能存时为 undefined */
export function fileTypeOf(mediaType: string): FileType | undefined {
  return byMediaType.get(mediaType);
}

/** 内容对不对得上这种特征（纯函数）。文件比文件头短时对不上 */
export function matchesSignature(data: Uint8Array, signature: FileSignature): boolean {
  return signatures[signature](data);
}

/** 内容对得上 fileTypes 里的哪些类型，按表的次序（如 PK 头对上 ZIP、Office 的新格式和 OpenDocument） */
export function fileTypesMatching(data: Uint8Array): FileType[] {
  const matched = new Map<FileSignature, boolean>();
  return fileTypes.filter((type) => {
    let result = matched.get(type.signature);
    if (result === undefined) {
      result = matchesSignature(data, type.signature);
      matched.set(type.signature, result);
    }
    return result;
  });
}

/** 能不能存进文件存储：媒体类型能存，且内容对得上它的特征 */
export function isStorableFile({ data, mediaType }: NewFile): boolean {
  const type = byMediaType.get(mediaType);
  return type !== undefined && matchesSignature(data, type.signature);
}

/** 文件存储地址指向的类型（按扩展名）；不是文件存储的地址时为 undefined */
export function fileTypeOfUrl(url: string): FileType | undefined {
  const name = nameIn(url);
  return name === undefined ? undefined : byExtension.get(name.slice(name.lastIndexOf('.') + 1));
}

// ---- 图片：只收图片的地方（网页上传、Telegram 收图片、抓取网页的图片、交给模型的图片、请求记录）用下面这几个 ----

/** 是不是能存、能交给模型的图片类型（JPEG、PNG、WebP、GIF） */
export function isSupportedImageType(mediaType: string): boolean {
  return byMediaType.get(mediaType)?.category === 'image';
}

/**
 * 能否存成图片：媒体类型是能存的图片类型，且文件头与它相符。发送方声明的类型可能是假的（如改了扩展名的
 * 文件），内容也可能损坏；这样的「图片」存进历史，之后每次请求都会被模型服务拒绝
 */
export function isSupportedImage(file: NewFile): boolean {
  return isSupportedImageType(file.mediaType) && isStorableFile(file);
}

/**
 * 不能存成图片时抛错（类型不是能存的图片、文件头不符），说明同文件存储的 save；能存时什么都不做。
 * 只收图片的地方（用户消息里的图片、工具结果里的图片）在保存前调用
 */
export function assertImage(file: NewFile): void {
  if (!isSupportedImageType(file.mediaType)) {
    throw new Error(`不支持的文件类型：${file.mediaType}`);
  }
  if (!isSupportedImage(file)) throw new Error(`文件内容与媒体类型不符：${file.mediaType}`);
}

/**
 * 这张图存进文件存储时的地址（不管存了没有）；不能存成图片（类型不是能存的图片、文件头不符）时
 * 返回 undefined
 */
export function imageUrlOf(file: NewFile): string | undefined {
  return isSupportedImage(file) ? scheme + nameOf(file) : undefined;
}

/** 内容的 SHA-256（64 位小写十六进制）是 hash 的图存进文件存储时的地址；媒体类型不是能存的图片时返回 undefined */
export function imageUrlOfHash(hash: string, mediaType: string): string | undefined {
  const type = byMediaType.get(mediaType);
  return type?.category === 'image' ? `${scheme}${hash}.${type.extension}` : undefined;
}

/** 文件存储地址的图片媒体类型（按扩展名）；不是文件存储的地址、指向的不是图片时返回 undefined */
export function imageMediaTypeOf(url: string): string | undefined {
  const type = fileTypeOfUrl(url);
  return type?.category === 'image' ? type.mediaType : undefined;
}

// ---- 贴纸的原文件：只有动态、视频贴纸用 ----

/** 贴纸的原文件怎么播：video 是视频贴纸的 WebM，lottie 是动态贴纸的 .tgs */
export type StickerMotionKind = 'video' | 'lottie';

const motionKinds = new Map<string, StickerMotionKind>([
  ['video/webm', 'video'],
  [tgsType.mediaType, 'lottie'],
]);

/** 文件存储地址指向的贴纸原文件怎么播（按扩展名）；不是文件存储的地址、不是这两种类型时返回 undefined */
export function stickerMotionKindOf(url: string): StickerMotionKind | undefined {
  const type = fileTypeOfUrl(url);
  return type && motionKinds.get(type.mediaType);
}

/** 能不能存成贴纸的原文件：声明的是这两种类型之一，且内容对得上 */
export function isStickerMotion(file: NewFile): boolean {
  return motionKinds.has(file.mediaType) && isStorableFile(file);
}

/**
 * 文件存储地址里内容的 SHA-256（64 位小写十六进制，文件名去掉扩展名）；不是文件存储的地址时返回 undefined。
 * 图片的描述按它存（见 captions.ts）
 */
export function contentHashOf(url: string): string | undefined {
  const name = nameIn(url);
  return name === undefined ? undefined : name.slice(0, name.indexOf('.'));
}

// ---- 核对内容 ----

const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0));

/** 从 offset 起是这些字节（null 为任意字节）；缺的字节是 undefined，不会相符 */
function startsWith(data: Uint8Array, bytes: ReadonlyArray<number | null>, offset = 0): boolean {
  return bytes.every((byte, i) => byte === null || data[offset + i] === byte);
}

const pkHeaders = [
  // 普通的 ZIP；空的 ZIP；分卷的 ZIP
  [0x50, 0x4b, 0x03, 0x04],
  [0x50, 0x4b, 0x05, 0x06],
  [0x50, 0x4b, 0x07, 0x08],
];

// ISO 基本媒体格式（MP4、M4A）的品牌。QuickTime（qt）、HEIF（heic、mif1）、3GPP 不在里面
const isoBrands = new Set([
  'isom',
  'iso2',
  'iso3',
  'iso4',
  'iso5',
  'iso6',
  'iso7',
  'iso8',
  'iso9',
  'mp41',
  'mp42',
  'mp71',
  'avc1',
  'av01',
  'dash',
  'cmfc',
  'cmf2',
  'M4V ',
  'M4VH',
  'M4VP',
  'M4A ',
  'M4B ',
  'M4P ',
  'F4V ',
  'F4A ',
  'f4v ',
  'mmp4',
  'MSNV',
]);

/** 偏移 4 是 ftyp 盒子时，它的主品牌和兼容品牌；不是时为空 */
function ftypBrands(data: Uint8Array): string[] {
  if (!startsWith(data, ascii('ftyp'), 4) || data.length < 12) return [];
  const size = ((data[0]! << 24) | (data[1]! << 16) | (data[2]! << 8) | data[3]!) >>> 0;
  // 盒子至少有大小、类型、主品牌、次版本；兼容品牌读到盒子的末尾，最多读到文件的末尾、前 4 KB
  const end = Math.min(size >= 16 ? size : 16, data.length, 4096);
  const brand = (at: number) => String.fromCharCode(...data.subarray(at, at + 4));
  const brands = [brand(8)];
  for (let at = 16; at + 4 <= end; at += 4) brands.push(brand(at));
  return brands;
}

/** MPEG 音频帧的帧头：11 位同步，版本、层不是保留值，码率不是 1111，采样率不是 11 */
function isMpegAudioFrame(data: Uint8Array): boolean {
  const [b0, b1, b2] = [data[0], data[1], data[2]];
  if (b0 !== 0xff || b1 === undefined || b2 === undefined || (b1 & 0xe0) !== 0xe0) return false;
  const version = (b1 >> 3) & 0b11;
  const layer = (b1 >> 1) & 0b11;
  return version !== 0b01 && layer !== 0b00 && b2 >> 4 !== 0b1111 && ((b2 >> 2) & 0b11) !== 0b11;
}

/**
 * ID3v2 标签的头（10 字节）：「ID3」，主版本 2 到 4，修订号不是 0xFF，标志的低 4 位是 0，四个大小字节的最高位都是 0
 * （同步安全整数）。开头碰巧是「ID3」三个字的文本不算
 */
function isId3v2Header(data: Uint8Array): boolean {
  if (data.length < 10 || !startsWith(data, ascii('ID3'))) return false;
  const [major, revision, flags] = [data[3]!, data[4]!, data[5]!];
  return (
    major >= 2 &&
    major <= 4 &&
    revision !== 0xff &&
    (flags & 0x0f) === 0 &&
    data.subarray(6, 10).every((byte) => byte < 0x80)
  );
}

/** 是不是文本：合法的 UTF-8，不含 NUL。只校验，不把内容解成字符串（大文件不多占内存） */
export function isUtf8Text(data: Uint8Array): boolean {
  return !data.includes(0) && isUtf8(data);
}

const signatures: Record<FileSignature, (data: Uint8Array) => boolean> = {
  jpeg: (data) => startsWith(data, [0xff, 0xd8, 0xff]),
  png: (data) => startsWith(data, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  webp: (data) => startsWith(data, [...ascii('RIFF'), null, null, null, null, ...ascii('WEBP')]),
  gif: (data) => startsWith(data, ascii('GIF87a')) || startsWith(data, ascii('GIF89a')),
  'iso-media': (data) => ftypBrands(data).some((brand) => isoBrands.has(brand)),
  quicktime: (data) => ftypBrands(data).includes('qt  '),
  // EBML 头，文档类型（DocType）是 webm；Matroska（mkv）的文档类型是 matroska
  webm: (data) =>
    startsWith(data, [0x1a, 0x45, 0xdf, 0xa3]) &&
    Buffer.from(data.subarray(4, 64)).includes('webm', 0, 'latin1'),
  mp3: (data) => isId3v2Header(data) || isMpegAudioFrame(data),
  ogg: (data) => startsWith(data, ascii('OggS')),
  wav: (data) => startsWith(data, [...ascii('RIFF'), null, null, null, null, ...ascii('WAVE')]),
  flac: (data) => startsWith(data, ascii('fLaC')),
  pdf: (data) => startsWith(data, ascii('%PDF-')),
  zip: (data) => pkHeaders.some((header) => startsWith(data, header)),
  // 第三个字节是压缩方法，只有 8（deflate）一种
  gzip: (data) => startsWith(data, [0x1f, 0x8b, 0x08]),
  ole: (data) => startsWith(data, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
  text: isUtf8Text,
};

// ---- 地址 ----

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// 地址里的文件名：64 位十六进制哈希加扩展名（只认表里的）。读取时先核对，地址拼不出目录外的路径
const fileName = new RegExp(
  `^[0-9a-f]{64}\\.(${storableTypes.map((type) => escape(type.extension)).join('|')})$`,
);

/** 文件名：内容的 SHA-256 加上按媒体类型定的扩展名 */
function nameOf(file: NewFile): string {
  const type = byMediaType.get(file.mediaType);
  if (!type) throw new Error(`不支持的文件类型：${file.mediaType}`);
  if (!matchesSignature(file.data, type.signature)) {
    throw new Error(`文件内容与媒体类型不符：${file.mediaType}`);
  }
  return `${createHash('sha256').update(file.data).digest('hex')}.${type.extension}`;
}

function nameIn(url: string): string | undefined {
  if (!url.startsWith(scheme)) return undefined;
  const name = url.slice(scheme.length);
  return fileName.test(name) ? name : undefined;
}

/** 把文件存在一个目录里。目录在第一次保存时才创建 */
export function openFileStore(dir: string): FileStore {
  return {
    async save(file) {
      const name = nameOf(file);
      const path = join(dir, name);
      if (await exists(path)) return scheme + name;
      await mkdir(dir, { recursive: true });
      // 先写临时文件再改名：进程中途退出也不会留下半截的图片
      const temporary = join(dir, `.${name}.${randomUUID()}.tmp`);
      try {
        await writeFile(temporary, file.data);
        await rename(temporary, path);
      } catch (error) {
        await rm(temporary, { force: true });
        throw error;
      }
      return scheme + name;
    },
    async read(url) {
      const name = nameIn(url);
      if (!name) return undefined;
      try {
        return new Uint8Array(await readFile(join(dir, name)));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw error;
      }
    },
    async has(url) {
      const name = nameIn(url);
      return name !== undefined && (await exists(join(dir, name)));
    },
    async size(url) {
      const name = nameIn(url);
      return name === undefined ? undefined : sizeOf(join(dir, name));
    },
    async stream(url, range) {
      const name = nameIn(url);
      if (!name) return undefined;
      const path = join(dir, name);
      const size = await sizeOf(path);
      return size === undefined ? undefined : fileStream(path, rangeIn(range, size));
    },
  };
}

/** 按范围读的时候一次读多少字节 */
const streamChunkBytes = 64 * 1024;

/** 范围对不对得上这个大小的文件；对不上时抛 RangeError。不给范围时是整个文件 */
function rangeIn(range: ByteRange | undefined, size: number): ByteRange {
  if (range === undefined) return { start: 0, end: size - 1 };
  const { start, end } = range;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end) {
    throw new RangeError(`范围无效：${start}-${end}`);
  }
  if (end >= size) throw new RangeError(`范围超出文件的大小（${size} 字节）：${start}-${end}`);
  return range;
}

/**
 * 一块一块读出 range 那一段。每读一块打开一次文件，读完就关：对方断开以后，这个流可能既没人读、也没人取消，
 * 停在还没开始读的地方，或者读了几块的地方（@hono/node-server 两种都有）。文件要是开着，Node 26 回收它时会
 * 抛错，整个进程退出。highWaterMark 为 0：有人要才读，不先读一块备着
 */
function fileStream(path: string, { start, end }: ByteRange): ReadableStream<Uint8Array> {
  let position = start;
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const chunk = await readChunk(
          path,
          position,
          Math.min(streamChunkBytes, end + 1 - position),
        );
        position += chunk.length;
        if (chunk.length > 0) controller.enqueue(chunk);
        // 读到了末尾（文件在读的期间变短时也停下）
        if (position > end || chunk.length === 0) controller.close();
      },
    },
    { highWaterMark: 0 },
  );
}

/** 打开文件，从 position 起读最多 length 字节，关上 */
async function readChunk(path: string, position: number, length: number): Promise<Uint8Array> {
  const handle = await open(path, 'r');
  try {
    const buffer = new Uint8Array(length);
    const { bytesRead } = await handle.read(buffer, 0, length, position);
    return bytesRead === length ? buffer : buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** 文件有多少字节；没有这个文件时为 undefined */
async function sizeOf(path: string): Promise<number | undefined> {
  try {
    return (await stat(path)).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

/** 内存里的文件存储，地址与语义同 openFileStore，供测试使用 */
export function createMemoryFileStore(): FileStore & { names(): string[] } {
  const files = new Map<string, Uint8Array>();
  return {
    async save(file) {
      const name = nameOf(file);
      if (!files.has(name)) files.set(name, new Uint8Array(file.data));
      return scheme + name;
    },
    async read(url) {
      const name = nameIn(url);
      const data = name === undefined ? undefined : files.get(name);
      return data && new Uint8Array(data);
    },
    async has(url) {
      const name = nameIn(url);
      return name !== undefined && files.has(name);
    },
    async size(url) {
      const name = nameIn(url);
      return name === undefined ? undefined : files.get(name)?.length;
    },
    async stream(url, range) {
      const name = nameIn(url);
      const data = name === undefined ? undefined : files.get(name);
      if (!data) return undefined;
      const { start, end } = rangeIn(range, data.length);
      const chunk = data.slice(start, end + 1);
      return new ReadableStream<Uint8Array>({
        start(controller) {
          if (chunk.length > 0) controller.enqueue(chunk);
          controller.close();
        },
      });
    },
    /** 已保存的文件名，供测试核对 */
    names: () => [...files.keys()],
  };
}

/**
 * 发给模型前，把 `luoli-file:` 地址换成 data URL；读不到的文件换成文字「[图片已丢失]」，
 * 并调用 onMissing；metadata 里标记为无法读取的换成「[图片无法读取]」，不读文件。
 * 只换图片：指向别的类型的地址（模型只读文字和图片）当作读不到，与文件存储只收图片时一样。
 * 只改送给模型的副本
 */
export async function inlineFiles(
  message: Message,
  store: FileStore,
  onMissing: (url: string) => void,
): Promise<Message> {
  if (!message.parts.some((part) => part.type === 'file' && part.url.startsWith(scheme))) {
    return message;
  }
  const parts = await Promise.all(
    message.parts.map(async (part): Promise<Message['parts'][number]> => {
      if (part.type !== 'file' || !part.url.startsWith(scheme)) return part;
      if (message.metadata?.unreadableFiles?.includes(part.url)) {
        return { type: 'text', text: unreadableImage };
      }
      const data =
        imageMediaTypeOf(part.url) === undefined ? undefined : await store.read(part.url);
      if (!data) {
        onMissing(part.url);
        return { type: 'text', text: missingImage };
      }
      return {
        ...part,
        url: `data:${part.mediaType};base64,${Buffer.from(data).toString('base64')}`,
      };
    }),
  );
  return { ...message, parts };
}
