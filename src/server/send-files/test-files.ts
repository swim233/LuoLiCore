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
