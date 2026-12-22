import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  contentHashOf,
  createMemoryFileStore,
  openRequestLog,
  type Message,
  type NewFile,
} from '../core/index.js';
import { fixturePrompts } from '../core/test-prompts.js';
import { closeAll } from '../net/test-server.js';
import { answer, httpEndpoint, modelService, sleep, waitUntil } from './settings/test-model.js';
import type { SettingItem } from './types.js';

// 图片的描述在核心服务里：照服务的接法建描述的队列（模型对象带附加请求头、不带会话请求头），开关
// LUOLI_IMAGE_CAPTIONS 运行中生效、从关拨到开时补写，启动时补写各会话当前段里缺的。模型服务端是真的本地 HTTP 服务，
// 看的是它收到的请求

const team = 'team-7f3a91c2e5d4';
const fixture = (file: string) => readFileSync(join(fixturePrompts, file), 'utf8').trim();
const alice = { id: 'u-alice', name: 'Alice' };

const png = (seed: number): NewFile => ({
  data: Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, seed]),
  mediaType: 'image/png',
});
const base64 = (file: NewFile) => Buffer.from(file.data).toString('base64');
const urlsOf = (message: Message) =>
  message.parts.flatMap((part) => (part.type === 'file' ? [part.url] : []));

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await closeAll();
});

/** 写描述的请求：最多输出 1000 token 的那种（回复的请求不设上限） */
const isCaption = (body: Record<string, unknown>) => body.max_tokens === 1000;

type Route = Parameters<typeof httpEndpoint>[0];

/** 默认的模型服务端：写描述的请求回答「一张测试图」，回复回答「好」 */
const answering: Route = (call) => answer(call, isCaption(call.body) ? '一张测试图' : '好');

/**
 * 装一套：真的本地 HTTP 服务当模型服务端（默认照 answering 回），照服务的接法建描述的队列，请求记录开着，附加请求头
 * 里有一行 X-Demo-Team
 */
async function setup(env: Record<string, string> = {}, route: Route = answering) {
  const server = await httpEndpoint(route);
  const t = await modelService({
    env: { LUOLI_BASE_URL: server.baseURL, LUOLI_MODEL_HEADERS: `X-Demo-Team: ${team}`, ...env },
    routes: {},
    endpoint: globalThis.fetch,
    requestLog: true,
    captions: true,
  });
  cleanups.push(t.cleanup);
  const captions = () => server.calls.filter((call) => isCaption(call.body));
  /** 新建一个网页会话（发一句话，有一次回复），返回它的 id */
  const conversation = async () => (await t.send('一')).conversationId;
  /** 往会话里记一条带图的消息（经会话管理，照前端的做法） */
  const append = async (conversationId: string, ...files: NewFile[]) =>
    (await t.service.sessions!.open(conversationId)).append({ author: alice, files });
  const captionOf = async (url: string) =>
    (await t.service.storage.imageCaptions([contentHashOf(url)!]))[0];
  /** 另开一个只读连接读出请求记录 */
  const records = async () => {
    if (!existsSync(t.requestsPath)) return [];
    const reader = openRequestLog({
      path: t.requestsPath,
      fileStore: createMemoryFileStore(),
      readOnly: true,
    });
    try {
      return await reader.list();
    } finally {
      reader.close();
    }
  };
  return { ...t, server, captions, conversation, append, captionOf, records };
}

describe('照服务的接法', () => {
  it('写描述的请求：只有提示词和这张图，关思考、最多 1000 token；带附加请求头、不带会话请求头；模型调用和请求记录各一行，用途 caption，记在发图的会话下', async () => {
    const t = await setup();
    const conversationId = await t.conversation();
    const photo = png(1);
    const message = await t.append(conversationId, photo);
    const [url] = urlsOf(message);
    expect(await t.service.captioner!.wait([url!])).toBe('settled');

    const [reply, caption] = t.server.calls;
    expect(t.captions()).toEqual([caption]);
    expect(caption!.body).toEqual({
      model: 'model-a',
      max_tokens: 1000,
      thinking: { type: 'disabled' },
      messages: [
        { role: 'system', content: fixture('image-caption.md') },
        {
          role: 'user',
          content: [
            { type: 'image_url', image_url: { url: `data:image/png;base64,${base64(photo)}` } },
          ],
        },
      ],
      stream: true,
      stream_options: { include_usage: true },
    });
    expect(caption!.headers.get('x-demo-team')).toBe(team);
    expect(caption!.headers.get('x-session-id')).toBeNull();
    // 回复照旧带着会话请求头
    expect(reply!.headers.get('x-session-id')).not.toBeNull();
    expect(await t.captionOf(url!)).toMatchObject({
      kind: 'image',
      status: 'done',
      text: '一张测试图',
      model: 'model-a',
    });

    const store = await t.service.storage.openConversation(conversationId);
    expect((await store.calls()).map((call) => [call.purpose, call.outcome])).toEqual([
      ['reply', 'completed'],
      ['caption', 'completed'],
    ]);
    // 请求记录在请求结束以后另起写入
    let logged = await t.records();
    for (let i = 0; i < 100 && logged.length < 2; i++) {
      await sleep(20);
      logged = await t.records();
    }
    expect(
      logged.map(({ conversationId: id, purpose, replyId, step }) => ({
        id,
        purpose,
        replyId,
        step,
      })),
    ).toEqual([
      { id: conversationId, purpose: 'reply', replyId: expect.any(String), step: 1 },
      { id: conversationId, purpose: 'caption', replyId: undefined, step: undefined },
    ]);
    // 今天的汇总里描述图片的 token 单算一种用途
    const today = (await (await t.service.request('/api/today')).json()) as {
      tokensByPurpose: Record<string, { inputTokens: number }>;
    };
    expect(today.tokensByPurpose.caption).toEqual({
      inputTokens: 10,
      cacheReadTokens: 0,
      outputTokens: 2,
    });
  });

  it('模型服务端不认关思考的参数、回 400 时：去掉它再发一次，照常存下；模型调用一行，请求记录两条', async () => {
    const t = await setup({}, (call) =>
      'thinking' in call.body
        ? new Response(JSON.stringify({ error: { message: 'unknown field: thinking' } }), {
            status: 400,
            headers: { 'content-type': 'application/json' },
          })
        : answering(call),
    );
    const conversationId = await t.conversation();
    const message = await t.append(conversationId, png(5));
    const [url] = urlsOf(message);
    expect(await t.service.captioner!.wait([url!])).toBe('settled');

    const [first, second] = t.captions();
    expect(t.captions()).toHaveLength(2);
    expect(first!.body.thinking).toEqual({ type: 'disabled' });
    expect(second!.body).not.toHaveProperty('thinking');
    // 除了关思考的参数，两次请求体一样
    expect({ ...second!.body, thinking: { type: 'disabled' } }).toEqual(first!.body);
    expect(await t.captionOf(url!)).toMatchObject({ status: 'done', text: '一张测试图' });

    const store = await t.service.storage.openConversation(conversationId);
    expect(
      (await store.calls()).map((call) => [call.purpose, call.outcome, call.attempts]),
    ).toEqual([
      ['reply', 'completed', 1],
      ['caption', 'completed', 2],
    ]);
    let logged = await t.records();
    for (let i = 0; i < 100 && logged.length < 3; i++) {
      await sleep(20);
      logged = await t.records();
    }
    expect(logged.map(({ purpose }) => purpose)).toEqual(['reply', 'caption', 'caption']);
  });

  it('回复的请求：别人记下的图换成描述（整条消息是一段文字），格式说明里多两句；开关关着时照旧发原图', async () => {
    const t = await setup();
    const conversationId = await t.conversation();
    const photo = png(6);
    const [url] = urlsOf(await t.append(conversationId, photo));
    expect(await t.service.captioner!.wait([url!])).toBe('settled');
    const ref = `#${contentHashOf(url!)!.slice(0, 8)}`;
    /** 最近一次回复的请求里的 system 和带着这张图的那条用户消息 */
    const lastReply = () => {
      const messages = t.server.calls.filter((call) => !isCaption(call.body)).at(-1)!.body
        .messages as Array<{ role: string; content: unknown }>;
      const withImage = messages.find(
        (message) =>
          message.role === 'user' &&
          JSON.stringify(message.content).includes(
            typeof message.content === 'string' ? ref : 'image_url',
          ),
      );
      return { system: messages[0]!.content as string, withImage };
    };

    await t.send('二', conversationId);
    const on = lastReply();
    expect(on.system).toContain(fixture('image-caption-note.md'));
    expect(on.system).toContain(fixture('reply-caption-note.md'));
    expect(on.withImage?.content).toEqual(
      expect.stringMatching(
        new RegExp(`^<message [^>]*>\\n\\[图片 ${ref}：一张测试图\\]\\n</message>$`),
      ),
    );

    expect((await t.patch({ LUOLI_IMAGE_CAPTIONS: false })).status).toBe(200);
    await t.send('三', conversationId);
    const off = lastReply();
    expect(off.system).not.toContain(fixture('image-caption-note.md'));
    expect(off.withImage?.content).toEqual([
      { type: 'text', text: expect.stringMatching(/^<message [^>]*>$/) },
      { type: 'image_url', image_url: { url: `data:image/png;base64,${base64(photo)}` } },
      { type: 'text', text: '</message>' },
    ]);
  });
});

describe('开关 LUOLI_IMAGE_CAPTIONS', () => {
  it('默认开，在「回复」一组；关着时记下的图不写描述，拨开时补写当前段里缺的；不用重启', async () => {
    const t = await setup();
    const item = (await t.get()).items.find((one) => one.name === 'LUOLI_IMAGE_CAPTIONS');
    expect(item).toEqual({
      name: 'LUOLI_IMAGE_CAPTIONS',
      group: 'reply',
      kind: 'switch',
      source: 'default',
      required: false,
      value: true,
      default: true,
    } satisfies SettingItem);
    const conversationId = await t.conversation();

    expect((await t.patch({ LUOLI_IMAGE_CAPTIONS: false })).status).toBe(200);
    const file = t.fileContent();
    expect(file.ok && file.content?.LUOLI_IMAGE_CAPTIONS).toBe('off');
    const message = await t.append(conversationId, png(2));
    const [url] = urlsOf(message);
    await sleep(50);
    expect(t.captions()).toEqual([]);
    expect(await t.captionOf(url!)).toBeUndefined();

    expect((await t.patch({ LUOLI_IMAGE_CAPTIONS: null })).status).toBe(200);
    await waitUntil(() => t.captions().length === 1);
    await t.service.captioner!.wait([url!]);
    expect(await t.captionOf(url!)).toMatchObject({ status: 'done', text: '一张测试图' });
    expect(t.logs('captions.backfill').map((entry) => entry.fields)).toEqual([
      { reason: 'switch', conversations: 1, images: 1 },
    ]);
    // 开着时改别的项不补写
    expect((await t.patch({ LUOLI_MAX_STEPS: 20 })).status).toBe(200);
    await sleep(20);
    expect(t.logs('captions.backfill')).toHaveLength(1);
  });

  it('环境变量里设成 off 时不写', async () => {
    const t = await setup({ LUOLI_IMAGE_CAPTIONS: 'off' });
    const conversationId = await t.conversation();
    await t.append(conversationId, png(3));
    await t.service.backfillCaptions!();
    await sleep(50);
    expect(t.captions()).toEqual([]);
  });
});

describe('启动时补写', () => {
  it('各会话当前段里缺描述的图放进队列，记在各自的会话下；更早的段里的不补；补过以后重启不再写', async () => {
    const t = await setup();
    const storage = t.service.storage;
    const save = (file: NewFile) => t.service.fileStore.save(file);
    // 停机期间（或开关关着时）记下的消息：直接写进存储，不经会话，不放进队列
    const write = async (conversationId: string, url: string) => {
      const store = await storage.openConversation(conversationId);
      await store.add({
        id: `m-${url.slice(11, 19)}`,
        role: 'user',
        metadata: { author: alice, createdAt: new Date().toISOString() },
        parts: [{ type: 'file', mediaType: 'image/png', url }],
      });
      return store;
    };
    const first = await t.conversation();
    const second = await t.conversation();
    const older = await save(png(4));
    const store = await write(first, older);
    await store.addSegment({
      startSeq: (await store.last())!.seq + 1,
      startReason: 'idle',
      priorSummary: '摘要',
    });
    const current = await save(png(5));
    const other = await save(png(6));
    await write(first, current);
    await write(second, other);

    await t.service.backfillCaptions!();
    await waitUntil(() => t.captions().length === 2);
    await t.service.captioner!.wait([current, other]);
    expect(t.logs('captions.backfill').map((entry) => entry.fields)).toEqual([
      { reason: 'startup', conversations: 2, images: 2 },
    ]);
    expect((await t.captionOf(current))?.status).toBe('done');
    expect((await t.captionOf(other))?.status).toBe('done');
    expect(await t.captionOf(older)).toBeUndefined();
    const purposes = async (id: string) =>
      (await (await storage.openConversation(id)).calls()).map((call) => call.purpose);
    expect(await purposes(first)).toEqual(['reply', 'caption']);
    expect(await purposes(second)).toEqual(['reply', 'caption']);

    // 再补一次（重启以后）：都写好了，什么都不放
    await t.service.backfillCaptions!();
    await sleep(30);
    expect(t.captions()).toHaveLength(2);
    expect(t.logs('captions.backfill').at(-1)?.fields).toEqual({
      reason: 'startup',
      conversations: 2,
      images: 0,
    });
  });
});
