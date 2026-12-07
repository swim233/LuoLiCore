import type { FileType } from '../core/index.js';
import { extensionsOf, isKnownExtension } from './send-files/file-kind.js';
import { sanitizeFileName, withExtension } from './send-files/file-name.js';
import { textExtensions, textMediaTypeOf } from './send-files/text-files.js';

// 取文件的接口（GET /api/files/:name，ADR-0024）回什么：响应头的规则和 Range 的解读。纯函数，路由在 api.ts

/** 一段字节，start、end 都含在内（同 HTTP 的 Range） */
export type ServedRange = { start: number; end: number };

/**
 * 照 Range 请求头和文件的大小定回什么：
 * - whole：回整个文件（200）。没有 Range、单位不是 bytes、几个范围的、写法不对（两头都没写、前面比后面大、
 *   带别的字符）都是这样（RFC 9110：认不得的 Range 当作没有）；
 * - partial：回这一段（206）。认单个范围的三种写法：`bytes=a-b`（b 超出文件时截到末尾）、`bytes=a-`（到末尾）、
 *   `bytes=-n`（最后 n 个字节，超过文件的大小时是整个文件）；
 * - unsatisfiable：范围不成立（416）：a 不小于文件的大小、`bytes=-0`、空文件。
 */
export function parseRange(
  header: string | undefined,
  size: number,
): { kind: 'whole' } | { kind: 'partial'; range: ServedRange } | { kind: 'unsatisfiable' } {
  const match = header === undefined ? null : /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match) return { kind: 'whole' };
  const [, first = '', last = ''] = match;
  if (first === '' && last === '') return { kind: 'whole' };
  if (first === '') {
    const suffix = Number(last);
    if (suffix === 0 || size === 0) return { kind: 'unsatisfiable' };
    return { kind: 'partial', range: { start: Math.max(0, size - suffix), end: size - 1 } };
  }
  const start = Number(first);
  const end = last === '' ? undefined : Number(last);
  if (end !== undefined && end < start) return { kind: 'whole' };
  if (start >= size) return { kind: 'unsatisfiable' };
  return { kind: 'partial', range: { start, end: Math.min(end ?? size - 1, size - 1) } };
}

/**
 * 内容相关的响应头：
 * - Content-Type 照类型表；文本类（text/*、application/json）带 `; charset=utf-8`；`text/html` 一律当
 *   `text/plain; charset=utf-8` 给（她写的 HTML 不在面板的地址下运行）；
 * - 图片、视频、音频平时内联（不写 Content-Disposition，面板的 <img>、<video>、<audio> 直接引用），别的类型一律
 *   `attachment`；
 * - 给了 download（给人看的文件名，查询参数里的）时不管什么类型都是 `attachment`，文件名用它（整理、对上扩展名，
 *   见 downloadName）。
 */
export function contentHeaders(
  type: FileType,
  download: string | undefined,
): Record<string, string> {
  const contentType =
    type.mediaType === 'text/html'
      ? 'text/plain; charset=utf-8'
      : type.category === 'text'
        ? `${type.mediaType}; charset=utf-8`
        : type.mediaType;
  const inline =
    download === undefined &&
    (type.category === 'image' || type.category === 'video' || type.category === 'audio');
  return {
    'Content-Type': contentType,
    ...(inline
      ? {}
      : {
          'Content-Disposition': attachment(
            download === undefined ? undefined : downloadName(download, type),
          ),
        }),
  };
}

/**
 * download 给的文件名整理成下载时存的名字：照发送文件的整理规矩去掉路径、控制字符、改变文字方向的字符、首尾的
 * 空白和点（另去掉双引号），再让扩展名对上存着的类型（第 3 步换扩展名的规矩，withExtension）：
 * - 扩展名是这种类型常见的就留着（photo.jpeg 是 JPEG；她写的代码文件存成 text/plain，deploy.sh 也留着）；
 * - 是认得的别的扩展名时换成标准的（PNG 的 evil.exe 存成 evil.png）；
 * - 没有扩展名、认不得的补上标准的（报告 是 报告.pdf，report.final 是 report.final.pdf）。
 * 整理完是空的时为 undefined
 */
export function downloadName(raw: string, type: FileType): string | undefined {
  const name = sanitizeFileName(raw.replace(/"/g, ''));
  if (name === undefined) return undefined;
  return withExtension(name, {
    standard: type.extension,
    accepted: acceptedExtensions(type),
    replaceable: (extension) => isKnownExtension(extension) || textExtensions.has(extension),
  });
}

/**
 * 这种类型算对得上的扩展名（小写）：网址下载认的（extensionsOf），加上她写的文本文件里对应这个类型的（如 text/plain
 * 的 sh、py，text/html 的 htm）
 */
function acceptedExtensions(type: FileType): ReadonlySet<string> {
  return new Set([
    ...extensionsOf(type),
    ...[...textExtensions].filter((extension) => textMediaTypeOf(extension) === type.mediaType),
  ]);
}

/**
 * 每个文件的响应都带的：不许浏览器猜类型（nosniff）；直接打开时也不能运行脚本（CSP 的 sandbox，不给
 * allow-scripts）。只管当成顶层页面打开的时候，<img>、<video>、<audio> 引用的不受影响。带 allow-same-origin：
 * 只写 sandbox 时页面的来源变成不透明的，Chrome 直接打开视频、音频时播放器连自己的地址都取不到（实测
 * networkState 是 NO_SOURCE）。加上它不放出别的能力：没有 allow-scripts，脚本照样不能运行（实测带 <script> 的
 * HTML 加上这条 CSP 不执行）；而且这个接口本来就把 HTML 当纯文字给，不会当网页打开
 */
export const fileSafetyHeaders: Readonly<Record<string, string>> = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': 'sandbox allow-same-origin',
});

/**
 * `attachment` 的 Content-Disposition。给了文件名（已经整理好的，见 downloadName）时写成
 * `filename="<ASCII 的退路>"; filename*=UTF-8''<百分号编码>`（RFC 6266），两处是同一个名字：退路里 ASCII 可见
 * 字符以外的换成 `_`。没有文件名时只有 `attachment`
 */
export function attachment(name: string | undefined): string {
  if (name === undefined) return 'attachment';
  // 按码点换：一个汉字、一个表情都是一个 _
  const fallback = name.replace(/[^\x20-\x7e]|\\/gu, '_');
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
