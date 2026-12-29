import { describe, expect, it } from 'vitest';
import { movieDuration, movieSize, recognizeDownload, telegramSendOf } from './file-kind.js';
import {
  bytes,
  movieBox,
  movieFile,
  mp4,
  mvhd,
  samples,
  tkhd,
  trak,
  u32,
  utf8,
} from './test-files.js';

/** 认出的媒体类型；网页、不支持照写 */
const recognize = (data: Uint8Array, extension?: string, declaredType?: string) => {
  const type = recognizeDownload({
    data,
    ...(extension === undefined ? {} : { extension }),
    ...(declaredType === undefined ? {} : { declaredType }),
  });
  return typeof type === 'string' ? type : type.mediaType;
};

const docx = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const xlsx = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

describe('认类型', () => {
  it('文件头只对得上一种：就是它，文件名的扩展名、服务器报的类型对不上也信内容', () => {
    expect(recognize(samples['image/png'])).toBe('image/png');
    expect(recognize(samples['image/png'], 'jpg', 'image/jpeg')).toBe('image/png');
    expect(recognize(samples['application/pdf'], 'docx', 'application/zip')).toBe(
      'application/pdf',
    );
    expect(recognize(samples['video/webm'], undefined, 'application/octet-stream')).toBe(
      'video/webm',
    );
    expect(recognize(samples['audio/flac'])).toBe('audio/flac');
    expect(recognize(samples['video/quicktime'])).toBe('video/quicktime');
  });

  it('PK 头：按扩展名、服务器报的类型挑；都不行时当 ZIP', () => {
    const pk = samples['application/zip'];
    expect(recognize(pk, 'docx')).toBe(docx);
    expect(recognize(pk, 'XLSX', 'application/zip')).toBe(xlsx);
    expect(recognize(pk, 'odp')).toBe('application/vnd.oasis.opendocument.presentation');
    expect(recognize(pk, undefined, docx)).toBe(docx);
    expect(recognize(pk, 'bin', 'application/x-zip-compressed')).toBe('application/zip');
    expect(recognize(pk)).toBe('application/zip');
    expect(recognize(pk, 'jar', 'application/java-archive')).toBe('application/zip');
  });

  it('文本：只收 TXT、Markdown、CSV、JSON；有扩展名时类型只由扩展名定', () => {
    const text = utf8('a,b\n1,2\n');
    expect(recognize(text, 'csv')).toBe('text/csv');
    expect(recognize(text, 'MD')).toBe('text/markdown');
    expect(recognize(text, 'markdown')).toBe('text/markdown');
    expect(recognize(text, 'txt')).toBe('text/plain');
    expect(recognize(text, 'Text')).toBe('text/plain');
    expect(recognize(utf8('{"a":1}'), 'json')).toBe('application/json');
    // 不看服务器报的类型
    expect(recognize(text, 'csv', 'application/octet-stream')).toBe('text/csv');
    expect(recognize(text, 'md', 'text/plain')).toBe('text/markdown');
  });

  it('网页：服务器报 text/html、application/xhtml+xml，或内容像 HTML', () => {
    expect(recognize(utf8('随便什么文字'), 'txt', 'text/html')).toBe('webpage');
    expect(recognize(utf8('{"a":1}'), 'json', 'application/xhtml+xml')).toBe('webpage');
    expect(recognize(utf8('<!DOCTYPE html><title>x</title>'), 'jpg', 'image/jpeg')).toBe('webpage');
    expect(recognize(utf8('<html><body>你好</body></html>'), 'txt', 'text/plain')).toBe('webpage');
    expect(recognize(new Uint8Array(), undefined, 'text/html')).toBe('webpage');
  });

  it('不支持：空的、认不出的、不在收的类型里的（Matroska、可执行文件等）', () => {
    expect(recognize(new Uint8Array(), 'txt', 'text/plain')).toBe('unsupported');
    expect(recognize(bytes([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]), 'exe')).toBe('unsupported');
    expect(recognize(bytes([0x1a, 0x45, 0xdf, 0xa3, 0x00]), 'mkv', 'video/x-matroska')).toBe(
      'unsupported',
    );
    expect(recognize(bytes([0x42, 0x4d, 0, 0, 0, 0]), 'bmp', 'image/bmp')).toBe('unsupported');
    expect(recognize(bytes([0xff, 0xf1, 0x50, 0x80, 0]), 'aac', 'audio/aac')).toBe('unsupported');
  });
});

describe('Telegram 的发法', () => {
  const mb = 1024 * 1024;
  const send = (mediaType: string, bytes = 1000, width?: number, height?: number) =>
    telegramSendOf({
      mediaType,
      bytes,
      ...(width === undefined ? {} : { width }),
      ...(height === undefined ? {} : { height }),
    });

  it('图片按照片；超过 10 MB、宽高之和超过 10000、宽高比超过 20 的按文件；读不出宽高时按照片', () => {
    expect(send('image/jpeg', 2 * mb, 1280, 960)).toBe('photo');
    expect(send('image/png', 10 * mb, 1000, 1000)).toBe('photo');
    expect(send('image/webp', 10 * mb + 1, 1000, 1000)).toBe('document');
    expect(send('image/jpeg', 1000, 5000, 5000)).toBe('photo');
    expect(send('image/jpeg', 1000, 5000, 5001)).toBe('document');
    expect(send('image/png', 1000, 2000, 100)).toBe('photo');
    expect(send('image/png', 1000, 2001, 100)).toBe('document');
    expect(send('image/png', 1000, 100, 2001)).toBe('document');
    expect(send('image/png', 1000)).toBe('photo');
  });
});

describe('MP4、MOV 的时长', () => {
  /** 一个盒子：大小、类型、内容 */
  const box = (type: string, ...content: Uint8Array[]) => {
    const size = 8 + content.reduce((sum, part) => sum + part.length, 0);
    return bytes(u32(size), type, ...content.map((part) => [...part]));
  };
  const mvhd0 = (timescale: number, duration: number) =>
    box(
      'mvhd',
      bytes([0, 0, 0, 0], u32(1), u32(2), u32(timescale), u32(duration), new Array(80).fill(0)),
    );
  const mvhd1 = (timescale: number, high: number, low: number) =>
    box(
      'mvhd',
      bytes([1, 0, 0, 0], u32(0), u32(1), u32(0), u32(2), u32(timescale), u32(high), u32(low)),
    );
  const file = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((part) => [...part]));

  it('moov 里的 mvhd：时长除以时间刻度，精确到毫秒；moov 在 mdat 后面也找得到', () => {
    const ftyp = mp4('isom', 'isom');
    expect(movieDuration(file(ftyp, box('moov', mvhd0(1000, 12_345))))).toBe(12.345);
    expect(
      movieDuration(file(ftyp, box('mdat', new Uint8Array(500)), box('moov', mvhd0(600, 1_000)))),
    ).toBe(1.667);
    // version 1：64 位的时长
    expect(movieDuration(file(ftyp, box('moov', mvhd1(90_000, 0, 900_000))))).toBe(10);
    // moov 里 mvhd 前面还有别的盒子
    expect(movieDuration(file(ftyp, box('moov', box('udta'), mvhd0(1, 7))))).toBe(7);
  });
});

describe('MP4、MOV 显示的宽高', () => {
  const ftyp = mp4('isom', 'isom');
  const file = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((part) => [...part]));
  const px = (pixels: number) => pixels * 0x10000;
  /** moov 里只有这几条轨道 */
  const withTracks = (...tracks: Uint8Array[]) => file(ftyp, movieBox('moov', mvhd(3), ...tracks));

  it('视频轨的 tkhd：version 0 和 1 的宽高（16.16 定点数，四舍五入）；moov 在 mdat 后面也找得到', () => {
    expect(movieSize(withTracks(trak(tkhd(px(1920), px(1080)), 'vide')))).toEqual({
      width: 1920,
      height: 1080,
    });
    expect(movieSize(withTracks(trak(tkhd(px(640), px(360), { version: 1 }), 'vide')))).toEqual({
      width: 640,
      height: 360,
    });
    // 宽 1279.5、高 719.25
    expect(movieSize(withTracks(trak(tkhd(px(1279) + 0x8000, px(719) + 0x4000), 'vide')))).toEqual({
      width: 1280,
      height: 719,
    });
    expect(movieSize(movieFile({ width: 320, height: 240 }))).toEqual({ width: 320, height: 240 });
  });
});
