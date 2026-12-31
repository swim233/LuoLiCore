import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { type AppendFile, type NewFile } from '../core/index.js';
import {
  answer,
  httpEndpoint,
  modelService,
  waitUntil,
  type EndpointCall,
} from './settings/test-model.js';
import { readAll } from './test-kit.js';

// 通过 Files API 发送图片（LUOLI_FILES_API、LUOLI_FILES_API_DAYS）：照服务的接法装好（modelService），模型服务是真的
// 本地 HTTP 服务（httpEndpoint）。/files 收 multipart、发文件 id；对话的接口照 DeepSeek 实测的规矩查引用（只认扁平的
// 写法，不存在的 id 400）。写描述的请求（max_tokens 1000）回答「一只猫」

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

const error = (status: number, message: string) =>
  new Response(JSON.stringify({ error: { message } }), {
    status,
    headers: { 'content-type': 'application/json', 'retry-after-ms': '0' },
  });

/** 假的模型服务（见文件开头） */
async function filesServer() {
  const live = new Set<string>();
  let ids = 0;
  const uploads: EndpointCall[] = [];
  const chats: EndpointCall[] = [];
  const endpoint = await httpEndpoint(async (call) => {
    if (call.path.endsWith('/files')) {
      uploads.push(call);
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
    return answer(call, '好');
  });
  return {
    ...endpoint,
    uploads,
    /** 回复的请求（不算写描述的） */
    replies: () => chats.filter((call) => call.body.max_tokens !== 1000),
    /** 写描述的请求 */
    captions: () => chats.filter((call) => call.body.max_tokens === 1000),
    /** 已经发出的 id 全部失效 */
    expire: () => live.clear(),
  };
}

/** 照服务的接法装好，连到 filesServer；建一个网页会话，round 记一条消息（可以带图）并回复 */
async function setup(env: Record<string, string>) {
  const server = await filesServer();
  const kit = await modelService({
    env: { LUOLI_BASE_URL: server.baseURL, ...env },
    routes: {},
    endpoint: globalThis.fetch,
    keyA,
    captions: true,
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
  return { ...kit, server, round };
}

describe('运行中生效', () => {
  it('打开、改保留时间和附加请求头（写了 User-Agent 的换掉默认的）、关上：都从下一次请求起', async () => {
    const { server, round, patchSource } = await setup({ LUOLI_IMAGE_CAPTIONS: 'off' });
    const [cat, dog] = [png(1), png(2)];
    await round('看图', [cat]);
    expect(server.uploads).toEqual([]);

    await patchSource({ filesApi: true });
    await round('再看看');
    expect(server.uploads).toHaveLength(1);
    expect(server.uploads[0]!.form!.get('expires_after[seconds]')).toBe(String(7 * 86400));
    expect(server.uploads[0]!.headers.get('user-agent')).toBe('LuoLiCore/1.0');

    await patchSource({ filesApiDays: 30, headers: 'User-Agent: my-client/2.0' });
    await round('这张呢', [dog]);
    expect(server.uploads).toHaveLength(2);
    expect(server.uploads[1]!.form!.get('expires_after[seconds]')).toBe(String(30 * 86400));
    expect(server.uploads[1]!.headers.get('user-agent')).toBe('my-client/2.0');

    await patchSource({ filesApi: false });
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
  it('写描述时文件 id 失效：同样用数据重发一次，描述写好，不算拒收', async () => {
    const { server, round, patch, logs } = await setup({
      LUOLI_IMAGE_CAPTIONS: 'off',
      LUOLI_FILES_API: 'on',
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
});
