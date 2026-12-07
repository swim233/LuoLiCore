import type { ChatFile, ChatFileGroup, ChatFileKind, ChatPart } from '@luoli/ui/chat';
import type { SentFile, SentFileFailure, SentFileGroup, SentFilesUi } from '../../server/types';

/* 她发出的文件（发送文件的两个工具，ADR-0024）：核心服务把发出了哪些文件放在工具结果的 ui 里（SentFilesUi，
   类型和说明在 src/server/types.ts），这里把它变成库的 files 块（@luoli/ui/chat 的 ChatPart）。纯函数，不碰 DOM。
   三处是同一份数据（数据接口、SSE 的 message 事件、对话接口的流里 tool-output-available 的 output），
   历史消息和自己这个标签页里正在出的回复共用这一个转换（model/bubble.ts 两处都调它），所以样子一样。
   对应：
   - 组：kind 原样；文件：种类、名称原样，meta 是「格式 · 大小」（核心服务算好的两段，面板不另算）；
   - src 是把 file（luoli-file:<名字>）换成 /api/files/<名字>，没有 file（Telegram 会话里文件不存）就没有 src，库画成「未保存」；
     download 是 src 加 ?download=<编码后的文件名>（接口照它作为附件下载），没有 src 就没有；
   - 宽高有就带上；时长（秒）换成毫秒；
   - 说明文字原样（纯文字）；没发出的每个写成「网址：原因」（全角冒号）。
   形状不对、字段缺了的 ui 当作没有，调用方照旧画工具那一行，不让坏数据把气泡弄崩。 */

/** 发送文件的两个工具的名字 */
export const SEND_FILE_TOOLS: ReadonlySet<string> = new Set(['send_file', 'send_text_file']);

const FILE_KINDS: ReadonlySet<string> = new Set<ChatFileKind>([
  'image',
  'animation',
  'video',
  'audio',
  'document',
  'archive',
]);
const GROUP_KINDS: ReadonlySet<string> = new Set<SentFileGroup['kind']>([
  'album',
  'documents',
  'audio',
  'single',
]);
const FILE_SCHEME = 'luoli-file:';

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function sentFileOf(v: unknown): SentFile | null {
  if (!isObject(v)) return null;
  if (!isStr(v.kind) || !FILE_KINDS.has(v.kind)) return null;
  if (!isStr(v.name) || !v.name || !isStr(v.format) || !isStr(v.size)) return null;
  // 地址：有就必须是 luoli-file:<名字>
  if (
    v.file !== undefined &&
    (!isStr(v.file) || !v.file.startsWith(FILE_SCHEME) || v.file.length <= FILE_SCHEME.length)
  )
    return null;
  return v as unknown as SentFile;
}

/** 工具结果里认出 SentFilesUi：不是这种数据、形状不对（缺字段、种类不认识、组或文件是空的、地址写法不对）都是 null */
export function sentFilesOf(output: unknown): SentFilesUi | null {
  if (!isObject(output) || output.type !== 'luoli-content') return null;
  const ui = output.ui;
  if (!isObject(ui) || ui.type !== 'luoli-sent-files') return null;
  if (!Array.isArray(ui.groups) || ui.groups.length === 0) return null;
  for (const g of ui.groups) {
    if (!isObject(g) || !isStr(g.kind) || !GROUP_KINDS.has(g.kind)) return null;
    if (!Array.isArray(g.files) || g.files.length === 0) return null;
    for (const f of g.files) if (!sentFileOf(f)) return null;
  }
  if (ui.caption !== undefined && !isStr(ui.caption)) return null;
  if (ui.failed !== undefined) {
    if (!Array.isArray(ui.failed)) return null;
    for (const x of ui.failed) if (!isObject(x) || !isStr(x.url) || !isStr(x.reason)) return null;
  }
  return ui as unknown as SentFilesUi;
}

/** luoli-file:<名字> → 取文件的路径 /api/files/<名字> */
export const fileHref = (file: string): string =>
  `/api/files/${encodeURIComponent(file.slice(FILE_SCHEME.length))}`;

/** 下载的路径：取文件的路径加 ?download=<编码后的文件名>（作为附件下载，名字是这个文件名） */
export const downloadHref = (src: string, name: string): string =>
  `${src}?download=${encodeURIComponent(name)}`;

function fileOf(f: SentFile): ChatFile {
  const src = f.file === undefined ? undefined : fileHref(f.file);
  return {
    kind: f.kind,
    name: f.name,
    meta: `${f.format} · ${f.size}`,
    ...(src === undefined ? {} : { src, download: downloadHref(src, f.name) }),
    ...(isNum(f.width) && f.width > 0 ? { width: f.width } : {}),
    ...(isNum(f.height) && f.height > 0 ? { height: f.height } : {}),
    ...(isNum(f.duration) && f.duration >= 0 ? { durationMs: Math.round(f.duration * 1000) } : {}),
  };
}

/** 没发出的一个：「网址：原因」（全角冒号） */
export const unsentLine = (x: SentFileFailure): string => `${x.url}：${x.reason}`;

/** SentFilesUi → 库的 files 块 */
export function filesPartOfUi(ui: SentFilesUi): Extract<ChatPart, { kind: 'files' }> {
  const groups: ChatFileGroup[] = ui.groups.map((g) => ({
    kind: g.kind,
    files: g.files.map(fileOf),
  }));
  const caption = ui.caption?.trim();
  const unsent = (ui.failed ?? []).map(unsentLine);
  return {
    kind: 'files',
    groups,
    ...(caption ? { caption } : {}),
    ...(unsent.length ? { unsent } : {}),
  };
}

/**
 * 一个工具调用的段该不该换成文件块：是发送文件的两个工具之一、已经有结果（output-available）、结果里的 ui 认得出才换，
 * 返回文件块；别的情况（还在调用、出错、没有 ui、形状不对）返回 null，调用方照旧画工具那一行
 */
export function sentFilesPart(
  tool: string,
  state: string,
  output: unknown,
): Extract<ChatPart, { kind: 'files' }> | null {
  if (!SEND_FILE_TOOLS.has(tool) || state !== 'output-available') return null;
  const ui = sentFilesOf(output);
  return ui ? filesPartOfUi(ui) : null;
}
