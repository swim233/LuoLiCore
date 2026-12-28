import { APICallError, type LanguageModel } from 'ai';
import type { MockLanguageModelV4 } from 'ai/test';
import { vi } from 'vitest';
import {
  conversationDefaults,
  type ConversationSettings,
  type ConversationSettingsSource,
} from './conversation.js';
import type { FileUploads } from './file-refs.js';
import type { Logger } from './logger.js';
import type { MessageChunk } from './message.js';
import type { PriorNotes } from './prompt.js';
import { segmentDefaults, type SegmentOptions } from './segments.js';
import type { SessionHeaders, SourceList } from './sources.js';

// 核心的测试共用的东西

type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
/** mock 模型吐出的一段 */
export type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;
export type FinishPart = Extract<StreamPart, { type: 'finish' }>;
/** mock 模型收到的一次请求 */
export type CallOptions = MockLanguageModelV4['doStreamCalls'][number];

/**
 * 模型报的用量：默认输入 1、输出 1。null 表示模型没报这一项；noCache 是输入减去命中缓存的，text 是输出减去推理的
 */
export function usage({
  input = 1,
  output = 1,
  cacheRead,
  reasoning,
  raw,
}: {
  input?: number | null;
  output?: number | null;
  cacheRead?: number;
  reasoning?: number;
  raw?: FinishPart['usage']['raw'];
} = {}): FinishPart['usage'] {
  return {
    inputTokens: {
      total: input ?? undefined,
      noCache: input === null ? undefined : input - (cacheRead ?? 0),
      cacheRead,
      cacheWrite: undefined,
    },
    outputTokens: {
      total: output ?? undefined,
      text: output === null ? undefined : output - (reasoning ?? 0),
      reasoning,
    },
    ...(raw ? { raw } : {}),
  };
}

/** 一步的结束段；用量默认见 usage() */
export function finish(
  reason: FinishPart['finishReason']['unified'] = 'stop',
  used: FinishPart['usage'] = usage(),
): StreamPart {
  return { type: 'finish', finishReason: { unified: reason, raw: undefined }, usage: used };
}

/** 一段文字（开始、各个增量、结束），不带结束段 */
export function textParts(...deltas: string[]): StreamPart[] {
  return [
    { type: 'text-start', id: 't' },
    ...deltas.map((delta): StreamPart => ({ type: 'text-delta', id: 't', delta })),
    { type: 'text-end', id: 't' },
  ];
}

/** 一次工具调用的各段（参数分一个增量发完），不带结束段 */
export function toolCall(
  toolName: string,
  input: unknown = {},
  id = `call-${toolName}`,
): StreamPart[] {
  const json = JSON.stringify(input);
  return [
    { type: 'tool-input-start', id, toolName },
    { type: 'tool-input-delta', id, delta: json },
    { type: 'tool-input-end', id },
    { type: 'tool-call', toolCallId: id, toolName, input: json },
  ];
}

/** 调用工具的一步：给出的各段（工具调用，可以带一段文字）加上 tool-calls 的结束段 */
export const calls = (...parts: StreamPart[][]): StreamPart[] => [
  ...parts.flat(),
  finish('tool-calls'),
];

/** 只有一段文字的完整回答；用量默认见 usage() */
export const answer = (text: string, used?: FinishPart['usage']): StreamPart[] => [
  ...textParts(text),
  finish('stop', used),
];

/**
 * 模型接口回的 HTTP 错误；不给 statusCode 时是连不上。带 retry-after-ms: 0，SDK 重试时不等待。
 * 能不能重试默认由 SDK 按状态码定（连不上算能重试），给了 retryable 以它为准；body 是响应体，默认没有
 */
export function httpError(
  statusCode?: number,
  { retryable, body }: { retryable?: boolean; body?: string } = {},
): APICallError {
  return new APICallError({
    message: statusCode === undefined ? 'Cannot connect to API' : `HTTP ${statusCode}`,
    url: 'http://mock.test/v1/chat/completions',
    requestBodyValues: {},
    statusCode,
    responseHeaders: { 'retry-after-ms': '0' },
    responseBody: body,
    isRetryable: retryable ?? (statusCode === undefined ? true : undefined),
  });
}

/** 网关的内容过滤回的 400（真实的样子）：code 是空的，只有说明里写着 content_filter。SDK 自己认为不能重试 */
export function contentFiltered(
  responseHeaders: Record<string, string> = { 'retry-after-ms': '0' },
): APICallError {
  const message =
    'CodeArts: 抱歉，我无法提供建议。(ModelArts.81011.403) (HTTP 400, content_filter)';
  return new APICallError({
    message,
    url: 'http://mock.test/v1/chat/completions',
    requestBodyValues: {},
    statusCode: 400,
    responseHeaders,
    responseBody: JSON.stringify({ error: { message, type: 'invalid_request_error', code: null } }),
  });
}

/** 余额不足，回的是 statusCode */
export const outOfQuota = (statusCode: number): APICallError =>
  httpError(statusCode, {
    body: JSON.stringify({ error: { message: 'no quota left', code: 'insufficient_quota' } }),
  });

/** 开始返回以后在流里报的内容过滤 */
export const filteredInStream: StreamPart = {
  type: 'error',
  error: { message: 'refused (HTTP 400, content_filter)', type: 'invalid_request_error' },
};

/** 401：key 不对，不重试 */
export function unauthorized(): APICallError {
  return new APICallError({
    message: 'Unauthorized',
    url: 'https://example.invalid/v1/chat/completions',
    requestBodyValues: {},
    statusCode: 401,
    isRetryable: false,
  });
}

/** 中止时 fetch 抛的错 */
export const abortError = () => new DOMException('This operation was aborted', 'AbortError');

/** 吐完 parts 以后挂着，直到 signal 中止时以 AbortError 出错（像 fetch；已经中止的立即出错） */
export function hangUntilAbort(
  parts: StreamPart[],
  signal: AbortSignal | undefined,
): ReadableStream<StreamPart> {
  return new ReadableStream<StreamPart>({
    start(controller) {
      for (const part of parts) controller.enqueue(part);
      const stop = () => controller.error(abortError());
      if (signal?.aborted) stop();
      else signal?.addEventListener('abort', stop, { once: true });
    },
  });
}

/** 模型第 call 次调用收到的 prompt（含 system），每条消息的内容拼成一段文本，文字以外的部分写成 <类型> */
export function promptOf(
  model: MockLanguageModelV4,
  call: number,
): Array<{ role: string; text: string }> {
  return (model.doStreamCalls[call]?.prompt ?? []).map((m) => ({
    role: m.role,
    text:
      typeof m.content === 'string'
        ? m.content
        : m.content.map((part) => (part.type === 'text' ? part.text : `<${part.type}>`)).join(''),
  }));
}

export async function readAll(stream: ReadableStream<MessageChunk>): Promise<MessageChunk[]> {
  const chunks: MessageChunk[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return chunks;
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 两件事同时改一条消息时，两边都是几个微任务里做完的，谁先读、谁先写全看差几拍：后开始的晚 0 到 39 个微任务各试一次
 * （等 afterTicks(lag)）
 */
export const lags = Array.from({ length: 40 }, (_, lag) => lag);
export async function afterTicks(lag: number): Promise<void> {
  for (let i = 0; i < lag; i++) await Promise.resolve();
}

// 载入时就留下真的那两个：测试换上假时钟以后，until 仍按真实的时间等
const realSetTimeout = globalThis.setTimeout;
const realNow = performance.now.bind(performance);

/** 用真实时间轮询，直到 check 成立；超过 timeoutMs 毫秒抛错。换了假时钟时也能用，假时钟不会因此走动 */
export async function until(
  check: () => boolean | Promise<boolean>,
  timeoutMs = 2000,
): Promise<void> {
  const deadline = realNow() + timeoutMs;
  while (!(await check())) {
    if (realNow() > deadline) throw new Error('等待超时');
    await new Promise((resolve) => realSetTimeout(resolve, 5));
  }
}

/**
 * 换了假时钟（Date、setTimeout、clearTimeout）时，走到 check 成立：默认一毫秒一毫秒地走，mock 模型吐每一段都要一个定时器。
 * 每走一毫秒真的也过一毫秒，等真的读写（读提示词文件）时假时钟不会跑到前面去，把时限走完。
 * hanging 给了时，它为真（模型停住不输出，见 hangUntilAbort）的时候改成一秒一秒地走，很快就到时限。
 * 真的过了 10 秒还不成立就抛错：不停的话，用例超时以后它还在转，会拨到下一条用例的假时钟
 */
export async function walkUntil(
  check: () => boolean,
  hanging: () => boolean = () => false,
): Promise<void> {
  const deadline = realNow() + 10_000;
  while (!check()) {
    if (realNow() > deadline) throw new Error('等待超时');
    await vi.advanceTimersByTimeAsync(hanging() ? 1000 : 1);
    await new Promise((resolve) => realSetTimeout(resolve, 1));
  }
}

/** 同 walkUntil，走到 promise 有结果，返回它的结果 */
export async function walkTo<T>(promise: Promise<T>, hanging?: () => boolean): Promise<T> {
  let settled = false;
  const settle = () => (settled = true);
  promise.then(settle, settle);
  await walkUntil(() => settled, hanging);
  return promise;
}

/** 把假的 Date 往后拨 */
export function advance(ms: number): void {
  vi.setSystemTime(Date.now() + ms);
}

/** 一个开关：wait() 在 open() 之前一直挂着 */
export function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, wait: () => opened };
}

export type LogEntry = {
  level: 'info' | 'warn' | 'error';
  msg: string;
  fields: Record<string, unknown>;
};

/** 记下每一行日志的 logger */
export function recordingLogger(): { logger: Logger; entries: LogEntry[] } {
  const entries: LogEntry[] = [];
  const record = (level: LogEntry['level']) => (fields: object, msg: string) => {
    entries.push({ level, msg, fields: fields as Record<string, unknown> });
  };
  return {
    logger: { info: record('info'), warn: record('warn'), error: record('error') },
    entries,
  };
}

/** 消息名为 msg 的那几行 */
export const logsOf = (entries: LogEntry[], msg: string) =>
  entries.filter((entry) => entry.msg === msg);

export const base64 = (data: Uint8Array) => Buffer.from(data).toString('base64');

/**
 * 一份定死的设置（测试里用）：设置来源每次给同一个对象，之后不变。只有 model 必给，没给的项用默认值
 * （conversationDefaults、segmentDefaults；工具的两个清单为空，会话请求头、Files API、附注没有）
 */
export function fixedSettings({
  model,
  maxRetries = conversationDefaults.maxRetries,
  timeouts = {},
  maxSteps = conversationDefaults.maxSteps,
  toolHistoryChars = conversationDefaults.toolHistoryChars,
  segments = {},
  memory = conversationDefaults.memory,
  disabledTools = [],
  curateTools = [],
  sessionHeaders,
  fileUploads,
  sources,
  priorNotes,
  eventNote,
  messageIds,
  arrangeTools,
}: {
  model: Exclude<LanguageModel, string>;
  maxRetries?: number;
  timeouts?: Partial<ConversationSettings['timeouts']>;
  maxSteps?: number;
  toolHistoryChars?: number;
  segments?: SegmentOptions;
  memory?: boolean;
  disabledTools?: readonly string[];
  curateTools?: readonly string[];
  sessionHeaders?: SessionHeaders;
  fileUploads?: FileUploads;
  sources?: SourceList;
  priorNotes?: PriorNotes;
  eventNote?: string;
  messageIds?: boolean;
  arrangeTools?: ConversationSettings['arrangeTools'];
}): ConversationSettingsSource {
  const fixed: ConversationSettings = {
    model,
    maxRetries,
    timeouts: {
      firstChunkMs: timeouts.firstChunkMs ?? conversationDefaults.firstChunkMs,
      chunkMs: timeouts.chunkMs ?? conversationDefaults.chunkMs,
      replyMs: timeouts.replyMs ?? conversationDefaults.replyMs,
      toolMs: timeouts.toolMs ?? conversationDefaults.toolMs,
    },
    maxSteps,
    toolHistoryChars,
    segments: {
      idleMs: segments.idleMs ?? segmentDefaults.idleMs,
      compressTokens: segments.compressTokens ?? segmentDefaults.compressTokens,
      keepMessages: segments.keepMessages ?? segmentDefaults.keepMessages,
      summaryMaxChars: segments.summaryMaxChars ?? segmentDefaults.summaryMaxChars,
      ...(segments.contextLimit ? { contextLimit: segments.contextLimit } : {}),
    },
    memory,
    disabledTools,
    curateTools,
    ...(sessionHeaders ? { sessionHeaders } : {}),
    ...(fileUploads ? { fileUploads } : {}),
    ...(sources ? { sources } : {}),
    ...(priorNotes ? { priorNotes } : {}),
    ...(eventNote ? { eventNote } : {}),
    ...(messageIds ? { messageIds } : {}),
    ...(arrangeTools ? { arrangeTools } : {}),
  };
  return () => fixed;
}
