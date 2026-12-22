import { describe, expect, it } from 'vitest';
import { fileTypes } from '../../core/index.js';
import {
  downloadExtensions,
  downloadTypes,
  isKnownExtension,
  looksLikeHtml,
  movieDuration,
  movieSize,
  recognizeDownload,
  telegramSendOf,
} from './file-kind.js';
import { extensionOf } from './file-name.js';
import { textExtensions } from './text-files.js';
import {
  bytes,
  matrices,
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

describe('收的类型和扩展名的表', () => {
  it('收类型表里除了 HTML 的全部；每种都有扩展名，第一个是类型表里的标准扩展名', () => {
    const accepted = downloadTypes.map((type) => type.mediaType);
    expect(accepted).not.toContain('text/html');
    for (const { mediaType } of fileTypes) {
      if (mediaType !== 'text/html') expect(accepted, mediaType).toContain(mediaType);
    }
    for (const type of downloadTypes) {
      expect(downloadExtensions[type.mediaType]?.[0], type.mediaType).toBe(type.extension);
    }
    expect(Object.keys(downloadExtensions).sort()).toEqual(
      downloadTypes.map((type) => type.mediaType).sort(),
    );
    // 一个扩展名只属于一种类型
    const all = Object.values(downloadExtensions).flat();
    expect(new Set(all).size).toBe(all.length);
  });

  it('认得的扩展名：收的类型的，和常见的别的类型的', () => {
    for (const extension of ['jpeg', 'PDF', 'docx', 'm4a', 'html', 'exe', 'rar', 'mkv']) {
      expect(isKnownExtension(extension), extension).toBe(true);
    }
    for (const extension of ['2', 'final', 'v1', 'download']) {
      expect(isKnownExtension(extension), extension).toBe(false);
    }
  });

  it('表里的扩展名都照 extensionOf 的写法（以字母开头的字母和数字），不会认不出', () => {
    for (const extension of [...Object.values(downloadExtensions).flat(), ...textExtensions]) {
      expect(extensionOf(`a.${extension}`), extension).toBe(extension);
    }
  });
});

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

  it('OLE 头：按扩展名、服务器报的类型挑；都不行时不支持', () => {
    const ole = samples['application/msword'];
    expect(recognize(ole, 'xls')).toBe('application/vnd.ms-excel');
    expect(recognize(ole, undefined, 'application/vnd.ms-powerpoint')).toBe(
      'application/vnd.ms-powerpoint',
    );
    expect(recognize(ole)).toBe('unsupported');
    expect(recognize(ole, 'msi', 'application/octet-stream')).toBe('unsupported');
  });

  it('ftyp：MP4 和 M4A 按扩展名、服务器报的类型（含别名）挑；都不行时不支持', () => {
    const iso = samples['video/mp4'];
    expect(recognize(iso, 'mp4')).toBe('video/mp4');
    expect(recognize(iso, 'm4v')).toBe('video/mp4');
    expect(recognize(iso, 'm4a')).toBe('audio/mp4');
    expect(recognize(iso, undefined, 'audio/x-m4a')).toBe('audio/mp4');
    expect(recognize(iso, undefined, 'video/mp4')).toBe('video/mp4');
    expect(recognize(iso)).toBe('unsupported');
    // 兼有 qt 品牌：MOV 也在里面
    const both = mp4('qt  ', 'qt  ', 'isom');
    expect(recognize(both, 'mov')).toBe('video/quicktime');
    expect(recognize(both, undefined, 'video/quicktime')).toBe('video/quicktime');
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

  it('文本没有扩展名：服务器报的类型是四种之一（含常见的别名）就是它，别的、没报时当 TXT', () => {
    const text = utf8('a,b\n1,2\n');
    expect(recognize(utf8('{"a":1}'), undefined, 'application/json')).toBe('application/json');
    expect(recognize(utf8('{"a":1}'), undefined, 'text/json')).toBe('application/json');
    expect(recognize(text, undefined, 'text/csv')).toBe('text/csv');
    expect(recognize(text, undefined, 'text/comma-separated-values')).toBe('text/csv');
    expect(recognize(text, undefined, 'application/csv')).toBe('text/csv');
    expect(recognize(text, undefined, 'text/markdown')).toBe('text/markdown');
    expect(recognize(text, undefined, 'text/x-markdown')).toBe('text/markdown');
    expect(recognize(text, undefined, 'text/plain')).toBe('text/plain');
    // 别的、没报：当 TXT
    expect(recognize(text)).toBe('text/plain');
    expect(recognize(text, undefined, 'application/octet-stream')).toBe('text/plain');
    expect(recognize(text, undefined, 'application/x-sh')).toBe('text/plain');
    expect(recognize(text, undefined, 'image/png')).toBe('text/plain');
  });

  it('文本：扩展名是别的（脚本、代码、网页、认不得的）时不支持，服务器报什么都一样', () => {
    const script = utf8('#!/bin/sh\necho hi\n');
    for (const declared of [undefined, 'text/plain', 'application/x-sh', 'text/csv']) {
      expect(recognize(script, 'sh', declared), declared).toBe('unsupported');
      expect(recognize(script, 'py', declared), declared).toBe('unsupported');
      expect(recognize(script, 'bat', declared), declared).toBe('unsupported');
      expect(recognize(utf8('<div>片段</div>'), 'html', declared), declared).toBe('unsupported');
      expect(recognize(script, 'data', declared), declared).toBe('unsupported');
      // 二进制类型的扩展名，内容却是文本
      expect(recognize(script, 'png', declared), declared).toBe('unsupported');
    }
  });

  it('对得上二进制的类型时不当文本：开头全是 ASCII 的 PDF、带 ID3 标签的 MP3', () => {
    expect(recognize(utf8('%PDF-1.4\n1 0 obj\n'), 'txt', 'text/plain')).toBe('application/pdf');
    // ID3v2.4 的头里没有 NUL（修订号 1、标志 0x10、大小 0x7f），后面是文字：也是合法的 UTF-8
    const id3 = bytes('ID3', [4, 1, 0x10, 0x7f, 0x7f, 0x7f, 0x7f], 'TIT2 tags');
    expect(recognize(id3, 'txt', 'text/plain')).toBe('audio/mpeg');
  });

  it('开头碰巧是「ID3」三个字的文本仍是文本', () => {
    expect(recognize(utf8('ID3 tags only'), 'txt', 'text/plain')).toBe('text/plain');
    expect(recognize(utf8('ID3 tags only'))).toBe('text/plain');
  });

  it('网页：服务器报 text/html、application/xhtml+xml，或内容像 HTML', () => {
    expect(recognize(utf8('随便什么文字'), 'txt', 'text/html')).toBe('webpage');
    expect(recognize(utf8('{"a":1}'), 'json', 'application/xhtml+xml')).toBe('webpage');
    expect(recognize(utf8('<!DOCTYPE html><title>x</title>'), 'jpg', 'image/jpeg')).toBe('webpage');
    expect(recognize(utf8('<html><body>你好</body></html>'), 'txt', 'text/plain')).toBe('webpage');
    expect(recognize(new Uint8Array(), undefined, 'text/html')).toBe('webpage');
  });

  it('服务器报 text/html、内容却是二进制的文件：信内容', () => {
    expect(recognize(samples['image/jpeg'], 'jpg', 'text/html')).toBe('image/jpeg');
    expect(recognize(samples['application/pdf'], undefined, 'text/html')).toBe('application/pdf');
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

  it('gzip 照旧不收，动态贴纸的 .tgs 也是（文件存储收它，只给贴纸用）', () => {
    const gzip = bytes([0x1f, 0x8b, 0x08, 0, 0, 0, 0, 0, 0, 3]);
    expect(recognize(gzip)).toBe('unsupported');
    expect(recognize(gzip, 'gz', 'application/gzip')).toBe('unsupported');
    expect(recognize(gzip, 'tgs', 'application/x-tgsticker')).toBe('unsupported');
    expect(recognize(gzip, 'zip', 'application/zip')).toBe('unsupported');
    // 服务器报的是网页时照旧算网页
    expect(recognize(gzip, undefined, 'text/html')).toBe('webpage');
    expect(downloadTypes.map((type) => type.extension)).not.toContain('tgs');
    expect(isKnownExtension('tgs')).toBe(false);
  });
});

describe('内容像不像 HTML', () => {
  it('<!doctype html、<html、<head、<body 开头，不分大小写；前面可以有 BOM、空白、XML 声明、注释', () => {
    for (const text of [
      '<!doctype html><p>',
      '<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.01//EN">',
      '<html lang="zh">',
      '<HTML>',
      '<head><title>',
      '<body>',
      '\ufeff  \n\t<!doctype html>',
      '<?xml version="1.0"?>\n<html xmlns="http://www.w3.org/1999/xhtml">',
      '<!-- 注释 -->\n<!-- 又一段 --><!doctype html>',
    ]) {
      expect(looksLikeHtml(utf8(text)), text).toBe(true);
    }
  });

  it('SVG、RSS、普通文字、<htmlx>、只有注释的都不算', () => {
    for (const text of [
      '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg">',
      '<?xml version="1.0"?><rss version="2.0">',
      '<svg viewBox="0 0 1 1">',
      'html 是一种标记语言',
      '<htmlx>',
      '<!-- 只有注释 -->',
      '<p>片段</p>',
      '',
    ]) {
      expect(looksLikeHtml(utf8(text)), text).toBe(false);
    }
    expect(looksLikeHtml(samples['image/png'])).toBe(false);
  });

  it('只看前 1 KB', () => {
    expect(looksLikeHtml(utf8(`${' '.repeat(1020)}<html>`))).toBe(false);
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

  it('GIF 按动图；MP4 按视频；MP3、M4A 按音频；其余都按文件', () => {
    expect(send('image/gif', 20 * mb, 20000, 10)).toBe('animation');
    expect(send('video/mp4')).toBe('video');
    expect(send('audio/mpeg')).toBe('audio');
    expect(send('audio/mp4')).toBe('audio');
    for (const mediaType of [
      'video/webm',
      'video/quicktime',
      'audio/ogg',
      'audio/wav',
      'audio/flac',
      'application/pdf',
      docx,
      'application/zip',
      'text/plain',
      'text/markdown',
      'text/html',
    ]) {
      expect(send(mediaType), mediaType).toBe('document');
    }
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

  it('64 位大小的盒子（size 为 1）、到末尾的盒子（size 为 0）也认', () => {
    const ftyp = mp4('isom', 'isom');
    const large = bytes(u32(1), 'free', u32(0), u32(24), new Array(8).fill(0));
    expect(movieDuration(file(ftyp, large, box('moov', mvhd0(1, 3))))).toBe(3);
    const moov = box('moov', mvhd0(1, 5));
    const toEnd = bytes(u32(0), 'moov', [...moov.subarray(8)]);
    expect(movieDuration(file(ftyp, toEnd))).toBe(5);
  });

  it('读不出：没有 moov、没有 mvhd、时长写的是未知或 0、时间刻度是 0、盒子截断、版本不认识', () => {
    const ftyp = mp4('isom', 'isom');
    expect(movieDuration(ftyp)).toBeUndefined();
    expect(movieDuration(file(ftyp, box('moov', box('trak'))))).toBeUndefined();
    expect(movieDuration(file(ftyp, box('moov', mvhd0(1000, 0xffffffff))))).toBeUndefined();
    expect(movieDuration(file(ftyp, box('moov', mvhd0(0, 100))))).toBeUndefined();
    // 分段的 MP4（empty_moov）：mvhd 里的时长是 0；version 1 的 0 也是
    expect(movieDuration(file(ftyp, box('moov', mvhd0(1000, 0))))).toBeUndefined();
    expect(movieDuration(file(ftyp, box('moov', mvhd1(90_000, 0, 0))))).toBeUndefined();
    const whole = file(ftyp, box('moov', mvhd0(1000, 5000)));
    expect(movieDuration(whole.subarray(0, whole.length - 10))).toBeUndefined();
    const v2 = box('moov', box('mvhd', bytes([2, 0, 0, 0], new Array(96).fill(0))));
    expect(movieDuration(file(ftyp, v2))).toBeUndefined();
    expect(movieDuration(new Uint8Array())).toBeUndefined();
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

  it('变换矩阵转 90 度、270 度时宽高对调（手机竖拍）；不转、转 180 度照原样', () => {
    const sized = (matrix: number[], version: 0 | 1 = 0) =>
      movieSize(withTracks(trak(tkhd(px(1920), px(1080), { matrix, version }), 'vide')));
    expect(sized(matrices.quarter)).toEqual({ width: 1080, height: 1920 });
    expect(sized(matrices.quarter, 1)).toEqual({ width: 1080, height: 1920 });
    expect(sized(matrices.threeQuarters)).toEqual({ width: 1080, height: 1920 });
    expect(sized(matrices.none)).toEqual({ width: 1920, height: 1080 });
    expect(sized(matrices.half)).toEqual({ width: 1920, height: 1080 });
    // 转了 90 度再镜像（b、c 同号）也算对调
    expect(sized([0, 0x10000, 0, 0x10000, 0, 0, 0, 0, 0x40000000])).toEqual({
      width: 1080,
      height: 1920,
    });
    // MOV 也一样
    expect(
      movieSize(movieFile({ width: 1280, height: 720, matrix: matrices.quarter, brand: 'qt  ' })),
    ).toEqual({ width: 720, height: 1280 });
  });

  it('取第一条视频轨：前面的音轨（tkhd 的宽高是 0）跳过', () => {
    expect(
      movieSize(
        withTracks(
          trak(tkhd(0, 0), 'soun'),
          trak(tkhd(px(800), px(600)), 'vide'),
          trak(tkhd(px(10), px(10)), 'vide'),
        ),
      ),
    ).toEqual({ width: 800, height: 600 });
  });

  it('读不出：没有 moov、没有视频轨、宽高有一个是 0、tkhd 的版本不认识、盒子截断', () => {
    expect(movieSize(ftyp)).toBeUndefined();
    expect(movieSize(new Uint8Array())).toBeUndefined();
    expect(movieSize(withTracks(trak(tkhd(0, 0), 'soun')))).toBeUndefined();
    expect(movieSize(withTracks())).toBeUndefined();
    // 视频轨没有 tkhd
    expect(
      movieSize(
        withTracks(
          movieBox('trak', movieBox('mdia', movieBox('hdlr', bytes([0, 0, 0, 0], u32(0), 'vide')))),
        ),
      ),
    ).toBeUndefined();
    expect(movieSize(withTracks(trak(tkhd(px(1920), 0), 'vide')))).toBeUndefined();
    expect(movieSize(withTracks(trak(tkhd(0, px(1080)), 'vide')))).toBeUndefined();
    const v2 = tkhd(px(1920), px(1080));
    v2[8] = 2;
    expect(movieSize(withTracks(trak(v2, 'vide')))).toBeUndefined();
    // 截断：整个文件少了末尾的几个字节（tkhd 的宽高读不全）
    const whole = withTracks(trak(tkhd(px(1920), px(1080)), 'vide'));
    expect(movieSize(whole)).toEqual({ width: 1920, height: 1080 });
    expect(movieSize(whole.subarray(0, whole.length - 30))).toBeUndefined();
    // tkhd 自己写短了（盒子没截断，内容不够读到宽高）
    const short = movieBox('tkhd', bytes([0, 0, 0, 0], new Array(60).fill(0)));
    expect(movieSize(withTracks(trak(short, 'vide')))).toBeUndefined();
  });
});
