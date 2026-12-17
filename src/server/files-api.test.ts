import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { openRequestLog, type AppendFile, type MessageChunk, type NewFile } from '../core/index.js';
import {
  answer,
  httpEndpoint,
  modelService,
  waitUntil,
  type EndpointCall,
} from './settings/test-model.js';
import type { SettingItem, SettingsPatchError } from './types.js';

// 通过 Files API 发送图片（LUOLI_FILES_API、LUOLI_FILES_API_DAYS）：照服务的接法装好（modelService），模型服务是真的
// 本地 HTTP 服务（httpEndpoint）。/files 收 multipart、发文件 id；对话的接口照 DeepSeek 实测的规矩查引用（只认扁平的
// 写法，不存在的 id 400）。写描述的请求（max_tokens 1000）回答「一只猫」；用户说「看原图」时调查看原图

const alice = { id: 'u-alice', name: 'Alice' };
const keyA = 'sk-key-a-0123456789';

/** 一张 PNG（文件头对得上就能存）；seed 不同内容就不同 */
const png = (seed: number): NewFile => ({
  data: Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, seed]),
  mediaType: 'image/png',
});
const hashOf = (file: NewFile) => createHash('sha256').update(file.data).digest('hex');
const refOf = (file: NewFile) => `#${hashOf(file).slice(0, 8)}`;
const dataUrl = (file: NewFile) =>
  `data:${file.mediaType};base64,${Buffer.from(file.data).toString('base64')}`;

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

type Part = Record<string, unknown>;

/** 一次对话请求里用户消息、工具结果的内容部件 */
function partsOf(call: EndpointCall): Part[] {
  return (call.body.messages as Array<{ role: string; content: unknown }>).flatMap((message) =>
    Array.isArray(message.content) ? (message.content as Part[]) : [],
  );
}

/** 请求里的图：数据是「数据 #编号」，引用是文件 id */
function imagesOf(call: EndpointCall, files: NewFile[]): string[] {
  return partsOf(call).flatMap((part) => {
    if (part.type === 'file') return [String(part.file_id)];
    if (part.type !== 'image_url') return [];
    const url = (part.image_url as { url: string }).url;
    const file = files.find((candidate) => dataUrl(candidate) === url);
    return [file ? `数据 ${refOf(file)}` : '数据 ?'];
  });
}

const sse = (events: object[]) =>
  new Response(
    `${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')}data: [DONE]\n\n`,
    { headers: { 'content-type': 'text/event-stream' } },
  );
const chunk = (delta: object, finishReason: string | null = null) => ({
  id: 'x',
  object: 'chat.completion.chunk',
  created: 0,
  model: 'model-a',
  choices: [{ index: 0, delta, finish_reason: finishReason }],
});
const error = (status: number, message: string) =>
  new Response(JSON.stringify({ error: { message } }), {
    status,
    headers: { 'content-type': 'application/json', 'retry-after-ms': '0' },
  });

/** 假的模型服务（见文件开头）。uploadFails(n) 给了状态码时第 n 次上传（从 0 数）照它失败 */
async function filesServer({
  uploadFails = () => undefined,
}: { uploadFails?: (n: number) => number | undefined } = {}) {
  const live = new Set<string>();
  let ids = 0;
  const uploads: EndpointCall[] = [];
  const chats: EndpointCall[] = [];
  const endpoint = await httpEndpoint(async (call) => {
    if (call.path.endsWith('/files')) {
      const failure = uploadFails(uploads.length);
      uploads.push(call);
      if (failure !== undefined) return error(failure, `HTTP ${failure}`);
      const id = `file-api-${++ids}`;
      live.add(id);
      return Response.json({ id, object: 'file', purpose: 'user_data' });
    }
    chats.push(call);
    for (const part of partsOf(call)) {
      if (part.type !== 'file') continue;
      if (part.file !== undefined) return error(400, 'file must have a file_id or file_data');
      if (!live.has(String(part.file_id))) {
        return error(
          400,
          `.messages: the following file_ids do not exist or are not created under your account: ${String(part.file_id)}`,
        );
      }
    }
    if (call.body.max_tokens === 1000) return answer(call, '一只猫');
    const messages = call.body.messages as Array<{ role: string; content: unknown }>;
    const last = messages.at(-1)!;
    const asked = JSON.stringify(last.content).match(/看原图 (#[0-9a-f]{8})/);
    if (last.role === 'user' && asked) {
      return sse([
        chunk({
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: `call-${chats.length}`,
              type: 'function',
              function: {
                name: 'get_original_image',
                arguments: JSON.stringify({ ids: [asked[1]] }),
              },
            },
          ],
        }),
        chunk({}, 'tool_calls'),
      ]);
    }
    return answer(call, last.role === 'tool' ? '看到了' : '好');
  });
  return {
    ...endpoint,
    uploads,
    chats,
    /** 回复的请求（不算写描述的） */
    replies: () => chats.filter((call) => call.body.max_tokens !== 1000),
    /** 写描述的请求 */
    captions: () => chats.filter((call) => call.body.max_tokens === 1000),
    /** 已经发出的 id 全部失效 */
    expire: () => live.clear(),
  };
}

async function readAll(stream: ReadableStream<MessageChunk>): Promise<MessageChunk[]> {
  const chunks: MessageChunk[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return chunks;
}

/** 照服务的接法装好，连到 filesServer；建一个网页会话，round 记一条消息（可以带图）并回复 */
async function setup({
  env = {},
  requestLog = false,
  uploadFails,
}: {
  env?: Record<string, string>;
  requestLog?: boolean;
  uploadFails?: (n: number) => number | undefined;
} = {}) {
  const server = await filesServer({ uploadFails });
  const kit = await modelService({
    env: { LUOLI_BASE_URL: server.baseURL, ...env },
    routes: {},
    endpoint: globalThis.fetch,
    keyA,
    captions: true,
    originalImages: true,
    requestLog,
  });
  cleanups.push(kit.cleanup);
  const { service } = kit;
  cleanups.push(() => service.sessions!.close(0, 300));
  const conversationId = await service.observed.createConversation({ platform: 'web' });
  async function round(text: string, files: AppendFile[] = []) {
    const conversation = await service.sessions!.open(conversationId);
    const message = await conversation.append({ author: alice, text, files });
    return readAll(conversation.reply({ triggers: [{ author: alice, messageId: message.id }] }));
  }
  return { ...kit, server, round, conversationId };
}

describe('设置', () => {
  it('两项在「模型」组、会话请求头的后面：开关默认关，保留时间默认 7 天，只许 1、7、30；别的值不收', async () => {
    const { get, patch, server } = await setup();
    const { items } = await get();
    const names = items.map((item) => item.name);
    const at = names.indexOf('LUOLI_SESSION_HEADER');
    expect(names.slice(at, at + 3)).toEqual([
      'LUOLI_SESSION_HEADER',
      'LUOLI_FILES_API',
      'LUOLI_FILES_API_DAYS',
    ]);
    const item = (name: string) => items.find((candidate) => candidate.name === name)!;
    expect(item('LUOLI_FILES_API')).toEqual({
      name: 'LUOLI_FILES_API',
      group: 'model',
      kind: 'switch',
      source: 'default',
      required: false,
      value: false,
      default: false,
    } satisfies SettingItem);
    expect(item('LUOLI_FILES_API_DAYS')).toEqual({
      name: 'LUOLI_FILES_API_DAYS',
      group: 'model',
      kind: 'int',
      source: 'default',
      required: false,
      value: 7,
      default: 7,
      min: 1,
      max: 30,
      options: [1, 7, 30],
    } satisfies SettingItem);

    for (const days of [14, 0, 31]) {
      const rejected = await patch({ LUOLI_FILES_API_DAYS: days });
      expect(rejected.status).toBe(400);
      expect((rejected.body as SettingsPatchError).problems).toEqual([
        {
          name: 'LUOLI_FILES_API_DAYS',
          code: 'int-options',
          text: '仅可为 1、7 或 30',
          options: [1, 7, 30],
        },
      ]);
    }
    expect((await patch({ LUOLI_FILES_API_DAYS: 30, LUOLI_FILES_API: true })).status).toBe(200);
    const after = (await get()).items;
    expect(after.find((candidate) => candidate.name === 'LUOLI_FILES_API_DAYS')).toMatchObject({
      value: 30,
      source: 'file',
    });
    // 测试连接不上传
    expect(server.uploads).toEqual([]);
  });

  it('测试连接照旧：不上传', async () => {
    const { testConnection, server } = await setup({ env: { LUOLI_FILES_API: 'on' } });
    const result = await testConnection({ LUOLI_BASE_URL: server.baseURL, LUOLI_MODEL: 'model-a' });
    expect(result.status).toBe(200);
    expect(server.uploads).toEqual([]);
    expect(server.chats).toHaveLength(1);
  });
});

describe('两个开关的四种组合', () => {
  for (const captions of [true, false]) {
    it(`图像描述生成${captions ? '开' : '关'}、Files API 关：不上传，图照发数据，请求里没有文件 id`, async () => {
      const { server, round } = await setup({
        env: { LUOLI_IMAGE_CAPTIONS: captions ? 'on' : 'off' },
      });
      const cat = png(1);
      await round('看图', [cat]);
      if (captions) await waitUntil(() => server.captions().length === 1);
      await round('再说说');

      expect(server.uploads).toEqual([]);
      const replies = server.replies();
      expect(imagesOf(replies[0]!, [cat])).toEqual([`数据 ${refOf(cat)}`]);
      // 描述开着时以后的回复里是描述，关着时每次都发原图
      expect(imagesOf(replies[1]!, [cat])).toEqual(captions ? [] : [`数据 ${refOf(cat)}`]);
      if (captions) expect(imagesOf(server.captions()[0]!, [cat])).toEqual([`数据 ${refOf(cat)}`]);
      expect(JSON.stringify(server.chats.map((call) => call.body))).not.toContain('file_id');
    });

    it(`图像描述生成${captions ? '开' : '关'}、Files API 开：同一张图只传一次，回复${captions ? '和写描述' : ''}都引用它；上传带 key 和附加请求头，不带会话请求头`, async () => {
      const { server, round } = await setup({
        env: {
          LUOLI_IMAGE_CAPTIONS: captions ? 'on' : 'off',
          LUOLI_FILES_API: 'on',
          LUOLI_MODEL_HEADERS: 'X-Team: alpha',
        },
      });
      const cat = png(1);
      await round('看图', [cat]);
      if (captions) await waitUntil(() => server.captions().length === 1);
      await round('再说说');

      expect(server.uploads).toHaveLength(1);
      const [upload] = server.uploads;
      expect(upload!.authorization).toBe(`Bearer ${keyA}`);
      expect(upload!.headers.get('x-team')).toBe('alpha');
      expect(upload!.headers.get('x-session-id')).toBeNull();
      expect(upload!.form!.get('purpose')).toBe('user_data');
      expect(upload!.form!.get('expires_after[seconds]')).toBe(String(7 * 86400));
      const file = upload!.form!.get('file') as File;
      expect(Buffer.from(await file.arrayBuffer())).toEqual(Buffer.from(cat.data));
      const replies = server.replies();
      expect(replies[0]!.headers.get('x-session-id')).not.toBeNull();
      expect(imagesOf(replies[0]!, [cat])).toEqual(['file-api-1']);
      expect(imagesOf(replies[1]!, [cat])).toEqual(captions ? [] : ['file-api-1']);
      if (captions) expect(imagesOf(server.captions()[0]!, [cat])).toEqual(['file-api-1']);
      expect(JSON.stringify(server.chats.map((call) => call.body))).not.toContain('base64');
    });
  }
});

describe('运行中生效', () => {
  it('打开、改保留时间、关上：都从下一次请求起', async () => {
    const { server, round, patch } = await setup({ env: { LUOLI_IMAGE_CAPTIONS: 'off' } });
    const [cat, dog] = [png(1), png(2)];
    await round('看图', [cat]);
    expect(server.uploads).toEqual([]);

    await patch({ LUOLI_FILES_API: true });
    await round('再看看');
    expect(server.uploads).toHaveLength(1);
    expect(server.uploads[0]!.form!.get('expires_after[seconds]')).toBe(String(7 * 86400));

    await patch({ LUOLI_FILES_API_DAYS: 30 });
    await round('这张呢', [dog]);
    expect(server.uploads).toHaveLength(2);
    expect(server.uploads[1]!.form!.get('expires_after[seconds]')).toBe(String(30 * 86400));

    await patch({ LUOLI_FILES_API: false });
    await round('还在吗');
    expect(server.uploads).toHaveLength(2);

    expect(server.replies().map((call) => imagesOf(call, [cat, dog]))).toEqual([
      [`数据 ${refOf(cat)}`],
      ['file-api-1'],
      ['file-api-1', 'file-api-2'],
      [`数据 ${refOf(cat)}`, `数据 ${refOf(dog)}`],
    ]);
  });
});

describe('出错', () => {
  it('文件 id 失效：用数据重发一次，回复成功，不标成读不了，记一行 warn；下一次回复重新上传', async () => {
    const { server, round, logs } = await setup({
      env: { LUOLI_IMAGE_CAPTIONS: 'off', LUOLI_FILES_API: 'on' },
    });
    const cat = png(1);
    await round('看图', [cat]);
    server.expire();

    const chunks = await round('再说说');
    await round('还在吗');

    expect(chunks.filter((chunk) => chunk.type === 'error')).toEqual([]);
    expect(server.replies().map((call) => imagesOf(call, [cat]))).toEqual([
      ['file-api-1'],
      ['file-api-1'],
      [`数据 ${refOf(cat)}`],
      ['file-api-2'],
    ]);
    expect(logs('reply.file_refs_expired')).toHaveLength(1);
    expect(logs('reply.image_fallback')).toEqual([]);
    expect(JSON.stringify(server.chats.map((call) => call.body))).not.toContain('[图片无法读取]');
  });

  it('写描述时文件 id 失效：同样用数据重发一次，描述写好，不算拒收', async () => {
    const { server, round, patch, logs } = await setup({
      env: { LUOLI_IMAGE_CAPTIONS: 'off', LUOLI_FILES_API: 'on' },
    });
    const cat = png(1);
    await round('看图', [cat]);
    server.expire();

    // 打开图像描述生成：补写这张图，引用的是失效的 id
    await patch({ LUOLI_IMAGE_CAPTIONS: true });
    await waitUntil(() => server.captions().length === 2);
    await round('再说说');

    expect(server.captions().map((call) => imagesOf(call, [cat]))).toEqual([
      ['file-api-1'],
      [`数据 ${refOf(cat)}`],
    ]);
    expect(logs('caption.file_refs_expired')).toHaveLength(1);
    expect(logs('caption.retry_without_thinking')).toEqual([]);
    // 下一次回复里这张图是写好的描述
    const last = server.replies().at(-1)!;
    expect(imagesOf(last, [cat])).toEqual([]);
    expect(JSON.stringify(last.body)).toContain('一只猫');
  });

  it('上传失败（500、404）：这一次照发数据，记一行 warn；下一次照样先试', async () => {
    const failures = [500, 404];
    const { server, round, logs } = await setup({
      env: { LUOLI_IMAGE_CAPTIONS: 'off', LUOLI_FILES_API: 'on' },
      uploadFails: (n) => failures[n],
    });
    const cat = png(1);
    await round('看图', [cat]);
    await round('再说说');
    await round('还在吗');

    expect(server.uploads).toHaveLength(3);
    expect(logs('files.upload_failed').map((entry) => entry.fields)).toEqual([
      { image: hashOf(cat).slice(0, 8), status: 500 },
      { image: hashOf(cat).slice(0, 8), status: 404 },
    ]);
    expect(server.replies().map((call) => imagesOf(call, [cat]))).toEqual([
      [`数据 ${refOf(cat)}`],
      [`数据 ${refOf(cat)}`],
      ['file-api-1'],
    ]);
  });
});

describe('查看原图', () => {
  it('取回的原图在工具结果里同样引用文件 id：写描述时传过的不再上传', async () => {
    const { server, round } = await setup({ env: { LUOLI_FILES_API: 'on' } });
    const cat = png(1);
    await round('看图', [cat]);
    await waitUntil(() => server.captions().length === 1);
    await round('聊点别的');

    await round(`看原图 ${refOf(cat)}`);

    expect(server.uploads).toHaveLength(1);
    const replies = server.replies();
    // 第二次回复里这张图已经是描述；看原图那次的第 2 步，工具结果里是引用
    expect(imagesOf(replies[1]!, [cat])).toEqual([]);
    const tool = (replies.at(-1)!.body.messages as Array<{ role: string; content: unknown }>).find(
      (message) => message.role === 'tool',
    );
    expect(tool?.content).toEqual([
      { type: 'text', text: `已附上 1 张原图：${refOf(cat)}` },
      { type: 'file', file_id: 'file-api-1' },
    ]);
  });
});

describe('请求记录', () => {
  it('文件 id 换回文件存储的地址；导出时嵌回图片，和关着 Files API 时的样子一样', async () => {
    const { server, round, service, requestsPath } = await setup({
      env: { LUOLI_IMAGE_CAPTIONS: 'off', LUOLI_FILES_API: 'on' },
      requestLog: true,
    });
    const cat = png(1);
    await round('看图', [cat]);
    expect(server.uploads).toHaveLength(1);
    await service.requestLogging!.close();

    const reader = openRequestLog({
      path: requestsPath,
      fileStore: service.fileStore,
      readOnly: true,
    });
    cleanups.push(() => reader.close());
    const imageParts = async (embedImages: boolean) => {
      const [record] = await reader.list({}, { embedImages });
      return (record!.body as { messages: Array<{ content: unknown }> }).messages.flatMap(
        (message) =>
          Array.isArray(message.content)
            ? (message.content as Part[]).filter(
                (part) => part.type === 'file' || part.type === 'image_url',
              )
            : [],
      );
    };
    expect(await reader.list()).toHaveLength(1);
    expect(await imageParts(false)).toEqual([
      { type: 'file', file_id: `luoli-file:${hashOf(cat)}.png` },
    ]);
    expect(await imageParts(true)).toEqual([
      { type: 'image_url', image_url: { url: dataUrl(cat) } },
    ]);
  });
});
