import { ToolError } from '../../core/index.js';
import { extensionOf, sanitizeFileName } from './file-name.js';
import type { PreparedFile } from './types.js';

// 她写的文本文件（send_text_file，ADR-0024）：只收纯文本的格式，UTF-8 原样写入，单个最大 1 MB

/** 一个文本文件最多多少字节（UTF-8 编码以后） */
export const maxTextFileBytes = 1024 * 1024;

/**
 * 收的扩展名（小写）。md、csv、json、html、htm 有自己的媒体类型，其余都是 text/plain。代码文件含脚本
 * （sh、py 等）：内容是她自己写的
 */
export const textExtensions: ReadonlySet<string> = new Set([
  // 文档与数据
  ...['md', 'markdown', 'txt', 'text', 'csv', 'tsv', 'json', 'jsonl', 'html', 'htm', 'xml'],
  ...['yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'properties', 'log', 'tex', 'bib'],
  ...['rst', 'adoc', 'org'],
  // 字幕、歌词
  ...['srt', 'vtt', 'ass', 'ssa', 'lrc'],
  // 代码
  ...['py', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'java', 'kt', 'kts', 'scala', 'go', 'rs'],
  ...['c', 'h', 'cpp', 'cc', 'cxx', 'hpp', 'hh', 'cs', 'swift', 'm', 'mm', 'rb', 'php', 'pl'],
  ...['lua', 'r', 'dart', 'sql', 'vue', 'svelte', 'css', 'scss', 'sass', 'less', 'graphql'],
  ...['proto', 'gradle', 'cmake', 'diff', 'patch'],
  // 脚本
  ...['sh', 'bash', 'zsh', 'fish', 'ps1', 'bat', 'cmd'],
]);

const textMediaTypes: Readonly<Record<string, string>> = {
  md: 'text/markdown',
  markdown: 'text/markdown',
  csv: 'text/csv',
  json: 'application/json',
  html: 'text/html',
  htm: 'text/html',
};

/** 扩展名（不分大小写）对应的媒体类型；不收的为 undefined */
export function textMediaTypeOf(extension: string): string | undefined {
  const lower = extension.toLowerCase();
  if (!textExtensions.has(lower)) return undefined;
  return textMediaTypes[lower] ?? 'text/plain';
}

/** 文件名重复按什么比：Unicode 规范化（NFC）以后不分大小写 */
function nameKey(name: string): string {
  return name.normalize('NFC').toLowerCase();
}

/**
 * 检查、准备她写的文本文件（个数由工具检查）。照文件的先后，每个文件依次查：文件名整理以后是空的、没有扩展名、
 * 扩展名不收、内容是空的（去掉首尾空白以后）、UTF-8 编码以后超过 1 MB、文件名和前面的重复（整理以后，见 nameKey）；
 * 碰到第一处不对就以 ToolError 结束，一个都不准备。文件名照 sanitizeFileName 整理，扩展名用她给的；
 * 内容去掉 NUL（文件存储认文本时不收含 NUL 的内容）以后原样编码成 UTF-8（不加 BOM，不改换行），检查也按去掉以后
 * 的内容。都按文件发
 */
export function prepareTextFiles(
  files: ReadonlyArray<{ filename: string; content: string }>,
): PreparedFile[] {
  const seen = new Set<string>();
  const encoder = new TextEncoder();
  return files.map((file, index) => {
    const which = `第 ${index + 1} 个文件`;
    const name = sanitizeFileName(file.filename);
    if (name === undefined) throw new ToolError(`${which}：filename 不可为空`);
    const extension = extensionOf(name);
    if (extension === undefined) throw new ToolError(`${which}：filename 须带扩展名`);
    const mediaType = textMediaTypeOf(extension);
    if (mediaType === undefined) {
      throw new ToolError(`${which}：不支持此扩展名（.${extension}），仅支持纯文本格式`);
    }
    const content = file.content.replaceAll('\0', '');
    if (content.trim() === '') throw new ToolError(`${which}：content 不可为空`);
    const data = encoder.encode(content);
    if (data.length > maxTextFileBytes) throw new ToolError(`${which}：内容超过 1 MB`);
    const key = nameKey(name);
    if (seen.has(key)) throw new ToolError(`文件名重复：${name}`);
    seen.add(key);
    return { index, name, mediaType, category: 'text', bytes: data.length, data, send: 'document' };
  });
}
