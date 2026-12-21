import { createHash } from 'node:crypto';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createConversation,
  createFileUploads,
  createMemoryFileStore,
  createMemoryStorage,
  createModel,
  createRequestRecorder,
  createSecrets,
  defineTool,
  installTools,
  openRequestLog,
  TextAndImages,
  type ConversationStore,
  type FileStore,
  type FileUploads,
  type Logger,
  type MessageChunk,
  type NewFile,
  type ToolDefinition,
} from './index.js';
import { testPrompts } from './test-prompts.js';
import { fixedSettings } from './test-kit.js';
import { accountOf, expiryMarginMs } from './file-refs.js';
import { createMemoryStore } from './storage/memory.js';

// 通过 Files API 发送图片（file-refs.ts）：上传、去重、过期、失败照发数据，请求里的引用（经真的 openai-compatible
// provider，看发出去的请求体），文件 id 失效时用数据重发，请求记录。模型服务是测试里的假 fetch：/files 收 multipart、
// 发文件 id；对话的接口照 DeepSeek 实测的规矩查引用（只认扁平的写法；格式不对的 id 422，不存在的 id 400）

const alice = { id: 'u-alice', name: 'Alice' };
const baseURL = 'http://model.test/v1';
const apiKey = 'sk-test-0123';

/** 一张 PNG（文件头对得上就能存）；seed 不同内容就不同 */
const png = (seed: number): NewFile => ({
  data: Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, seed]),
  mediaType: 'image/png',
});
const hashOf = (file: NewFile) => createHash('sha256').update(file.data).digest('hex');
const base64 = (file: NewFile) => Buffer.from(file.data).toString('base64');
const dataUrl = (file: NewFile) => `data:${file.mediaType};base64,${base64(file)}`;
const day = 24 * 60 * 60 * 1000;

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

type LogEntry = { level: string; msg: string; fields: Record<string, unknown> };

function recordingLogger() {
  const entries: LogEntry[] = [];
  const record = (level: string) => (fields: object, msg: string) =>
    entries.push({ level, msg, fields: fields as Record<string, unknown> });
  const logger: Logger = { info: record('info'), warn: record('warn'), error: record('error') };
  return { logger, entries, logs: (msg: string) => entries.filter((entry) => entry.msg === msg) };
}

/** 一次上传：地址、请求头、表单里的几项、文件 */
type Upload = {
  url: string;
  headers: Headers;
  fields: Record<string, string>;
  file: { name: string; type: string; data: Buffer };
};

/** 上传时怎么回：数字是 HTTP 状态码；hang 一直挂着到被中止；network 连不上；no-id 回应里没有 id */
type UploadFailure = number | 'hang' | 'network' | 'no-id';

/**
 * 假的模型服务。uploadFails(n) 决定第 n 次上传（从 0 数）怎么失败，undefined 是成功（id 为 file-api-1、2…）。
 * 对话的请求：嵌套写法的 file 400；格式不对的 id（不是 file-api- 开头）422；不存在的 id（expire 以后的、别的账号的）
 * 400；数据里有 unreadable 里的图时 400（拒收）；否则先调一次 tools 里的工具（有时），看到工具结果以后回答「好」。
 * chatFails(n) 给了状态码时第 n 次对话请求（从 0 数）先照它失败（retry-after-ms 为 0）
 */
function fakeService({
  uploadFails = () => undefined,
  chatFails = () => undefined,
  tool,
}: {
  uploadFails?: (n: number) => UploadFailure | undefined;
  chatFails?: (n: number) => number | undefined;
  tool?: string;
} = {}) {
  const uploads: Upload[] = [];
  const raw: string[] = [];
  const live = new Set<string>();
  const unreadable = new Set<string>();
  let ids = 0;
  const json = (status: number, message: string) =>
    new Response(JSON.stringify({ error: { message, type: 'invalid_request_error' } }), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const headers = new Headers(init?.headers);
    if (url.endsWith('/files')) {
      const form = init!.body as FormData;
      const file = form.get('file') as File;
      const fields: Record<string, string> = {};
      for (const [name, value] of form.entries()) {
        if (typeof value === 'string') fields[name] = value;
      }
      const failure = uploadFails(uploads.length);
      uploads.push({
        url,
        headers,
        fields,
        file: { name: file.name, type: file.type, data: Buffer.from(await file.arrayBuffer()) },
      });
      if (failure === 'network') throw new TypeError('fetch failed');
      if (failure === 'hang') {
        return new Promise<Response>((_, reject) =>
          init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason)),
        );
      }
      if (failure === 'no-id') return Response.json({ object: 'file' });
      if (failure !== undefined) return json(failure, `HTTP ${failure}`);
      const id = `file-api-${++ids}`;
      live.add(id);
      return Response.json({ id, object: 'file', purpose: 'user_data', bytes: file.size });
    }
    const text = String(init?.body);
    raw.push(text);
    const failure = chatFails(raw.length - 1);
    if (failure !== undefined) {
      return new Response(JSON.stringify({ error: { message: `HTTP ${failure}` } }), {
        status: failure,
        headers: { 'content-type': 'application/json', 'retry-after-ms': '0' },
      });
    }
    const body = JSON.parse(text) as { messages: Array<{ role: string; content: unknown }> };
    const parts = body.messages.flatMap((message) =>
      Array.isArray(message.content) ? (message.content as Array<Record<string, unknown>>) : [],
    );
    for (const part of parts) {
      if (part.type !== 'file') continue;
      if (part.file !== undefined) return json(400, 'file must have a file_id or file_data');
      const id = String(part.file_id);
      if (!id.startsWith('file-api-')) return json(422, 'invalid file_id');
      if (!live.has(id)) {
        return json(
          400,
          `.messages: the following file_ids do not exist or are not created under your account: ${id}`,
        );
      }
    }
    const images = parts.flatMap((part) =>
      part.type === 'image_url' ? [(part.image_url as { url: string }).url] : [],
    );
    if (images.some((image) => unreadable.has(image))) return json(400, 'invalid image');
    const last = body.messages.at(-1);
    const events =
      tool && last?.role !== 'tool'
        ? [
            chunk({
              role: 'assistant',
              tool_calls: [
                {
                  index: 0,
                  id: `call-${raw.length}`,
                  type: 'function',
                  function: { name: tool, arguments: '{}' },
                },
              ],
            }),
            chunk({}, 'tool_calls'),
          ]
        : [chunk({ role: 'assistant', content: '好' }), chunk({}, 'stop')];
    return new Response(
      `${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')}data: [DONE]\n\n`,
      { headers: { 'content-type': 'text/event-stream' } },
    );
  };
  return {
    fetch: fetch as typeof globalThis.fetch,
    uploads,
    raw,
    /** 对话请求的请求体 */
    bodies: () => raw.map((text) => JSON.parse(text) as Record<string, unknown>),
    /** 已经发出的 id 全部失效（过期、被删） */
    expire: () => live.clear(),
    /** 这张图以数据发来时拒收 */
    reject: (file: NewFile) => unreadable.add(dataUrl(file)),
  };
}

const chunk = (delta: object, finishReason: string | null = null) => ({
  id: 'x',
  object: 'chat.completion.chunk',
  created: 0,
  model: 'm',
  choices: [{ index: 0, delta, finish_reason: finishReason }],
});

/** 请求体里用户消息、工具结果的内容，写成好比对的样子：文字是「文字」，图片是「数据 #前 8 位」或「文件 id」 */
function shapeOf(body: Record<string, unknown>, files: NewFile[]): string[] {
  const nameOf = (url: string) => {
    const file = files.find((candidate) => dataUrl(candidate) === url);
    return file ? `数据 #${hashOf(file).slice(0, 8)}` : `数据 ?`;
  };
  return (body.messages as Array<{ role: string; content: unknown }>)
    .filter((message) => message.role === 'user' || message.role === 'tool')
    .flatMap((message) =>
      Array.isArray(message.content)
        ? (message.content as Array<Record<string, unknown>>).flatMap((part) =>
            part.type === 'image_url'
              ? [nameOf((part.image_url as { url: string }).url)]
              : part.type === 'file'
                ? [`${String(part.file_id)}${Object.keys(part).length === 2 ? '' : ' 多了字段'}`]
                : [],
          )
        : [],
    );
}

async function readAll(stream: ReadableStream<MessageChunk>): Promise<MessageChunk[]> {
  const chunks: MessageChunk[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return chunks;
}

/** 上传（存储默认内存的；时间默认真的） */
function uploadsFor(
  service: ReturnType<typeof fakeService>,
  options: Partial<Parameters<typeof createFileUploads>[0]> & { logger: Logger },
) {
  return createFileUploads({
    storage: createMemoryStorage(),
    baseURL,
    apiKey,
    fetch: service.fetch,
    days: 7,
    ...options,
  });
}

/** 一个会话：经真的 openai-compatible provider 发给假的服务；给了 uploads 时通过 Files API 发送图片 */
function conversationWith({
  service,
  uploads,
  logger,
  store = createMemoryStore(),
  fileStore = createMemoryFileStore(),
  tools = [],
  fetch = service.fetch,
  conversationId,
}: {
  service: ReturnType<typeof fakeService>;
  uploads?: FileUploads;
  logger: Logger;
  store?: ConversationStore;
  fileStore?: FileStore;
  tools?: ToolDefinition[];
  fetch?: typeof globalThis.fetch;
  conversationId?: string;
}) {
  const conversation = createConversation({
    settings: fixedSettings({
      model: createModel({ baseURL, apiKey, modelId: 'm', fetch }),
      maxRetries: 0,
      ...(uploads ? { fileUploads: uploads } : {}),
    }),
    prompts: testPrompts('你是测试助手'),
    store,
    fileStore,
    logger,
    tools: installTools(tools, {}).tools,
    ...(conversationId ? { conversationId } : {}),
  });
  cleanups.push(() => conversation.close());
  const round = async (text: string, files: NewFile[] = []) => {
    await conversation.append({ author: alice, text, files });
    return readAll(conversation.reply());
  };
  return { conversation, store, fileStore, round };
}

/** 发送图片的工具：常驻的图和只在这一次回复的图 */
function sendTool(images: NewFile[], transient: NewFile[]): ToolDefinition {
  return defineTool({
    name: 'send',
    description: '发送图片',
    input: z.object({}),
    execute: async () =>
      new TextAndImages({ text: '已发送', images, transient: { text: '附上', images: transient } }),
  });
}

describe('上传', () => {
  it('第一次：POST {baseURL}/files，multipart 带用途、有效期和文件，带 key 和附加请求头；记进表里，过期时间是开始上传时加上保留时间；再要同一张不再上传', async () => {
    const service = fakeService();
    const { logger, logs } = recordingLogger();
    const storage = createMemoryStorage();
    let now = Date.parse('2026-12-01T00:00:00Z');
    const uploads = uploadsFor(service, {
      logger,
      storage,
      baseURL: `${baseURL}/`,
      headers: { 'X-Team': 'alpha' },
      now: () => now,
    });
    const cat = png(1);

    expect(await uploads.idOf({ hash: hashOf(cat), ...cat })).toBe('file-api-1');
    expect(service.uploads).toHaveLength(1);
    const [upload] = service.uploads;
    expect(upload!.url).toBe(`${baseURL}/files`);
    expect(upload!.headers.get('authorization')).toBe(`Bearer ${apiKey}`);
    expect(upload!.headers.get('x-team')).toBe('alpha');
    expect(upload!.fields).toEqual({
      purpose: 'user_data',
      'expires_after[anchor]': 'created_at',
      'expires_after[seconds]': String(7 * 24 * 60 * 60),
    });
    expect(upload!.file).toEqual({
      name: `${hashOf(cat)}.png`,
      type: 'image/png',
      data: Buffer.from(cat.data),
    });
    expect(await storage.fileUpload(uploads.account, hashOf(cat))).toEqual({
      account: uploads.account,
      hash: hashOf(cat),
      fileId: 'file-api-1',
      expiresAt: new Date(Date.parse('2026-12-01T00:00:00Z') + 7 * day).toISOString(),
    });
    expect(logs('files.uploaded')).toHaveLength(1);

    now += 6 * day;
    expect(await uploads.idOf({ hash: hashOf(cat), ...cat })).toBe('file-api-1');
    expect(service.uploads).toHaveLength(1);
  });

  it('同时要同一张图只上传一次，都拿到同一个 id；不同的图各传一次', async () => {
    const service = fakeService();
    const uploads = uploadsFor(service, recordingLogger());
    const [cat, dog] = [png(1), png(2)];

    const ids = await Promise.all([
      uploads.idOf({ hash: hashOf(cat), ...cat }),
      uploads.idOf({ hash: hashOf(cat), ...cat }),
      uploads.idOf({ hash: hashOf(dog), ...dog }),
      uploads.idOf({ hash: hashOf(cat), ...cat }),
    ]);

    expect(ids).toEqual(['file-api-1', 'file-api-1', 'file-api-2', 'file-api-1']);
    expect(service.uploads.map((upload) => upload.file.name)).toEqual([
      `${hashOf(cat)}.png`,
      `${hashOf(dog)}.png`,
    ]);
  });

  it('离过期还差 1 小时以上照用；不到 1 小时的重新上传，表里换成新的 id', async () => {
    const service = fakeService();
    const storage = createMemoryStorage();
    const start = Date.parse('2026-12-01T00:00:00Z');
    let now = start;
    const uploads = uploadsFor(service, { ...recordingLogger(), storage, now: () => now });
    const cat = png(1);
    const image = { hash: hashOf(cat), ...cat };
    await uploads.idOf(image);

    now = start + 7 * day - expiryMarginMs - 1;
    expect(await uploads.idOf(image)).toBe('file-api-1');
    now = start + 7 * day - expiryMarginMs;
    expect(await uploads.idOf(image)).toBe('file-api-2');
    expect(service.uploads).toHaveLength(2);
    expect((await storage.fileUpload(uploads.account, image.hash))?.expiresAt).toBe(
      new Date(now + 7 * day).toISOString(),
    );
  });

  it('保留时间 1、7、30 天：上传时的有效期和表里的过期时间跟着变', async () => {
    for (const days of [1, 7, 30]) {
      const service = fakeService();
      const storage = createMemoryStorage();
      const now = Date.parse('2026-12-01T00:00:00Z');
      const uploads = uploadsFor(service, { ...recordingLogger(), storage, days, now: () => now });
      const cat = png(1);
      await uploads.idOf({ hash: hashOf(cat), ...cat });
      expect(service.uploads[0]!.fields['expires_after[seconds]']).toBe(String(days * 86400));
      expect((await storage.fileUpload(uploads.account, hashOf(cat)))?.expiresAt).toBe(
        new Date(now + days * day).toISOString(),
      );
    }
  });

  it('账号是地址加 key 的哈希：换了 key 重新上传，换回来照用原来的；地址末尾的斜杠不算；表里没有 key', async () => {
    const service = fakeService();
    const storage = createMemoryStorage();
    const logger = recordingLogger().logger;
    const cat = png(1);
    const image = { hash: hashOf(cat), ...cat };
    const first = uploadsFor(service, { logger, storage });
    const other = uploadsFor(service, { logger, storage, apiKey: 'sk-other-key' });
    const again = uploadsFor(service, { logger, storage, baseURL: `${baseURL}/` });

    expect(await first.idOf(image)).toBe('file-api-1');
    expect(await other.idOf(image)).toBe('file-api-2');
    expect(await again.idOf(image)).toBe('file-api-1');
    expect(service.uploads).toHaveLength(2);
    expect(again.account).toBe(first.account);
    expect(first.account).toBe(accountOf(baseURL, apiKey));
    expect(other.account).not.toBe(first.account);
    expect(first.account).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(await storage.fileUpload(first.account, image.hash))).not.toContain(
      apiKey,
    );
  });

  it('上传失败（500、404、超时、连不上、回应里没有 id）：给不出 id，记一行 warn，表里没有；下一次照样先试', async () => {
    const failures: UploadFailure[] = [500, 404, 'hang', 'network', 'no-id'];
    const service = fakeService({ uploadFails: (n) => failures[n] });
    const storage = createMemoryStorage();
    const { logger, logs } = recordingLogger();
    const uploads = uploadsFor(service, { logger, storage, timeoutMs: 50 });
    const cat = png(1);
    const image = { hash: hashOf(cat), ...cat };

    const results = [];
    for (let n = 0; n < failures.length; n++) results.push(await uploads.idOf(image));
    expect(results).toEqual(failures.map(() => undefined));
    expect(await storage.fileUpload(uploads.account, image.hash)).toBeUndefined();
    expect(logs('files.upload_failed').map((entry) => entry.fields)).toEqual([
      { image: image.hash.slice(0, 8), status: 500 },
      { image: image.hash.slice(0, 8), status: 404 },
      { image: image.hash.slice(0, 8), errorType: 'TimeoutError' },
      { image: image.hash.slice(0, 8), errorType: 'TypeError' },
      { image: image.hash.slice(0, 8), status: 200 },
    ]);

    expect(await uploads.idOf(image)).toBe('file-api-1');
    expect(service.uploads).toHaveLength(failures.length + 1);
  });

  it('forget：删掉的 id 下次要用时重新上传；别的图不受影响', async () => {
    const service = fakeService();
    const uploads = uploadsFor(service, recordingLogger());
    const [cat, dog] = [png(1), png(2)];
    await uploads.idOf({ hash: hashOf(cat), ...cat });
    await uploads.idOf({ hash: hashOf(dog), ...dog });

    await uploads.forget(['file-api-1']);

    expect(await uploads.idOf({ hash: hashOf(cat), ...cat })).toBe('file-api-3');
    expect(await uploads.idOf({ hash: hashOf(dog), ...dog })).toBe('file-api-2');
  });
});

describe('请求里的引用', () => {
  it('用户消息里的图换成扁平的 {"type":"file","file_id"}，请求体里没有图片的数据；下一次回复同一张图不再上传', async () => {
    const service = fakeService();
    const { logger } = recordingLogger();
    const uploads = uploadsFor(service, { logger });
    const cat = png(1);
    const { round } = conversationWith({ service, uploads, logger });

    await round('看图', [cat]);
    await round('再说说');

    expect(service.uploads).toHaveLength(1);
    const [first, second] = service.bodies();
    expect(shapeOf(first!, [cat])).toEqual(['file-api-1']);
    expect(shapeOf(second!, [cat])).toEqual(['file-api-1']);
    expect(service.raw.join('')).not.toContain(base64(cat));
    // 引用在原来图片的位置：文字后面
    const user = (first!.messages as Array<{ role: string; content: unknown }>).find(
      (message) => message.role === 'user',
    );
    expect(user?.content).toEqual([
      expect.objectContaining({ type: 'text' }),
      { type: 'file', file_id: 'file-api-1' },
      expect.objectContaining({ type: 'text' }),
    ]);
  });

  it('工具结果里的图（常驻的、只在这一次回复的）一样上传、引用，同一张图只传一次', async () => {
    const service = fakeService({ tool: 'send' });
    const { logger } = recordingLogger();
    const uploads = uploadsFor(service, { logger });
    const [kept, fresh, cat] = [png(1), png(2), png(3)];
    const { round } = conversationWith({
      service,
      uploads,
      logger,
      tools: [sendTool([kept], [fresh, cat])],
    });

    await round('发图', [cat]);

    expect(service.uploads).toHaveLength(3);
    const bodies = service.bodies();
    expect(shapeOf(bodies[0]!, [])).toEqual(['file-api-1']);
    expect(shapeOf(bodies[1]!, [])).toEqual([
      'file-api-1',
      'file-api-2',
      'file-api-3',
      'file-api-1',
    ]);
    expect(service.raw.join('')).not.toContain('image_url');
  });

  it('两个会话同时回复、要同一张图：只上传一次', async () => {
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const service = fakeService();
    const { logger } = recordingLogger();
    const slow = async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith('/files')) await released;
      return service.fetch(input, init);
    };
    const uploads = uploadsFor(service, { logger, fetch: slow });
    const cat = png(1);
    const a = conversationWith({ service, uploads, logger });
    const b = conversationWith({ service, uploads, logger });

    const replies = Promise.all([a.round('看图', [cat]), b.round('也看看', [cat])]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    release();
    await replies;

    expect(service.uploads).toHaveLength(1);
    expect(service.bodies().map((body) => shapeOf(body, []))).toEqual([
      ['file-api-1'],
      ['file-api-1'],
    ]);
  });

  it('上传失败：这张图照发数据，回复照常；下一次回复照样先试', async () => {
    const service = fakeService({ uploadFails: (n) => (n === 0 ? 500 : undefined) });
    const { logger, logs } = recordingLogger();
    const uploads = uploadsFor(service, { logger });
    const cat = png(1);
    const { round } = conversationWith({ service, uploads, logger });

    await round('看图', [cat]);
    await round('再说说');

    expect(logs('files.upload_failed')).toHaveLength(1);
    expect(service.bodies().map((body) => shapeOf(body, [cat]))).toEqual([
      [`数据 #${hashOf(cat).slice(0, 8)}`],
      ['file-api-1'],
    ]);
  });

  it('文件 id 失效（400 不存在）：删掉这次用到的 id，用图片的数据重发一次，回复成功；不标成读不了，被接住的那次不算重试；下一次回复重新上传', async () => {
    const service = fakeService();
    const { logger, logs } = recordingLogger();
    const storage = createMemoryStorage();
    const uploads = uploadsFor(service, { logger, storage });
    const [cat, dog] = [png(1), png(2)];
    const { round, store } = conversationWith({ service, uploads, logger });
    await round('看图', [cat, dog]);
    service.expire();

    const chunks = await round('再说说');

    expect(chunks.filter((chunk) => chunk.type === 'error')).toEqual([]);
    expect(chunks.filter((chunk) => chunk.type === 'data-retry')).toEqual([]);
    const name = (file: NewFile) => `数据 #${hashOf(file).slice(0, 8)}`;
    expect(service.bodies().map((body) => shapeOf(body, [cat, dog]))).toEqual([
      ['file-api-1', 'file-api-2'],
      ['file-api-1', 'file-api-2'],
      [name(cat), name(dog)],
    ]);
    expect(logs('reply.file_refs_expired')).toHaveLength(1);
    expect(logs('reply.file_refs_expired')[0]!.fields).toMatchObject({ fileIds: 2 });
    expect(await storage.fileUpload(uploads.account, hashOf(cat))).toBeUndefined();
    expect(await storage.fileUpload(uploads.account, hashOf(dog))).toBeUndefined();
    for (const message of await store.list()) {
      expect(message.metadata?.unreadableFiles).toBeUndefined();
    }
    expect(service.raw.join('')).not.toContain('[图片无法读取]');

    await round('还在吗');
    expect(service.uploads).toHaveLength(4);
    expect(shapeOf(service.bodies().at(-1)!, [])).toEqual(['file-api-3', 'file-api-4']);
  });

  it('用数据重发以后遇到 429：重试序号与 SDK 一致（被接住的那次不算），重试时重新上传、引用', async () => {
    const service = fakeService({ chatFails: (n) => (n === 1 ? 429 : undefined) });
    const { logger, logs } = recordingLogger();
    const uploads = uploadsFor(service, { logger });
    const cat = png(1);
    await uploads.idOf({ hash: hashOf(cat), ...cat });
    service.expire();
    const store = createMemoryStore();
    const conversation = createConversation({
      settings: fixedSettings({
        model: createModel({ baseURL, apiKey, modelId: 'm', fetch: service.fetch }),
        maxRetries: 2,
        fileUploads: uploads,
      }),
      prompts: testPrompts('你是测试助手'),
      store,
      fileStore: createMemoryFileStore(),
      logger,
    });
    cleanups.push(() => conversation.close());
    await conversation.append({ author: alice, text: '看图', files: [cat] });

    const chunks = await readAll(conversation.reply());

    expect(
      chunks.filter((chunk) => chunk.type === 'data-retry').map((chunk) => chunk.data),
    ).toEqual([{ phase: 'request', attempt: 1, maxRetries: 2, statusCode: 429 }]);
    expect(service.bodies().map((body) => shapeOf(body, [cat]))).toEqual([
      ['file-api-1'],
      [`数据 #${hashOf(cat).slice(0, 8)}`],
      ['file-api-2'],
    ]);
    expect(
      logs('model.attempt').map(({ fields }) => [fields.statusCode, fields.willRetry]),
    ).toEqual([
      [400, false],
      [429, true],
      [undefined, undefined],
    ]);
    expect((await store.calls())[0]).toMatchObject({ outcome: 'completed', attempts: 3 });
  });

  it('格式不对的 id（422 invalid file_id）：同样删掉、用数据重发一次', async () => {
    const service = fakeService();
    const { logger, logs } = recordingLogger();
    const storage = createMemoryStorage();
    const uploads = uploadsFor(service, { logger, storage });
    const cat = png(1);
    await storage.putFileUpload({
      account: uploads.account,
      hash: hashOf(cat),
      fileId: 'file-0000',
      expiresAt: new Date(Date.now() + 7 * day).toISOString(),
    });
    const { round } = conversationWith({ service, uploads, logger });

    const chunks = await round('看图', [cat]);

    expect(chunks.filter((chunk) => chunk.type === 'error')).toEqual([]);
    expect(service.bodies().map((body) => shapeOf(body, [cat]))).toEqual([
      ['file-0000'],
      [`数据 #${hashOf(cat).slice(0, 8)}`],
    ]);
    expect(logs('reply.file_refs_expired')).toHaveLength(1);
    expect(await storage.fileUpload(uploads.account, hashOf(cat))).toBeUndefined();
  });

  it('用数据重发以后仍被拒收：照原来的兜底换成「[图片无法读取]」再发，标记写进消息', async () => {
    const service = fakeService();
    const { logger, logs } = recordingLogger();
    const uploads = uploadsFor(service, { logger });
    const broken = png(9);
    // 以前传过，id 已经失效；这张图模型读不了
    await uploads.idOf({ hash: hashOf(broken), ...broken });
    service.expire();
    service.reject(broken);
    const { round, store } = conversationWith({ service, uploads, logger });

    const chunks = await round('看图', [broken]);

    expect(chunks.filter((chunk) => chunk.type === 'error')).toEqual([]);
    const bodies = service.bodies();
    // 失效的引用 → 用数据重发，被拒收 → 兜底：换成占位再发
    expect(bodies.map((body) => shapeOf(body, [broken]))).toEqual([
      ['file-api-1'],
      [`数据 #${hashOf(broken).slice(0, 8)}`],
      [],
    ]);
    expect(JSON.stringify(bodies[1])).not.toContain('[图片无法读取]');
    expect(JSON.stringify(bodies[2])).toContain('[图片无法读取]');
    expect(logs('reply.file_refs_expired')).toHaveLength(1);
    expect(logs('reply.image_fallback')).toHaveLength(1);
    const [user] = await store.list();
    expect(user?.metadata?.unreadableFiles).toEqual([`luoli-file:${hashOf(broken)}.png`]);
  });

  it('引用的图被拒收（不是文件 id 的问题）：照原来的兜底，标成读不了', async () => {
    const service = fakeService();
    const { logger, logs } = recordingLogger();
    const uploads = uploadsFor(service, { logger });
    const broken = png(9);
    service.reject(broken);
    // 服务端认引用，但读不了这张图：引用时也拒收
    const rejecting = async (input: string | URL | Request, init?: RequestInit) => {
      if (!String(input).endsWith('/files') && String(init?.body).includes('"file_id"')) {
        return new Response(JSON.stringify({ error: { message: 'invalid image' } }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        });
      }
      return service.fetch(input, init);
    };
    const { round, store } = conversationWith({ service, uploads, logger, fetch: rejecting });

    const chunks = await round('看图', [broken]);

    expect(chunks.filter((chunk) => chunk.type === 'error')).toEqual([]);
    expect(logs('reply.file_refs_expired')).toEqual([]);
    const [user] = await store.list();
    expect(user?.metadata?.unreadableFiles).toEqual([`luoli-file:${hashOf(broken)}.png`]);
  });

  it('不给上传（开关关着）：请求体和没有 Files API 时的 provider 发的逐字节相同（用户的图、工具结果的两种图）', async () => {
    const [cat, kept, fresh] = [png(1), png(2), png(3)];
    const { logger } = recordingLogger();
    const fileStore = createMemoryFileStore();
    // 同一份历史：先在一个会话里记好，再原样放进每次的存储
    const seed = conversationWith({ service: fakeService(), logger, fileStore });
    await seed.conversation.append({ author: alice, text: '发图', files: [cat] });
    const history = await seed.store.list();
    const bodiesWith = async (model: 'createModel' | 'plain') => {
      const service = fakeService({ tool: 'send' });
      const store = createMemoryStore();
      for (const message of history) await store.add(message);
      const plain = createOpenAICompatible({
        name: 'openai-compatible',
        baseURL,
        apiKey,
        fetch: service.fetch,
        includeUsage: true,
        supportsMultiPartToolContent: true,
      })('m');
      const conversation = createConversation({
        settings: fixedSettings({
          model:
            model === 'plain'
              ? plain
              : createModel({ baseURL, apiKey, modelId: 'm', fetch: service.fetch }),
          maxRetries: 0,
        }),
        prompts: testPrompts('你是测试助手'),
        store,
        fileStore,
        logger,
        tools: installTools([sendTool([kept], [fresh])], {}).tools,
      });
      cleanups.push(() => conversation.close());
      await readAll(conversation.reply());
      return service.raw;
    };

    const plain = await bodiesWith('plain');
    const ours = await bodiesWith('createModel');

    expect(ours).toHaveLength(2);
    expect(ours).toEqual(plain);
    expect(ours[1]).toContain(base64(fresh));
  });
});

describe('请求记录', () => {
  it('文件 id 换回文件存储的地址（只在这一次回复的图是不含数据的标记）；导出时换成 base64 的 image_url，能直接重放', async () => {
    const service = fakeService({ tool: 'send' });
    const { logger } = recordingLogger();
    const fileStore = createMemoryFileStore();
    const requestLog = openRequestLog({ path: ':memory:', fileStore, retentionDays: 0 });
    cleanups.push(() => requestLog.close());
    const recorder = createRequestRecorder({
      log: requestLog,
      logger,
      secrets: createSecrets([]),
      fetch: service.fetch,
    });
    const uploads = uploadsFor(service, { logger, fetch: recorder.fetch });
    const [cat, fresh] = [png(1), png(2)];
    const { round } = conversationWith({
      service,
      uploads,
      logger,
      fileStore,
      fetch: recorder.fetch,
      conversationId: 'c1',
      tools: [sendTool([], [fresh])],
    });

    await round('发图', [cat]);
    await recorder.flush();

    expect(service.uploads).toHaveLength(2);
    const catUrl = `luoli-file:${hashOf(cat)}.png`;
    const stored = await requestLog.list({});
    // 上传不在请求记录里
    expect(stored).toHaveLength(2);
    const parts = (record: (typeof stored)[number]) =>
      (record.body as { messages: Array<{ content: unknown }> }).messages.flatMap((message) =>
        Array.isArray(message.content)
          ? (message.content as Array<Record<string, unknown>>).filter(
              (part) => part.type === 'file' || part.type === 'image_url',
            )
          : [],
      );
    expect(parts(stored[1]!)).toEqual([
      { type: 'file', file_id: catUrl },
      { type: 'file', file_id: `luoli-unsaved:image/png;${fresh.data.length}` },
    ]);
    expect(JSON.stringify(stored)).not.toContain('file-api-');

    const exported = await requestLog.list({}, { embedImages: true });
    expect(parts(exported[1]!)).toEqual([
      { type: 'image_url', image_url: { url: dataUrl(cat) } },
      { type: 'file', file_id: `luoli-unsaved:image/png;${fresh.data.length}` },
    ]);
  });
});
