import { fileTypeOf, fileTypes, fileTypesMatching, type FileType } from '../../core/index.js';
import type { TelegramSend } from './types.js';

// 认类型（ADR-0024）：网址下载的文件按文件头和扩展名一起认，不只看服务器报的类型；Telegram 的发法；MP4、MOV 的时长

/** send_file 收的类型：类型表里除了 HTML 的全部（网页提示她用 fetch 读） */
export const downloadTypes: readonly FileType[] = fileTypes.filter(
  (type) => type.mediaType !== 'text/html',
);

/**
 * 每种类型算对得上的扩展名（小写；第一个是类型表里的标准扩展名）。文件名的扩展名在这里面就留着，
 * 如 photo.jpeg 认成 JPEG 时不改名
 */
export const downloadExtensions: Readonly<Record<string, readonly string[]>> = {
  'image/jpeg': ['jpg', 'jpeg', 'jpe', 'jfif'],
  'image/png': ['png'],
  'image/webp': ['webp'],
  'image/gif': ['gif'],
  'video/mp4': ['mp4', 'm4v'],
  'video/webm': ['webm'],
  'video/quicktime': ['mov', 'qt'],
  'audio/mpeg': ['mp3'],
  'audio/mp4': ['m4a', 'm4b'],
  'audio/ogg': ['ogg', 'oga', 'opus'],
  'audio/wav': ['wav', 'wave'],
  'audio/flac': ['flac'],
  'application/pdf': ['pdf'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['docx'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['xlsx'],
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': ['pptx'],
  'application/msword': ['doc'],
  'application/vnd.ms-excel': ['xls'],
  'application/vnd.ms-powerpoint': ['ppt'],
  'application/vnd.oasis.opendocument.text': ['odt'],
  'application/vnd.oasis.opendocument.spreadsheet': ['ods'],
  'application/vnd.oasis.opendocument.presentation': ['odp'],
  'application/zip': ['zip'],
  'text/plain': ['txt', 'text'],
  'text/markdown': ['md', 'markdown'],
  'text/csv': ['csv'],
  'application/json': ['json'],
};

// 扩展名 → 类型（上面那张表反过来）
const typeByExtension = new Map(
  Object.entries(downloadExtensions).flatMap(([mediaType, extensions]) =>
    extensions.map((extension) => [extension, fileTypeOf(mediaType)!] as const),
  ),
);

// 换扩展名时认得的别的扩展名：文件名带着它而类型对不上时换掉（photo.html 认成 JPEG 时是 photo.jpg），
// 认不得的补在后面（report.final 认成 PDF 时是 report.final.pdf）
const otherExtensions = new Set([
  ...['html', 'htm', 'xhtml', 'php', 'asp', 'aspx', 'jsp', 'cgi', 'xml', 'svg'],
  ...['bin', 'dat', 'tmp', 'exe', 'dll', 'apk', 'dmg', 'iso', 'img'],
  ...['bmp', 'tif', 'tiff', 'heic', 'heif', 'avif', 'ico'],
  ...['avi', 'mkv', 'flv', 'wmv', 'mpg', 'mpeg', 'ts'],
  ...['aac', 'wma', 'amr', 'aif', 'aiff', 'mid', 'midi'],
  ...['rar', 'gz', 'tgz', 'tar', 'bz2', 'xz'],
  ...['rtf', 'epub', 'mobi', 'pages', 'key', 'numbers'],
]);

/** 动态网页的扩展名：网址里的它说明不了文件的类型（export.php?format=csv 给的是 CSV） */
const dynamicPageExtensions = new Set(['php', 'asp', 'aspx', 'jsp', 'cgi']);

/** 扩展名（不分大小写）是不是动态网页的（php、asp、aspx、jsp、cgi） */
export function isDynamicPageExtension(extension: string): boolean {
  return dynamicPageExtensions.has(extension.toLowerCase());
}

/** 扩展名（不分大小写）是不是认得的扩展名：收的类型的，或常见的别的类型的 */
export function isKnownExtension(extension: string): boolean {
  const lower = extension.toLowerCase();
  return typeByExtension.has(lower) || otherExtensions.has(lower);
}

/** 这种类型算对得上的扩展名（小写） */
export function extensionsOf(type: FileType): ReadonlySet<string> {
  return new Set(downloadExtensions[type.mediaType] ?? [type.extension]);
}

// 服务器常报的别名 → 类型表里的写法；文件头对得上几种二进制的类型、要挑一种时，和文本没有扩展名时用
const declaredAliases: Readonly<Record<string, string>> = {
  'image/jpg': 'image/jpeg',
  'image/pjpeg': 'image/jpeg',
  'video/x-m4v': 'video/mp4',
  'audio/mp3': 'audio/mpeg',
  'audio/x-mp3': 'audio/mpeg',
  'audio/x-mpeg': 'audio/mpeg',
  'audio/x-m4a': 'audio/mp4',
  'audio/m4a': 'audio/mp4',
  'audio/x-wav': 'audio/wav',
  'audio/wave': 'audio/wav',
  'audio/vnd.wave': 'audio/wav',
  'audio/x-flac': 'audio/flac',
  'application/x-pdf': 'application/pdf',
  'application/x-zip-compressed': 'application/zip',
  'application/x-zip': 'application/zip',
  'text/x-markdown': 'text/markdown',
  'text/comma-separated-values': 'text/csv',
  'text/x-csv': 'text/csv',
  'application/csv': 'text/csv',
  'text/json': 'application/json',
  'application/x-json': 'application/json',
};

/** 服务器报的类型（小写、不带参数）换成类型表里的类型；不认识时为 undefined */
function declaredTypeOf(declared: string | undefined): FileType | undefined {
  if (declared === undefined) return undefined;
  return fileTypeOf(declaredAliases[declared] ?? declared);
}

/** 认类型的结果：收的一种类型；网页；不支持（认不出、不在收的类型里） */
export type Recognized = FileType | 'webpage' | 'unsupported';

/**
 * 认网址下载的文件是什么类型。依次：
 * 1. 文件头对得上的类型（核心的 fileTypesMatching）。对得上二进制的类型（图片、视频、音频、PDF、Office、ZIP）时
 *    只看这些：文本是最弱的特征（开头全是 ASCII 的 PDF、带 ID3 标签的 MP3 也可能是合法的 UTF-8）。
 * 2. 内容没有二进制文件的特征，而服务器报的是 text/html、application/xhtml+xml，或者内容看起来是 HTML
 *    （见 looksLikeHtml）：网页。内容有二进制文件的特征时不管服务器报的什么（报错了类型的图片照样发）。
 * 3. 空的文件、对得上的类型里没有收的：不支持。
 * 4. 内容是文本（合法的 UTF-8、没有二进制的特征）：只收 TXT、Markdown、CSV、JSON。有扩展名时类型只由扩展名定
 *    （见 downloadExtensions），不看服务器报的类型；扩展名是别的（sh、py、bat、html、认不得的……）时不支持：脚本、
 *    代码等不改名发出去。没有扩展名（见 extensionOf：全是数字的也算没有）时，服务器报的类型（别名换成表里的写法）
 *    是这四种之一就是它，别的、没报时当 TXT。
 * 5. 二进制，只剩一种：就是它（文件名的扩展名、服务器报的类型对不上也信内容）。
 * 6. 二进制，剩几种（PK 头：docx、xlsx、pptx、odt、ods、odp、zip；OLE 头：doc、xls、ppt；ftyp：mp4、m4a 和兼有
 *    qt 品牌的 mov）：先按文件名的扩展名，再按服务器报的类型（别名换成表里的写法）挑在里面的；都不行时 PK 头当
 *    ZIP，别的（OLE 头、ftyp）不支持。
 */
export function recognizeDownload({
  data,
  extension,
  declaredType,
}: {
  data: Uint8Array;
  /** 文件名的扩展名（extensionOf 认出的，不分大小写）；没有时不给 */
  extension?: string;
  /** 服务器报的类型（Content-Type 的类型部分，小写）；没报时不给 */
  declaredType?: string;
}): Recognized {
  const matched = fileTypesMatching(data);
  const binary = matched.filter((type) => type.category !== 'text');
  if (binary.length === 0 && (isHtmlType(declaredType) || looksLikeHtml(data))) return 'webpage';
  if (data.length === 0) return 'unsupported';
  const candidates = (binary.length > 0 ? binary : matched).filter((type) =>
    downloadTypes.includes(type),
  );
  if (candidates.length === 0) return 'unsupported';
  const byExtension =
    extension === undefined ? undefined : typeByExtension.get(extension.toLowerCase());
  const byDeclared = declaredTypeOf(declaredType);
  if (binary.length === 0) {
    if (extension === undefined) {
      return byDeclared !== undefined && candidates.includes(byDeclared)
        ? byDeclared
        : fileTypeOf('text/plain')!;
    }
    return byExtension !== undefined && candidates.includes(byExtension)
      ? byExtension
      : 'unsupported';
  }
  if (candidates.length === 1) return candidates[0]!;
  if (byExtension !== undefined && candidates.includes(byExtension)) return byExtension;
  if (byDeclared !== undefined && candidates.includes(byDeclared)) return byDeclared;
  if (candidates.every((type) => type.signature === 'zip')) return fileTypeOf('application/zip')!;
  return 'unsupported';
}

/** 服务器报的是网页的类型 */
function isHtmlType(declared: string | undefined): boolean {
  return declared === 'text/html' || declared === 'application/xhtml+xml';
}

// 网页的开头：可选的 XML 声明、注释，然后是 <!doctype html、<html、<head、<body
const htmlStart =
  /^(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!doctype\s+html\b|<html[\s>]|<head[\s>]|<body[\s>])/;

/**
 * 内容看起来是 HTML：前 1 KB 去掉 UTF-8 的 BOM 和开头的空白以后，是 `<!doctype html`、`<html`、`<head`、`<body`
 * （前面可以有 XML 声明和注释），不分大小写。SVG、RSS 等别的 XML、`<` 开头的普通文字都不算
 */
export function looksLikeHtml(data: Uint8Array): boolean {
  const head = Buffer.from(data.subarray(0, 1024))
    .toString('latin1')
    .replace(/^\u00ef\u00bb\u00bf/, '')
    .trimStart()
    .toLowerCase();
  return htmlStart.test(head);
}

/** Telegram 发照片的上限：10 MB，宽高之和不超过 10000，宽高比不超过 20 */
const photoLimits = { bytes: 10 * 1024 * 1024, sides: 10_000, ratio: 20 };

/**
 * Telegram 的发法：JPEG、PNG、WebP 按照片，超过 10 MB、宽高之和超过 10000、宽高比超过 20 的按文件（读不出宽高时
 * 按照片）；GIF 按动图；MP4 按视频；MP3、M4A 按音频；别的（WebM、MOV、OGG、WAV、FLAC、文档、ZIP、文本）都按文件
 */
export function telegramSendOf({
  mediaType,
  bytes,
  width,
  height,
}: {
  mediaType: string;
  bytes: number;
  width?: number;
  height?: number;
}): TelegramSend {
  switch (mediaType) {
    case 'image/gif':
      return 'animation';
    case 'image/jpeg':
    case 'image/png':
    case 'image/webp': {
      if (bytes > photoLimits.bytes) return 'document';
      if (width === undefined || height === undefined) return 'photo';
      const tooLarge = width + height > photoLimits.sides;
      const tooNarrow = Math.max(width, height) > photoLimits.ratio * Math.min(width, height);
      return tooLarge || tooNarrow ? 'document' : 'photo';
    }
    case 'video/mp4':
      return 'video';
    case 'audio/mpeg':
    case 'audio/mp4':
      return 'audio';
    default:
      return 'document';
  }
}

/**
 * MP4、MOV 的时长（秒，精确到毫秒）：顶层的 moov 盒子里 mvhd 的时长除以时间刻度。找不到、写的是「未知」
 * （全 1）或 0（分段的 MP4）、时间刻度是 0、盒子截断时为 undefined
 */
export function movieDuration(data: Uint8Array): number | undefined {
  const moov = [...boxes(data, 0, data.length)].find((box) => box.type === 'moov');
  if (!moov) return undefined;
  const mvhd = [...boxes(data, moov.start, moov.end)].find((box) => box.type === 'mvhd');
  if (!mvhd) return undefined;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const version = data[mvhd.start];
  // version 0：版本和标志 4、创建 4、修改 4、刻度 4、时长 4；version 1：创建、修改、时长各 8
  const layout =
    version === 0
      ? { scale: 12, duration: 16, size: 4 }
      : version === 1
        ? { scale: 20, duration: 24, size: 8 }
        : undefined;
  if (!layout || mvhd.start + layout.duration + layout.size > mvhd.end) return undefined;
  const scale = view.getUint32(mvhd.start + layout.scale);
  const duration =
    layout.size === 4
      ? view.getUint32(mvhd.start + layout.duration)
      : view.getBigUint64(mvhd.start + layout.duration);
  const unknown = layout.size === 4 ? 0xffffffff : 0xffffffffffffffffn;
  // 时长是 0 也当作读不出：分段的 MP4（empty_moov）在 mvhd 里写 0，真正的时长在后面的各段里
  if (scale === 0 || duration === unknown || Number(duration) === 0) return undefined;
  return Math.round((Number(duration) / scale) * 1000) / 1000;
}

/**
 * MP4、MOV 显示的宽高（像素）：顶层 moov 里第一条视频轨（trak 里 mdia/hdlr 的类型是 vide）的 tkhd 的宽高（16.16 的
 * 定点数，四舍五入到整数）。tkhd 的变换矩阵是转 90 度、270 度（a、d 是 0，b、c 不是 0，含转了再镜像的）时宽高
 * 对调：手机竖着拍的视频常是横着存、再用矩阵转过来；别的矩阵照原样。没有视频轨、宽高有一个是 0、版本不认识、
 * 盒子截断时为 undefined
 */
export function movieSize(data: Uint8Array): { width: number; height: number } | undefined {
  const moov = [...boxes(data, 0, data.length)].find((box) => box.type === 'moov');
  if (!moov) return undefined;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  for (const trak of boxes(data, moov.start, moov.end)) {
    if (trak.type !== 'trak') continue;
    const inside = [...boxes(data, trak.start, trak.end)];
    const mdia = inside.find((box) => box.type === 'mdia');
    const hdlr = mdia && [...boxes(data, mdia.start, mdia.end)].find((box) => box.type === 'hdlr');
    // hdlr：版本和标志 4、pre_defined 4，然后是轨道的类型
    if (!hdlr || hdlr.start + 12 > hdlr.end) continue;
    if (String.fromCharCode(...data.subarray(hdlr.start + 8, hdlr.start + 12)) !== 'vide') continue;
    const tkhd = inside.find((box) => box.type === 'tkhd');
    if (!tkhd) return undefined;
    // version 0：版本和标志 4、创建 4、修改 4、轨道 id 4、保留 4、时长 4；version 1 的创建、修改、时长各 8。
    // 然后是保留 8、层 2、备选组 2、音量 2、保留 2，变换矩阵 9 个 32 位数（a b u c d v x y w），宽、高
    const matrix = data[tkhd.start] === 0 ? 40 : data[tkhd.start] === 1 ? 52 : undefined;
    if (matrix === undefined || tkhd.start + matrix + 44 > tkhd.end) return undefined;
    const at = (index: number) => view.getInt32(tkhd.start + matrix + index * 4);
    const [a, b, c, d] = [at(0), at(1), at(3), at(4)];
    const width = Math.round(view.getUint32(tkhd.start + matrix + 36) / 0x10000);
    const height = Math.round(view.getUint32(tkhd.start + matrix + 40) / 0x10000);
    if (width === 0 || height === 0) return undefined;
    const quarterTurn = a === 0 && d === 0 && b !== 0 && c !== 0;
    return quarterTurn ? { width: height, height: width } : { width, height };
  }
  return undefined;
}

/** start 到 end 之间一层的盒子：类型和内容的范围。遇到大小不对、截断的盒子就到此为止 */
function* boxes(
  data: Uint8Array,
  start: number,
  end: number,
): Generator<{ type: string; start: number; end: number }> {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let at = start;
  while (at + 8 <= end) {
    let size = view.getUint32(at);
    const type = String.fromCharCode(...data.subarray(at + 4, at + 8));
    let header = 8;
    if (size === 1) {
      if (at + 16 > end) return;
      const large = view.getBigUint64(at + 8);
      if (large > BigInt(end - at)) return;
      size = Number(large);
      header = 16;
    } else if (size === 0) {
      // 一直到末尾
      size = end - at;
    }
    if (size < header || at + size > end) return;
    yield { type, start: at + header, end: at + size };
    at += size;
  }
}
