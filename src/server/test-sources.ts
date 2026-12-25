import type { IncomingHttpHeaders, ServerResponse } from 'node:http';
import { z } from 'zod';
import {
  createMemoryFileStore,
  createModel,
  defineTool,
  installTools,
  type FileStore,
  type ModelSource,
  type SourceList,
} from '../core/index.js';
import { serve } from '../net/test-server.js';

// 换来源的测试用的假来源：真的本地 HTTP 服务，和各种失败的回法

export const timeouts = { firstChunkMs: 400, chunkMs: 250 };

export type Message = {
  role: string;
  content?: unknown;
  tool_calls?: unknown[];
  reasoning_content?: string;
};
/** 假的来源收到的一次请求。step 是这次回复的第几步：最后一条用户消息后面有几条助手消息，加 1 */
export type Received = {
  step: number;
  messages: Message[];
  headers: IncomingHttpHeaders;
  body: { messages: Message[]; thinking?: unknown };
};
/** 怎么回这一次；send 发一个流里的事件，第一个发出时带上 200 的响应头 */
export type Respond = (response: ServerResponse, send: (event: object) => void) => unknown;

export const delta = (value: object, finishReason: string | null = null) => ({
  id: 'x',
  choices: [{ index: 0, delta: value, finish_reason: finishReason }],
});
export const says =
  (text: string): Respond =>
  (response, send) => {
    send(delta({ content: text }));
    send(delta({}, 'stop'));
    response.end('data: [DONE]\n\n');
  };
/** 调一次工具，不给思考 */
export const callsTool: Respond = (response, send) => {
  thinksAndCalls('')(response, send);
};
export const thinksAndCalls =
  (reasoning: string): Respond =>
  (response, send) => {
    if (reasoning !== '') send(delta({ reasoning_content: reasoning }));
    const call = {
      index: 0,
      id: 'call-1',
      type: 'function',
      function: { name: 'ring', arguments: '{}' },
    };
    send(delta({ tool_calls: [call] }));
    send(delta({}, 'tool_calls'));
    response.end('data: [DONE]\n\n');
  };
export const refuses =
  (status: number, error: object = { message: `说明 ${status}` }, headers = {}): Respond =>
  (response) => {
    response.writeHead(status, {
      'content-type': 'application/json',
      'retry-after-ms': '0',
      ...headers,
    });
    response.end(JSON.stringify({ error }));
  };
export const half =
  (then: (response: ServerResponse, send: (event: object) => void) => unknown): Respond =>
  (response, send) => {
    send(delta({ content: '半截' }));
    return then(response, send);
  };
export const reports =
  (error: object): Respond =>
  (response, send) => {
    send({ error });
    response.end();
  };
/** 流里报了错，后面还接着有字，都在同一批里到 */
export const errorThenMore: Respond = (response) => {
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  const events = [
    { error: { message: 'Overloaded', code: 529 } },
    delta({ content: '报错以后的' }),
    delta({}, 'stop'),
  ];
  response.end(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''));
};
/** 收全一次工具调用 */
const callOf = (name: string) => {
  const call = { index: 0, id: 'lost', type: 'function', function: { name, arguments: '{}' } };
  return delta({ tool_calls: [call] });
};
const upstreamClosed = { error: { message: 'upstream closed' } };
/** 流里报了错，前后还给了别的，或者不关连接。message 是报出来的那一句 */
export const goesOn: Record<string, { broken: Respond; message: string }> = {
  不关连接: {
    broken: (_response, send) => {
      send(delta({ content: '半截' }));
      send(upstreamClosed);
    },
    message: 'upstream closed',
  },
  调了工具再报错又正常结束: {
    broken: (response, send) => {
      send(callOf('ring'));
      send(upstreamClosed);
      send(delta({}, 'tool_calls'));
      response.end('data: [DONE]\n\n');
    },
    message: 'upstream closed',
  },
  报错以后又调工具: {
    broken: (response, send) => {
      send(upstreamClosed);
      callsTool(response, send);
    },
    message: 'upstream closed',
  },
  调了没有的工具再报错: {
    broken: (response, send) => {
      send(callOf('nope'));
      send(upstreamClosed);
      send(delta({}, 'tool_calls'));
      response.end('data: [DONE]\n\n');
    },
    message: 'upstream closed',
  },
  // 没给结束原因就收了流：provider 先补出完整的调用，再报错
  调了工具没给结束原因就收了: {
    broken: (response, send) => {
      send(callOf('ring'));
      response.end();
    },
    message: 'Response stream ended without a finish reason.',
  },
  调了没有的工具没给结束原因就收了: {
    broken: (response, send) => {
      send(callOf('nope'));
      response.end();
    },
    message: 'Response stream ended without a finish reason.',
  },
};

/** 存得下，头 times 次读出错的文件存储。不是「没有这个文件」，那种当作图片已丢失 */
export function unreadableFiles(times: number): FileStore {
  const files = createMemoryFileStore();
  let left = times;
  return {
    ...files,
    read: (url) =>
      left-- > 0 ? Promise.reject(new Error('EMFILE: too many open files')) : files.read(url),
  };
}

/** 等说出去的到了再断开 */
export const flushed = (response: ServerResponse) =>
  new Promise((resolve) => setTimeout(() => resolve(response.destroy()), 20));

/** 三家在 id、模型、key 里用的字母（请求头里不能有中文；日志里不该有名称） */
export const letters: Record<string, string> = { 主网关: 'a', 备用: 'b', 第三家: 'c' };

/**
 * 起一家来源。它照真的备用来：这一轮里调了工具的助手消息没有 reasoning_content 就回 400（第一家不挑）。流里 data: 后面第一家没有空格，别的有
 */
export async function startSource(name: string, respond: (received: Received) => Respond) {
  const letter = letters[name]!;
  const key = `sk-${letter}-0123456789`;
  const space = letter === 'a' ? '' : ' ';
  const received: Received[] = [];
  // 没等说完就被断开的请求有几次
  let cut = 0;
  const { origin } = await serve((request, response) => {
    response.on('close', () => {
      if (!response.writableEnded) cut++;
    });
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Received['body'];
      const round = body.messages.slice(
        body.messages.findLastIndex((message) => message.role === 'user') + 1,
      );
      const call: Received = {
        step: round.filter((message) => message.role === 'assistant').length + 1,
        messages: body.messages,
        headers: request.headers,
        body,
      };
      received.push(call);
      const missing = round.some(
        (message) => message.tool_calls && message.reasoning_content === undefined,
      );
      const send = (event: object) => {
        if (!response.headersSent) response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write(`data:${space}${JSON.stringify(event)}\n\n`);
      };
      const answer =
        missing && name !== '主网关'
          ? refuses(400, {
              message:
                'The `reasoning_content` in the thinking mode must be passed back to the API.',
            })
          : respond(call);
      await answer(response, send);
    })().catch(() => response.destroy());
  });
  const source: ModelSource = {
    id: `id-${letter}`,
    name,
    model: createModel({
      baseURL: `${origin}/v1`,
      apiKey: key,
      modelId: `model-${letter}`,
      headers: { 'X-Team': `team-${letter}` },
    }),
  };
  return { source, received, key, origin, cut: () => cut };
}

/** 第 failing 步起照 failure 失败，之前照常：第 1 步调工具，第 2 步回答 */
export const failsAt =
  (failing: number, failure: Respond) =>
  ({ step }: Received): Respond =>
    step >= failing ? failure : step === 1 ? callsTool : says('不该说完');
export const works =
  (text: string) =>
  ({ step }: Received): Respond =>
    step === 1 ? callsTool : says(text);

export type Started = Awaited<ReturnType<typeof startSource>>;

export type Options = {
  maxRetries?: number;
  maxSteps?: number;
  timeouts?: { firstChunkMs: number; chunkMs: number };
  /** 每一家另有的几样（会话请求头、Files API） */
  extras?: (name: string) => Partial<ModelSource>;
};

/** 名单和一个工具：调一次响一次 */
export function parts(started: readonly Started[], { extras }: Options = {}) {
  const reported: string[] = [];
  let rings = 0;
  const ring = defineTool({
    name: 'ring',
    description: '摇铃',
    input: z.object({}),
    execute: () => Promise.resolve(`响了 ${++rings} 次`),
  });
  const [first, ...rest] = started.map(({ source }) => ({ ...source, ...extras?.(source.name) }));
  const sources: SourceList = {
    sources: [first!, ...rest],
    onFailed: (source, kind) => reported.push(`${source.name} ${kind}`),
    onSucceeded: (source) => reported.push(`${source.name} ok`),
  };
  return {
    sources,
    model: first!.model,
    reported,
    rings: () => rings,
    tools: installTools([ring], {}).tools,
  };
}

export type Case = {
  failure: Respond;
  /** 换之前在这一家请求几次 */
  requests: number;
  /** 「…，已改用」前面那半句，名字是主网关 */
  reason: string;
  kind: string;
  /** 已经开始返回：说了半截，或者什么都没说 */
  began?: '「半截」' | '';
};
export const filter = { message: 'refused (HTTP 400, content_filter)' };
/** 默认最多重试 2 次 */
export const retried = 3;
/** 连不上时 SDK 和我们都从等 2 秒起，少试一次 */
export const unreachable = { maxRetries: 1, requests: 2 };
export const cases: Record<string, Case> = {
  内容过滤: {
    failure: refuses(400, filter),
    requests: 1,
    reason: '内容被「主网关」拒绝',
    kind: 'content-filter',
  },
  余额不足: {
    failure: refuses(402),
    requests: 1,
    reason: '「主网关」余额不足',
    kind: 'balance',
  },
  '429，其实是余额不足': {
    failure: refuses(429, { message: 'x', code: 'insufficient_quota' }),
    requests: 1,
    reason: '「主网关」余额不足',
    kind: 'balance',
  },
  401: {
    failure: refuses(401),
    requests: 1,
    reason: '「主网关」的 API key 无效或无权限',
    kind: 'auth',
  },
  403: {
    failure: refuses(403),
    requests: 1,
    reason: '「主网关」的 API key 无效或无权限',
    kind: 'auth',
  },
  404: {
    failure: refuses(404),
    requests: 1,
    reason: '「主网关」的接口地址或模型有误',
    kind: 'not-found',
  },
  400: { failure: refuses(400), requests: 1, reason: '「主网关」请求失败（400）', kind: 'other' },
  413: { failure: refuses(413), requests: 1, reason: '「主网关」请求失败（413）', kind: 'other' },
  422: { failure: refuses(422), requests: 1, reason: '「主网关」请求失败（422）', kind: 'other' },
  没跟的重定向: {
    failure: refuses(307, {}, { location: 'http://127.0.0.2:9/v1/chat/completions' }),
    requests: 1,
    reason: '「主网关」请求失败（307）',
    kind: 'other',
  },
  429: {
    failure: refuses(429),
    requests: retried,
    reason: '「主网关」请求过于频繁',
    kind: 'rate-limit',
  },
  503: {
    failure: refuses(503),
    requests: retried,
    reason: '「主网关」出错（503）',
    kind: 'server',
  },
  连不上: {
    failure: (response) => response.destroy(),
    requests: unreachable.requests,
    reason: '无法连接「主网关」',
    kind: 'unreachable',
  },
  等不到响应头: {
    failure: () => {},
    requests: 1,
    reason: '「主网关」响应超时',
    kind: 'timeout',
  },
  等不到第一段: {
    failure: (_response, send) => send(delta({ role: 'assistant' })),
    requests: 1,
    reason: '「主网关」响应超时',
    kind: 'timeout',
    began: '',
  },
  说到一半停住: {
    failure: half(() => {}),
    requests: 1,
    reason: '「主网关」响应超时',
    kind: 'timeout',
    began: '「半截」',
  },
  说到一半断开: {
    failure: half(flushed),
    requests: retried,
    reason: '「主网关」输出中断',
    kind: 'interrupted',
    began: '「半截」',
  },
  说到一半报错: {
    failure: half(reports({ message: 'upstream closed' })),
    requests: retried,
    reason: '「主网关」输出中断',
    kind: 'interrupted',
    began: '「半截」',
  },
  没说完就结束: {
    failure: half((response) => response.end()),
    requests: retried,
    reason: '「主网关」输出中断',
    kind: 'interrupted',
    began: '「半截」',
  },
  说到一半报内容过滤: {
    failure: half(reports(filter)),
    requests: 1,
    reason: '内容被「主网关」拒绝',
    kind: 'content-filter',
    began: '「半截」',
  },
  说到一半报过载: {
    failure: half(reports({ message: 'Overloaded', code: 529 })),
    requests: retried,
    reason: '「主网关」出错（529）',
    kind: 'server',
    began: '「半截」',
  },
  说到一半只写过载: {
    // 没有状态码：请求日志算输出中断，SDK 整理以后算 503
    failure: half(reports({ message: 'Overloaded' })),
    requests: retried,
    reason: '「主网关」输出中断',
    kind: 'interrupted',
    began: '「半截」',
  },
  '说到一半报 401，又断开': {
    failure: half(async (response, send) => {
      send({ error: { message: 'bad key', code: 401 } });
      await flushed(response);
    }),
    requests: 1,
    reason: '「主网关」的 API key 无效或无权限',
    kind: 'auth',
    began: '「半截」',
  },
  报过载以后还有字: {
    failure: errorThenMore,
    requests: retried,
    reason: '「主网关」出错（529）',
    kind: 'server',
    began: '',
  },
  说到一半以内容过滤结束: {
    failure: half((response, send) => {
      send(delta({}, 'content_filter'));
      response.end('data: [DONE]\n\n');
    }),
    requests: 1,
    reason: '内容被「主网关」拒绝',
    kind: 'content-filter',
    began: '「半截」',
  },
  什么都没说就以内容过滤结束: {
    failure: (response, send) => {
      send(delta({}, 'content_filter'));
      response.end('data: [DONE]\n\n');
    },
    requests: 1,
    reason: '内容被「主网关」拒绝',
    kind: 'content-filter',
    began: '',
  },
  调了工具却以内容过滤结束: {
    failure: half((response, send) => {
      const call = { index: 0, id: 'lost', function: { name: 'ring', arguments: '{}' } };
      send(delta({ tool_calls: [call] }));
      send(delta({}, 'content_filter'));
      response.end('data: [DONE]\n\n');
    }),
    requests: 1,
    reason: '内容被「主网关」拒绝',
    kind: 'content-filter',
    began: '「半截」',
  },
  调了工具以后断开: {
    failure: half(async (response, send) => {
      const call = { index: 0, id: 'lost', function: { name: 'ring', arguments: '{}' } };
      send(delta({ tool_calls: [call] }));
      await flushed(response);
    }),
    requests: retried,
    reason: '「主网关」输出中断',
    kind: 'interrupted',
    began: '「半截」',
  },
};

/** 最后一家失败时照只有一家时的规矩：请求几次、写成什么 */
export const lastOnes: Record<string, { requests: number; reason: string; detail?: unknown }> = {
  内容过滤: { requests: 3, reason: '内容被模型服务拒绝（400）', detail: filter.message },
  余额不足: { requests: 1, reason: '模型服务余额不足（402）', detail: '说明 402' },
  401: { requests: 1, reason: 'API key 无效或无权限（401）', detail: '说明 401' },
  404: { requests: 1, reason: '接口地址或模型有误（404）', detail: '说明 404' },
  400: { requests: 1, reason: '请求失败（400）', detail: '说明 400' },
  没跟的重定向: { requests: 1, reason: '请求失败（307）' },
  429: { requests: 3, reason: '请求过于频繁（429）', detail: '说明 429' },
  503: { requests: 3, reason: '模型服务出错（503）', detail: '说明 503' },
  连不上: { requests: 2, reason: '无法连接模型服务', detail: 'other side closed' },
  等不到响应头: { requests: 1, reason: '等待模型输出超时：0.4 秒内没有收到第一段输出' },
  等不到第一段: { requests: 1, reason: '等待模型输出超时：0.4 秒内没有收到第一段输出' },
  说到一半停住: { requests: 1, reason: '等待模型输出超时：两段输出之间超过 0.25 秒' },
  // 读流时断开，SDK 不重试
  说到一半断开: { requests: 1, reason: '模型输出中断', detail: 'other side closed' },
  说到一半报错: { requests: 3, reason: '模型输出中断', detail: 'upstream closed' },
  说到一半报内容过滤: { requests: 3, reason: '内容被模型服务拒绝', detail: filter.message },
  说到一半报过载: { requests: 3, reason: '模型服务出错（529）', detail: 'Overloaded' },
  说到一半只写过载: { requests: 3, reason: '模型服务出错（503）', detail: 'Overloaded' },
  '说到一半报 401，又断开': {
    requests: 3,
    reason: 'API key 无效或无权限（401）',
    detail: 'bad key',
  },
  报过载以后还有字: { requests: 3, reason: '模型服务出错（529）', detail: 'Overloaded' },
};

/** 依次照这几种回，之后都照最后一种 */
export const inTurn = (...answers: Respond[]) => {
  let count = 0;
  return () => answers[Math.min(count++, answers.length - 1)]!;
};
