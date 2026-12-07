import type { FileKind } from './ui.js';

// 发送文件的两个工具写结果用的几样（ADR-0024）：种类、格式、大小的写法，结果里一个文件的那一行。纯函数。
// 种类、格式、大小的字同时放进给界面的数据（ui，见 ui.ts 的 SentFile），面板直接用，不另写一份规则

export type { FileKind } from './ui.js';

/** 种类写在结果里的字 */
export const kindTitles: Readonly<Record<FileKind, string>> = {
  image: '图片',
  animation: '动图',
  video: '视频',
  audio: '音频',
  document: '文档',
  archive: '压缩包',
};

/** 媒体类型 → 格式的写法（类型表里的每一种） */
const formats: Readonly<Record<string, string>> = {
  'image/jpeg': 'JPEG',
  'image/png': 'PNG',
  'image/webp': 'WebP',
  'image/gif': 'GIF',
  'video/mp4': 'MP4',
  'video/webm': 'WebM',
  'video/quicktime': 'MOV',
  'audio/mpeg': 'MP3',
  'audio/mp4': 'M4A',
  'audio/ogg': 'OGG',
  'audio/wav': 'WAV',
  'audio/flac': 'FLAC',
  'application/pdf': 'PDF',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'Word',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'Excel',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'PowerPoint',
  'application/msword': 'Word',
  'application/vnd.ms-excel': 'Excel',
  'application/vnd.ms-powerpoint': 'PowerPoint',
  'application/vnd.oasis.opendocument.text': 'OpenDocument 文本',
  'application/vnd.oasis.opendocument.spreadsheet': 'OpenDocument 表格',
  'application/vnd.oasis.opendocument.presentation': 'OpenDocument 演示',
  'application/zip': 'ZIP',
  'text/plain': 'TXT',
  'text/markdown': 'Markdown',
  'text/csv': 'CSV',
  'application/json': 'JSON',
  'text/html': 'HTML',
};

/** 种类：GIF 是动图；文本算文档 */
export function kindOf(file: { mediaType: string; category: string }): FileKind {
  if (file.mediaType === 'image/gif') return 'animation';
  switch (file.category) {
    case 'image':
    case 'video':
    case 'audio':
    case 'archive':
      return file.category;
    default:
      return 'document';
  }
}

/**
 * 格式：照媒体类型（类型表以外的写成媒体类型本身，实际不会有）。她写的文本文件的媒体类型由扩展名定
 * （text-files.ts 的 textMediaTypeOf），所以格式也照扩展名：md、markdown 是 Markdown，csv 是 CSV，json 是 JSON，
 * html、htm 是 HTML，别的（txt、代码、配置、字幕等）都是 TXT
 */
export function formatOf(mediaType: string): string {
  return formats[mediaType] ?? mediaType;
}

const kb = 1024;
const mb = 1024 * 1024;

/**
 * 大小的写法：不到 1 KB 写「860 B」；不到 1 MB 写 KB，不到 10 KB 带一位小数（「3.2 KB」），否则取整（「220 KB」）；
 * 再大写 MB，带一位小数（「12.4 MB」）。KB、MB 末尾的 .0 都去掉（正好 3072 字节是「3 KB」，「3 MB」）。四舍五入进到
 * 下一档时照下一档写（取整是 1024 KB 的是「1 MB」，9.96 KB 是「10 KB」）。结果的文字和给界面的数据（ui 的 size）
 * 都用它
 */
export function formatSize(bytes: number): string {
  if (bytes < kb) return `${bytes} B`;
  if (bytes < mb) {
    const tenths = Math.round((bytes / kb) * 10) / 10;
    if (tenths < 10) return `${oneDecimal(tenths)} KB`;
    const whole = Math.round(bytes / kb);
    if (whole < 1024) return `${whole} KB`;
  }
  return `${oneDecimal(Math.round((bytes / mb) * 10) / 10)} MB`;
}

/** 一位小数，末尾的 .0 去掉 */
function oneDecimal(value: number): string {
  const text = value.toFixed(1);
  return text.endsWith('.0') ? text.slice(0, -2) : text;
}

/**
 * send_file 结果里一个文件的那一行（不带序号）：「图片 cat.jpg（JPEG，1280×960，220 KB）」，宽高只写图片
 * （含动图）的，读不出时不写。视频读得出宽高（给界面的数据里有）也不写：这一行是用户审过的写法，按种类判断
 */
export function fileLine(file: {
  name: string;
  mediaType: string;
  category: string;
  bytes: number;
  width?: number;
  height?: number;
}): string {
  const kind = kindOf(file);
  const size =
    (kind === 'image' || kind === 'animation') &&
    file.width !== undefined &&
    file.height !== undefined
      ? [`${file.width}×${file.height}`]
      : [];
  const details = [formatOf(file.mediaType), ...size, formatSize(file.bytes)].join('，');
  return `${kindTitles[kind]} ${file.name}（${details}）`;
}

/** send_text_file 结果里一个文件的那一行（不带序号）：「方案.md（Markdown，3.2 KB）」 */
export function textFileLine(file: { name: string; mediaType: string; bytes: number }): string {
  return `${file.name}（${formatOf(file.mediaType)}，${formatSize(file.bytes)}）`;
}
