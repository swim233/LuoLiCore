// 发送文件的测试用的样本：各类型的文件头，后面的内容随意

const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0));

/** 字节：数组原样，字符串按 ASCII */
export const bytes = (...parts: Array<readonly number[] | string>) =>
  Uint8Array.from(parts.flatMap((part) => (typeof part === 'string' ? ascii(part) : [...part])));

export const utf8 = (text: string) => new TextEncoder().encode(text);

/** 大端的 32 位整数 */
export const u32 = (value: number) => [
  value >>> 24,
  (value >> 16) & 0xff,
  (value >> 8) & 0xff,
  value & 0xff,
];

/** ftyp 盒子（主品牌、兼容品牌），后面接一个空的 free 盒子 */
export const mp4 = (major: string, ...compatible: string[]) =>
  bytes(
    u32(16 + compatible.length * 4),
    'ftyp',
    major,
    [0, 0, 2, 0],
    ...compatible,
    u32(8),
    'free',
  );

/** 一张 PNG 的开头：签名与 IHDR，读得出宽高 */
export const png = (width: number, height: number, seed = 0) =>
  bytes(
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    u32(13),
    'IHDR',
    u32(width),
    u32(height),
    [8, 6, 0, 0, 0, seed],
  );

const pk = bytes([0x50, 0x4b, 0x03, 0x04, 0x14, 0, 0, 0], '[Content_Types].xml');
const ole = bytes([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]);

/** 各类型一份样本 */
export const samples = {
  'image/jpeg': bytes([0xff, 0xd8, 0xff, 0xe0, 0, 0x10], 'JFIF'),
  'image/png': png(800, 600),
  'image/webp': bytes('RIFF', [0x24, 0, 0, 0], 'WEBPVP8 '),
  'image/gif': bytes('GIF89a', [1, 0, 1, 0]),
  'video/mp4': mp4('isom', 'isom', 'iso2', 'avc1', 'mp41'),
  'video/webm': bytes(
    [0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0x82, 0x84],
    'webm',
    [0x42, 0x87, 0x81, 0x02],
  ),
  'video/quicktime': mp4('qt  ', 'qt  '),
  'audio/mpeg': bytes('ID3', [4, 0, 0, 0, 0, 0, 0]),
  'audio/mp4': mp4('M4A ', 'M4A ', 'mp42', 'isom'),
  'audio/ogg': bytes('OggS', [0, 2, 0, 0]),
  'audio/wav': bytes('RIFF', [0x24, 0, 0, 0], 'WAVEfmt '),
  'audio/flac': bytes('fLaC', [0, 0, 0, 0x22]),
  'application/pdf': bytes('%PDF-1.7\n', [0xe2, 0xe3, 0xcf, 0xd3, 0x0a]),
  'application/zip': pk,
  'application/msword': ole,
  'text/plain': utf8('你好\n'),
} satisfies Record<string, Uint8Array>;

// ---- MP4、MOV 的盒子（读时长、宽高的测试用） ----

/** 一个盒子：大小、类型、内容 */
export const movieBox = (type: string, ...content: Uint8Array[]) =>
  bytes(
    u32(8 + content.reduce((sum, part) => sum + part.length, 0)),
    type,
    ...content.map((part) => [...part]),
  );

/** tkhd 的变换矩阵（a b u c d v x y w）：不转、转 90 度、180 度、270 度 */
export const matrices = {
  none: [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000],
  quarter: [0, 0x10000, 0, -0x10000, 0, 0, 0, 0, 0x40000000],
  half: [-0x10000, 0, 0, 0, -0x10000, 0, 0, 0, 0x40000000],
  threeQuarters: [0, -0x10000, 0, 0x10000, 0, 0, 0, 0, 0x40000000],
} satisfies Record<string, number[]>;

/** tkhd：version 0 或 1，宽高是 16.16 定点数的原值（像素乘 0x10000） */
export const tkhd = (
  rawWidth: number,
  rawHeight: number,
  { version = 0, matrix = matrices.none }: { version?: 0 | 1; matrix?: number[] } = {},
) =>
  movieBox(
    'tkhd',
    bytes(
      [version, 0, 0, 3],
      // 创建、修改（version 1 各 8 字节）、轨道 id、保留、时长（version 1 是 8 字节）
      version === 0
        ? [...u32(0), ...u32(0), ...u32(1), ...u32(0), ...u32(1000)]
        : [
            ...u32(0),
            ...u32(0),
            ...u32(0),
            ...u32(0),
            ...u32(1),
            ...u32(0),
            ...u32(0),
            ...u32(1000),
          ],
      // 保留 8、层 2、备选组 2、音量 2、保留 2
      new Array(16).fill(0),
      matrix.flatMap(u32),
      u32(rawWidth),
      u32(rawHeight),
    ),
  );

/** mdia 里的 hdlr：轨道的类型（vide、soun） */
export const handler = (type: string) =>
  movieBox('mdia', movieBox('hdlr', bytes([0, 0, 0, 0], u32(0), type, new Array(12).fill(0), [0])));

/** 一条轨道 */
export const trak = (header: Uint8Array, type: string) => movieBox('trak', header, handler(type));

/** mvhd（version 0）：时长 seconds 秒（刻度 1000） */
export const mvhd = (seconds: number) =>
  movieBox(
    'mvhd',
    bytes([0, 0, 0, 0], u32(0), u32(0), u32(1000), u32(seconds * 1000), new Array(80).fill(0)),
  );

/**
 * 一个 MP4（或 MOV）：ftyp、一点 mdat，moov 里有时长和一条视频轨（宽高、矩阵），前面另有一条音轨
 */
export const movieFile = ({
  width,
  height,
  seconds = 3,
  matrix = matrices.none,
  brand = 'isom',
}: {
  width: number;
  height: number;
  seconds?: number;
  matrix?: number[];
  brand?: string;
}) =>
  Uint8Array.from([
    ...(brand === 'qt  ' ? mp4('qt  ', 'qt  ') : mp4(brand, brand, 'mp41')),
    ...movieBox('mdat', new Uint8Array(64)),
    ...movieBox(
      'moov',
      mvhd(seconds),
      trak(tkhd(0, 0), 'soun'),
      trak(tkhd(width * 0x10000, height * 0x10000, { matrix }), 'vide'),
    ),
  ]);
