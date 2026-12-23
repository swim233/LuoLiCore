import { unfinishedToolCall, type MessageChunk } from '../core/index.js';
import { clip } from './clip.js';
import { contentImages, trimToolOutput } from './parts.js';
import type { Summarize } from './tool-summary.js';
import { definedSize, fileScheme, fileSrc } from './views.js';
import type { ImageInfo, LivePart, LiveReasoning, LiveText, LiveTool } from './types.js';
import { skippedLookup } from './worker/lookups.js';

// 把模型的流转成一段一段的思考、文字、工具调用（LivePart）。「此刻」的现场（live.ts）和 worker 的过程（worker/process.ts）
// 共用：截短、抹密钥、图片、摘要都在这里，两处看到的样子相同

/** 错误说明最多留这么多个字符 */
const errorChars = 200;

/** 工具参数的 JSON 最多留这么多个字符 */
const inputChars = 2000;
/** 参数太长时里面的字符串值各自截短，最短截到这么多个字符 */
const shortestString = 20;

/** 段变了一处；index 是 parts 的下标 */
export type PartChange =
  | { type: 'reasoning-start'; index: number; part: LiveReasoning }
  | { type: 'reasoning-delta'; index: number; text: string }
  | { type: 'reasoning-end'; index: number; part: LiveReasoning }
  /** 文字接上 text；这一段第一次有字时才建 */
  | { type: 'text-delta'; index: number; part: LiveText; text: string }
  | { type: 'tool-start'; index: number; part: LiveTool }
  | { type: 'tool-end'; index: number; part: LiveTool }
  /** 这一步作废了，只留前 keep 段 */
  | { type: 'reset'; step: number; keep: number };

export type StreamParts = {
  /** 收到流里的一段：改 parts，改了的交给 changed。和段无关的不管 */
  apply(chunk: MessageChunk): void;
  /** 这一段思考开始了、还没结束 */
  reasoning(id: string): boolean;
  /** 不会再有了：还开着的思考结束，没有结果的工具调用以「工具调用未完成」结束 */
  settle(): void;
};

/**
 * 一次回复、worker 的一次请求各建一个。parts 由调用方给，只在这里改；每改一处，马上在同一个同步步骤里调一次
 * changed。step 是此刻第几步，流里每来一个 start-step 加一（回复从 0 起；worker 的流里没有 start-step）
 */
export function createStreamParts({
  parts,
  step = 0,
  changed,
  now,
  redact,
  summarize,
}: {
  parts: LivePart[];
  step?: number;
  changed: (change: PartChange) => void;
  /** 此刻，ISO */
  now: () => string;
  /** 抹掉错误说明里的 key、token */
  redact: (text: string) => string;
  /** 工具调用给界面看的一句话和显示名（见 tool-summary.ts） */
  summarize: Summarize;
}): StreamParts {
  // 还开着的文字段、思考段：流里的 id → parts 的下标（文字段在第一次有字时才建）
  const texts = new Map<string, number | undefined>();
  const reasonings = new Map<string, number>();
  // 工具调用：调用 id → 工具名（参数开始流出时就知道），以及 parts 的下标（开始调用后）
  const tools = new Map<string, { name: string; input?: unknown; part?: number }>();
  // 这一步从 parts 的哪个下标开始（reset-step 时从这里截掉）
  let stepStart = parts.length;

  function endReasoning(index: number): void {
    const part = parts[index] as LiveReasoning;
    if (part.endedAt !== undefined) return;
    part.endedAt = now();
    changed({ type: 'reasoning-end', index, part });
  }

  function appendText(id: string, text: string): void {
    let index = texts.get(id);
    if (index === undefined) {
      index = parts.push({ type: 'text', step, text: '' }) - 1;
      texts.set(id, index);
    }
    const part = parts[index] as LiveText;
    part.text += text;
    changed({ type: 'text-delta', index, part, text });
  }

  function startTool(callId: string, name: string, input: unknown): number {
    const known = tools.get(callId);
    if (known?.part !== undefined) return known.part;
    const summary = summarize(name, input);
    const title = summarize.title(name);
    const part: LiveTool = {
      type: 'tool',
      step,
      callId,
      name,
      input: clipInput(input),
      startedAt: now(),
      ...(title !== undefined ? { title } : {}),
      ...(summary !== undefined ? { summary } : {}),
    };
    const index = parts.push(part) - 1;
    tools.set(callId, { name, input, part: index });
    changed({ type: 'tool-start', index, part });
    return index;
  }

  function endTool(
    callId: string,
    result: { ok: true; output: unknown } | { ok: false; error: string },
  ): void {
    const known = tools.get(callId);
    const index = known?.part ?? startTool(callId, known?.name ?? '?', undefined);
    const part = parts[index] as LiveTool;
    if (part.endedAt !== undefined) return;
    part.endedAt = now();
    part.ok = result.ok;
    if (result.ok) {
      const images = outputImages(result.output);
      if (images.length > 0) part.images = images;
      part.output = trimToolOutput(result.output);
      const skipped = skippedLookup(part.name, result.output);
      if (skipped) part.skipped = skipped;
    } else {
      part.error = clip(firstLine(redact(result.error)), errorChars);
    }
    // 有了结果（出错时没有）再给一次摘要
    const summary = summarize(
      part.name,
      tools.get(callId)?.input,
      result.ok ? result.output : undefined,
    );
    if (summary !== undefined) part.summary = summary;
    else delete part.summary;
    changed({ type: 'tool-end', index, part });
  }

  return {
    apply(chunk) {
      switch (chunk.type) {
        case 'start-step':
          step++;
          stepStart = parts.length;
          return;
        case 'reasoning-start': {
          const part: LiveReasoning = { type: 'reasoning', step, text: '', startedAt: now() };
          const index = parts.push(part) - 1;
          reasonings.set(chunk.id, index);
          changed({ type: 'reasoning-start', index, part });
          return;
        }
        case 'reasoning-delta': {
          const index = reasonings.get(chunk.id);
          if (index === undefined) return;
          (parts[index] as LiveReasoning).text += chunk.delta;
          changed({ type: 'reasoning-delta', index, text: chunk.delta });
          return;
        }
        case 'reasoning-end': {
          const index = reasonings.get(chunk.id);
          if (index !== undefined) endReasoning(index);
          reasonings.delete(chunk.id);
          return;
        }
        case 'text-start':
          texts.set(chunk.id, undefined);
          return;
        case 'text-delta':
          appendText(chunk.id, chunk.delta);
          return;
        case 'text-end':
          texts.delete(chunk.id);
          return;
        case 'tool-input-start':
          tools.set(chunk.toolCallId, { name: chunk.toolName });
          return;
        case 'tool-input-available':
        case 'tool-input-error':
          startTool(chunk.toolCallId, chunk.toolName, chunk.input);
          return;
        case 'tool-output-available':
          endTool(chunk.toolCallId, { ok: true, output: chunk.output });
          return;
        case 'tool-output-error':
          endTool(chunk.toolCallId, { ok: false, error: chunk.errorText });
          return;
        case 'tool-output-denied':
          endTool(chunk.toolCallId, { ok: false, error: '工具调用被拒绝' });
          return;
        case 'reset-step':
          parts.splice(stepStart);
          texts.clear();
          reasonings.clear();
          for (const [callId, known] of tools) {
            if (known.part !== undefined && known.part >= stepStart) tools.delete(callId);
          }
          changed({ type: 'reset', step, keep: stepStart });
          return;
        default:
          return;
      }
    },

    reasoning: (id) => reasonings.has(id),

    settle() {
      parts.forEach((part, index) => {
        if (part.type === 'reasoning') endReasoning(index);
      });
      for (const [callId, known] of tools) {
        if (known.part !== undefined) endTool(callId, { ok: false, error: unfinishedToolCall });
      }
    },
  };
}

/** 最近开始、还没结束的那个工具；没有时 undefined */
export function runningTool(parts: readonly LivePart[]): LiveTool | undefined {
  return parts.findLast(
    (part): part is LiveTool => part.type === 'tool' && part.endedAt === undefined,
  );
}

/** 工具结果里文件存储的图片 */
function outputImages(output: unknown): ImageInfo[] {
  return contentImages(output)
    .filter((image) => image.url.startsWith(fileScheme))
    .map((image) => ({ src: fileSrc(image.url), ...definedSize(image) }));
}

/**
 * 工具参数的 JSON，最多 inputChars 个字符。太长时把里面太长的字符串值截到同一个长度（以「…」结尾），截完仍能解析；
 * 这个长度取整个放得下的最大的那个，折半找。截到 shortestString 仍放不下的（字段很多等）截整串
 */
function clipInput(input: unknown): string {
  // 一个字符最多占两个 UTF-16 单位：超过上限两倍的不用数就知道放不下
  const fits = (text: string) => text.length <= inputChars * 2 && [...text].length <= inputChars;
  const full = json(input);
  if (fits(full)) return full;
  // 先把每个字符串截到上限，下面反复转的是这一份：很长的字符串只展开一次
  let short: unknown;
  try {
    short = JSON.parse(json(input, inputChars));
  } catch {
    // 参数转不了 JSON，得到的是 String 的结果
    return clip(full, inputChars);
  }
  let best = json(short, shortestString);
  if (!fits(best)) return clip(full, inputChars);
  let low = shortestString;
  let high = inputChars;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    const text = json(short, middle);
    if (fits(text)) {
      best = text;
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  return best;
}

/** 转成 JSON，转不了时是 String 的结果；给了 stringChars 时每个字符串值最多这么多个字符 */
function json(value: unknown, stringChars?: number): string {
  if (value === undefined) return '';
  const shorten = (_key: string, item: unknown) =>
    typeof item === 'string' && stringChars !== undefined ? clip(item, stringChars) : item;
  try {
    return JSON.stringify(value, shorten) ?? String(value);
  } catch {
    return String(value);
  }
}

function firstLine(text: string): string {
  return text.trim().split(/\r?\n/, 1)[0] ?? '';
}
