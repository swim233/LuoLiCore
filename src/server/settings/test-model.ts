import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import {
  installTools,
  type SourceList,
  type Storage,
  type ToolDefinition,
} from '../../core/index.js';
import { serve } from '../../net/test-server.js';
import type { Env } from '../../shared/config.js';
import { parseServerConfig } from '../config.js';
import type { Clock } from '../tasks/service.js';
import { testService } from '../test-kit.js';
import type { SettingsResponse, SettingsTestResponse } from '../types.js';
import {
  definitionOf,
  parseValue,
  type ParseResult,
  type PluginSettingDefinition,
  type SettingName,
  type SettingValues,
} from './definitions.js';
import { readSettingsFile } from './file.js';
import { modelOptionsOf } from './runtime.js';
import type { Settings } from './settings.js';

// 测试用：假的 openai-compatible 模型服务（按主机名分；或者真的本地 HTTP 服务，见 httpEndpoint），和照服务的接法
// 装好的一套（设置文件在临时目录里，模型对象从模型来源取、发给假的服务）。模型、请求记录、测试连接的测试共用。
// 另有设置的各个测试装一套时共用的几样：解析配置（parseTestConfig）、改设置和读设置（settingsApi）、读 SSE 事件
// （panel）、等待（sleep、waitUntil、gate）；照名字解析原有的一项（parseSetting）

/** 假的服务收到的一次请求 */
export type EndpointCall = {
  host: string;
  path: string;
  /** 请求的完整地址（只有 fakeEndpoints 记：真的本地 HTTP 服务收不到用户名、密码） */
  url?: string;
  /** Authorization 请求头（没有 key 时为 null） */
  authorization: string | null;
  /** 全部请求头 */
  headers: Headers;
  /** 请求体里的 model（multipart 的请求是空的） */
  model: string;
  /** JSON 的请求体（multipart 的请求是空对象） */
  body: Record<string, unknown>;
  /** multipart/form-data 的请求（上传文件）才有：拆好的表单（只有 httpEndpoint 拆） */
  form?: FormData;
  signal?: AbortSignal;
};

/** 一个主机的回应 */
export type Route = (call: EndpointCall) => Response | Promise<Response>;

/** 假的模型服务：按地址的主机名找回应，记下每次请求；没有登记的主机当作连不上 */
export function fakeEndpoints(routes: Record<string, Route>) {
  const calls: EndpointCall[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    const headers = new Headers(init?.headers);
    const call: EndpointCall = {
      host: url.host,
      path: url.pathname,
      url: url.href,
      authorization: headers.get('authorization'),
      headers,
      model: String(body.model),
      body,
      signal: init?.signal ?? undefined,
    };
    calls.push(call);
    const route = routes[url.host];
    if (!route) {
      throw new TypeError('fetch failed', { cause: new Error(`connect ECONNREFUSED ${url.host}`) });
    }
    return route(call);
  };
  return { fetch: fetch as typeof globalThis.fetch, calls, routes };
}

/**
 * 真的本地 HTTP 服务当模型服务端（请求真的经 fetch 发出去）：每个请求照 route 回，记下收到的请求（请求头是服务端
 * 收到的）。baseURL 填进 LUOLI_BASE_URL，模型对象的 fetch 用全局的（modelService 的 endpoint 给 globalThis.fetch）。
 * 测试结束时由 test-server 的 closeAll 关掉
 */
export async function httpEndpoint(route: Route) {
  const calls: EndpointCall[] = [];
  const server = await serve((request, response) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const raw = Buffer.concat(chunks);
      const headers = new Headers();
      for (const [name, value] of Object.entries(request.headers)) {
        if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
      }
      // 上传文件（Files API）是 multipart：拆成表单；别的照 JSON
      const contentType = headers.get('content-type') ?? '';
      const form = contentType.startsWith('multipart/form-data')
        ? await new Response(raw, { headers: { 'content-type': contentType } }).formData()
        : undefined;
      const body = form ? {} : (JSON.parse(raw.toString('utf8')) as Record<string, unknown>);
      // 客户端断开时中止（挂着的回应靠它结束）
      const aborted = new AbortController();
      response.on('close', () => aborted.abort(new Error('客户端断开')));
      const call: EndpointCall = {
        host: headers.get('host') ?? '',
        path: new URL(request.url ?? '/', 'http://localhost').pathname,
        authorization: headers.get('authorization'),
        headers,
        model: form ? '' : String(body.model),
        body,
        ...(form ? { form } : {}),
        signal: aborted.signal,
      };
      calls.push(call);
      const answer = await route(call);
      response.writeHead(answer.status, Object.fromEntries(answer.headers));
      if (!answer.body) return response.end();
      Readable.fromWeb(answer.body as NodeReadableStream<Uint8Array>)
        .on('error', () => response.destroy())
        .pipe(response);
    })().catch(() => response.destroy());
  });
  return { baseURL: `${server.origin}/v1`, calls };
}

const sseHeaders = { 'content-type': 'text/event-stream' };

const chunk = (model: string, delta: object, finishReason: string | null = null) => ({
  id: 'x',
  object: 'chat.completion.chunk',
  created: 0,
  model,
  choices: [{ index: 0, delta, finish_reason: finishReason }],
});

function sse(events: object[]): Response {
  const text =
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(text, { headers: sseHeaders });
}

/** 回答一段文字；model 是服务端报的模型名（默认照请求里的） */
export function answer(call: EndpointCall, text: string, model = call.model): Response {
  return sse([
    chunk(model, { role: 'assistant', content: text }),
    chunk(model, {}, 'stop'),
    {
      id: 'x',
      object: 'chat.completion.chunk',
      created: 0,
      model,
      choices: [],
      usage: { prompt_tokens: 10, completion_tokens: 2 },
    },
  ]);
}

/** 调一次工具 */
export function callTool(call: EndpointCall, name: string, id: string): Response {
  return sse([
    chunk(call.model, {
      role: 'assistant',
      tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: '{}' } }],
    }),
    chunk(call.model, {}, 'tool_calls'),
  ]);
}

/** 先调一次工具 name，看到工具结果以后回答 text */
export function toolThenAnswer(name: string, text: string): Route {
  let calls = 0;
  return (call) => {
    const messages = call.body.messages as Array<{ role: string }>;
    return messages.at(-1)?.role === 'tool'
      ? answer(call, text)
      : callTool(call, name, `call-${++calls}`);
  };
}

/** HTTP 错误；retry-after-ms 为 0，SDK 重试时不等待 */
export function httpError(status: number, body: string): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': 'application/json', 'retry-after-ms': '0' },
  });
}

/** 一直挂着，直到请求被中止（中止时响应体以中止原因出错） */
export function hanging(call: EndpointCall): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      call.signal?.addEventListener('abort', () => controller.error(call.signal?.reason), {
        once: true,
      });
    },
  });
  return new Response(body, { headers: sseHeaders });
}

/** 一个开关：open() 之前 wait() 一直等着 */
export function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, wait: () => opened };
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function waitUntil(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('等待超时');
    await sleep(5);
  }
}

/** 照原有的一项的定义解析一个已经规整过、不为空的原始值（见 parseValue），值的类型照名字收窄 */
export function parseSetting<N extends SettingName>(
  name: N,
  raw: string,
): ParseResult<SettingValues[N]> {
  return parseValue(definitionOf(name), raw) as ParseResult<SettingValues[N]>;
}

/** 模型的接口那七项都写错（来源单独存着以后不再看它们） */
export const brokenItems = {
  LUOLI_BASE_URL: 'ftp://nowhere',
  LUOLI_API_KEY: 'sk-old\nkey',
  LUOLI_MODEL_HEADERS: 'no colon here',
  LUOLI_MODEL: '',
  LUOLI_SESSION_HEADER: 'maybe',
  LUOLI_FILES_API: 'maybe',
  LUOLI_FILES_API_DAYS: '3',
};

/** 设置文件里单独存着的来源（原样）；还没有那一块时抛错 */
export function storedSources(path: string): Array<Record<string, unknown>> {
  const { modelSources } = JSON.parse(readFileSync(path, 'utf8')) as {
    modelSources: { sources: Array<Record<string, unknown>> };
  };
  return modelSources.sources;
}

/** 第一个来源当前的模型建模型对象时用的几样 */
export function currentModelOptions(settings: Pick<Settings, 'modelSources'>) {
  const [first] = settings.modelSources().sources;
  return modelOptionsOf(first, first.currentModel);
}

/**
 * 照启动时的做法解析配置（系统用户名是 alice）：设置文件是 path，file 给了时先原样写进去；env 里另加
 * LUOLI_SETTINGS_FILE 指向它（env 里写了的照 env）。解析不过时抛错
 */
export function parseTestConfig(
  path: string,
  env: Env,
  {
    file,
    ...options
  }: {
    file?: Record<string, unknown> | undefined;
    pluginSettings?: readonly PluginSettingDefinition[];
  } = {},
) {
  if (file) writeFileSync(path, JSON.stringify(file));
  const parsed = parseServerConfig(
    { LUOLI_SETTINGS_FILE: path, ...env },
    { systemUser: () => 'alice', file: readSettingsFile(path), ...options },
  );
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed;
}

/** 经接口改设置（PATCH）、改模型来源、读设置（GET 的整份），查服务记下的日志（按消息名） */
export function settingsApi(
  service: Pick<Awaited<ReturnType<typeof testService>>, 'request' | 'entries'>,
) {
  const patch = async (values: unknown, init: RequestInit = {}) => {
    const response = await service.request('/api/settings', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ values }),
      ...init,
    });
    const text = await response.text();
    return { status: response.status, text, body: JSON.parse(text) as unknown };
  };
  /** 模型来源的接口：path 接在 /api/settings/ 后面 */
  const sources = async (method: string, path: string, body?: unknown) => {
    const response = await service.request(`/api/settings/${path}`, {
      method,
      // 没有请求体的 DELETE 也要带：访问控制不收别的
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, text, body: JSON.parse(text) as unknown };
  };
  /** 改原来的那一个来源的几项；model 是换成用这个模型，来源里还没有时先加上 */
  const patchSource = async ({ model, ...fields }: Record<string, unknown>) => {
    if (model !== undefined) {
      await sources('POST', 'model-sources/default/models', { models: [{ id: model }] });
    }
    return sources('PATCH', 'model-sources/default', {
      ...fields,
      ...(model === undefined ? {} : { currentModel: model }),
    });
  };
  const get = async () =>
    (await (await service.request('/api/settings')).json()) as SettingsResponse;
  /** 原来的那一个来源此刻的样子 */
  const source = async () =>
    (await get()).modelSources!.sources.find(({ id }) => id === 'default')!;
  const logs = (msg: string) => service.entries.filter((entry) => entry.msg === msg);
  return { patch, sources, patchSource, get, source, logs };
}

/**
 * 装一套：临时目录 dir 下，设置文件在单独的子目录 settingsDir 里（能单独改成只读），请求记录（requestLog 时）
 * 是 dir 下的 requests.db（requestLog 给了路径时用它）；环境变量里默认是 a.test、model-a、keyA、不重试。
 * 模型对象和测试连接都发给假的服务（routes）。连着一个 SSE 的面板，收到的事件按顺序记下（raw 是原文）。
 * cleanup 关掉面板、请求记录、删临时目录
 */
export async function modelService({
  env = {},
  file,
  routes,
  requestLog = false,
  tools = [],
  connectionTimeoutMs,
  keyA = 'sk-key-a-0123456789',
  endpoint,
  memoryTools = false,
  captions = false,
  originalImages = false,
  storage,
  prompts,
  sourceList,
  clock,
}: {
  env?: Env;
  /** 启动时设置文件的内容；不给时没有这个文件 */
  file?: Record<string, unknown>;
  routes: Record<string, Route>;
  requestLog?: boolean | string;
  tools?: ToolDefinition[];
  connectionTimeoutMs?: number;
  keyA?: string;
  /** 模型对象、测试连接用的 fetch：默认是按 routes 回的假服务；真的本地 HTTP 服务（httpEndpoint）给全局的 fetch */
  endpoint?: typeof globalThis.fetch;
  /** 装上记忆的三个工具（切段时整理记忆要它们） */
  memoryTools?: boolean;
  /** 照服务的接法建描述的队列（见 testService 的 captions） */
  captions?: boolean;
  /** 装上查看原图（见 testService 的 originalImages） */
  originalImages?: boolean;
  /** 会话存在哪里、提示词从哪里读：照 testService 的 */
  storage?: Storage;
  prompts?: { dir: string; overrideDir: string };
  /** 会话用这几家模型来源，代替设置里的（见 testService 的 sources） */
  sourceList?: SourceList;
  /** 来源暂停多久照它算（见 testService 的 clock） */
  clock?: Clock;
}) {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-settings-model-'));
  const settingsDir = join(dir, 'settings');
  mkdirSync(settingsDir);
  const path = join(settingsDir, 'settings.json');
  const requestsPath = typeof requestLog === 'string' ? requestLog : join(dir, 'requests.db');
  const parsed = parseTestConfig(
    path,
    {
      LUOLI_BASE_URL: 'http://a.test/v1',
      LUOLI_MODEL: 'model-a',
      LUOLI_API_KEY: keyA,
      LUOLI_MAX_RETRIES: '0',
      ...env,
    },
    { file },
  );
  const endpoints = fakeEndpoints(routes);
  const service = await testService({
    tools: installTools(tools, {}).tools,
    memoryTools,
    captions,
    originalImages,
    ...(storage ? { storage } : {}),
    ...(prompts ? { prompts } : {}),
    ...(sourceList ? { sources: sourceList } : {}),
    ...(clock ? { clock } : {}),
    settings: {
      current: parsed.settings,
      endpoint: endpoint ?? endpoints.fetch,
      ...(requestLog ? { requestLog: { path: requestsPath } } : {}),
      connectionTimeoutMs,
    },
  });
  const events = await panel(service.request);

  const json = (method: string, url: string, body: unknown, init: RequestInit = {}) =>
    service.request(url, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      ...init,
    });
  const { patch, sources, patchSource, get, source, logs } = settingsApi(service);
  /** 测试原来的那一个来源，draft 是没保存的几项 */
  const testConnection = async (draft: object, init: RequestInit = {}) => {
    const response = await json(
      'POST',
      '/api/settings/model-sources/test',
      { source: 'default', ...draft },
      init,
    );
    const text = await response.text();
    return { status: response.status, text, body: JSON.parse(text) as SettingsTestResponse };
  };
  /** 发一条网页消息，把回复读完：会话 id 和流的原文 */
  const send = async (text: string, conversationId?: string) => {
    const response = await json('POST', '/api/chat', {
      text,
      ...(conversationId ? { conversationId } : {}),
    });
    const stream = await response.text();
    return { conversationId: response.headers.get('x-conversation-id')!, stream, response };
  };
  const fileContent = () => readSettingsFile(path);
  const cleanup = async () => {
    await events.close();
    await service.captioner?.close();
    await service.requestLogging?.close();
    chmodSync(settingsDir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  };
  return {
    service,
    parsed,
    endpoints,
    dir,
    settingsDir,
    path,
    fileContent,
    requestsPath,
    events,
    patch,
    sources,
    patchSource,
    testConnection,
    send,
    get,
    source,
    logs,
    cleanup,
  };
}

/**
 * 连上 SSE，在后台一直读，收到的事件按顺序记下（data 是解析好的 JSON，raw 是原文）；close 断开并等读完。
 * 断开时 read 给 done，读到这里就停；事件的数据不是 JSON 时照抛（不然之后的事件全收不到，测试只会在等待上超时）
 */
export async function panel(request: (path: string) => Response | Promise<Response>) {
  const response = await request('/api/events');
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const received: Array<{ event: string; data: unknown; raw: string }> = [];
  let buffer = '';
  const reading = (async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      for (let at = buffer.indexOf('\n\n'); at >= 0; at = buffer.indexOf('\n\n')) {
        const lines = buffer.slice(0, at).split('\n');
        buffer = buffer.slice(at + 2);
        const event = lines.find((line) => line.startsWith('event: '))?.slice(7);
        const data = lines
          .filter((line) => line.startsWith('data: '))
          .map((line) => line.slice(6))
          .join('\n');
        if (event) received.push({ event, data: JSON.parse(data), raw: data });
      }
    }
  })();
  await waitUntil(() => received.length > 0);
  const of = (event: string) => received.filter((item) => item.event === event);
  return {
    received,
    of,
    close: async () => {
      await reader.cancel().catch(() => {});
      await reading;
    },
  };
}
