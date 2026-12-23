import type { ToolSkipped } from '../../server/types';
import { getToolName, isToolUIPart } from 'ai';
import type { MsgRow, Part } from './types';

/* 读 UI 消息里的段：文字、思考、图片、工具调用。不认识的段（step-start、data-* 等）调用方忽略就行 */

type TextPart = Extract<Part, { type: 'text' }>;
type ReasoningPart = Extract<Part, { type: 'reasoning' }>;
type FilePart = Extract<Part, { type: 'file' }>;
/** 工具调用的段（type 是 tool-<工具名>，或 dynamic-tool） */
type ToolPart = Extract<Part, { toolCallId: string }>;

export const isText = (p: Part): p is TextPart => p.type === 'text';
export const isReasoning = (p: Part): p is ReasoningPart => p.type === 'reasoning';
export const isFile = (p: Part): p is FilePart => p.type === 'file';
export const isTool = (p: Part): p is ToolPart => isToolUIPart(p as never);
export const toolName = (p: ToolPart): string => getToolName(p as never);
/** 工具调用段上的输入、结果、出错的字（段的类型里没有这几项，各处从这里取） */
export function toolFields(p: object): { input: unknown; output: unknown; errorText?: string } {
  const t = p as { input?: unknown; output?: unknown; errorText?: string };
  return { input: t.input, output: t.output, errorText: t.errorText };
}

/** 消息里的文字（各段连起来） */
export function textOf(row: MsgRow): string {
  return row.message.parts
    .filter(isText)
    .map((p) => p.text)
    .join('');
}

/** 消息作者：用户消息有，助手消息没有 */
export const authorOf = (row: MsgRow) => row.message.metadata?.author;

/** 「此刻」里工具行的参数：实时的（服务给的 JSON 字符串，最多 2000 字，一般仍能解析）和历史消息里的（对象）都用它压成一行。
    第一个字符串参数（如网址）原样，其余写成 名=值，如「https://example.com offset=0 mode=article」 */
export function argsLine(input: unknown, max = 70): string {
  let v = input;
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v);
    } catch {
      /* 被截断的 JSON：原样 */
    }
  }
  let s: string;
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    s = Object.entries(v)
      .map(([k, x], i) =>
        typeof x === 'string' ? (i === 0 ? x : `${k}=${x}`) : `${k}=${JSON.stringify(x)}`,
      )
      .join(' ');
  } else if (typeof v === 'string') s = v;
  else s = v === undefined ? '' : (JSON.stringify(v) ?? String(v));
  s = s.replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max) + '…' : s;
}

/** 「此刻」里展开看的结果：没截短、本身是对象或数组的排成带缩进的几行。核心服务推来的是一行紧凑的 JSON，
    历史消息那条路 toolOutput 已经排过：两条路都过一遍，刷新前后一个样子。截短了的、普通文字原样 */
export function nowOutput<T extends { text: string; truncated: boolean }>(output: T): T {
  if (output.truncated || !/^\s*[[{]/.test(output.text)) return output;
  try {
    return { ...output, text: JSON.stringify(JSON.parse(output.text), null, 2) };
  } catch {
    return output;
  }
}

/** 工具结果里的文字与图片：字符串、带图片的 luoli-content、其他能转成 JSON 的值 */
export function toolOutput(output: unknown): {
  text: string;
  images: { url: string; mediaType?: string }[];
} {
  if (typeof output === 'string') return { text: output, images: [] };
  if (
    output &&
    typeof output === 'object' &&
    (output as { type?: unknown }).type === 'luoli-content'
  ) {
    const parts = (output as { parts?: unknown }).parts;
    const text: string[] = [];
    const images: { url: string; mediaType?: string }[] = [];
    if (Array.isArray(parts))
      for (const p of parts as Record<string, unknown>[]) {
        if (p.type === 'text' && typeof p.text === 'string') text.push(p.text);
        else if (p.type === 'image' && typeof p.url === 'string')
          images.push({
            url: p.url,
            mediaType: typeof p.mediaType === 'string' ? p.mediaType : undefined,
          });
      }
    return { text: text.join('\n'), images };
  }
  if (output === undefined) return { text: '', images: [] };
  return { text: JSON.stringify(output, null, 2) ?? '', images: [] };
}

/** 没有执行、也不算出错的调用（搜索、读网页满了次数）：摘要后面接这一句 */
export const skippedText = (s: ToolSkipped) => `未执行（已达 ${s.limit} 次上限）`;
export const withSkipped = (summary: string, s: ToolSkipped | undefined) =>
  s ? [summary, skippedText(s)].filter(Boolean).join(' · ') : summary;
