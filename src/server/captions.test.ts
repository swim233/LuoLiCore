import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { contentHashOf, type Message, type NewFile } from '../core/index.js';
import { fixturePrompts } from '../core/test-prompts.js';
import { closeAll } from '../net/test-server.js';
import { answer, httpEndpoint, modelService, sleep, waitUntil } from './settings/test-model.js';

// 图片的描述在核心服务里：照服务的接法建描述的队列，开关 LUOLI_IMAGE_CAPTIONS 运行中生效，启动时补写各会话
// 当前段里缺的。模型服务端是真的本地 HTTP 服务，看的是它收到的请求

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

/**
 * 装一套：真的本地 HTTP 服务当模型服务端（写描述的请求回答「一张测试图」，回复回答「好」），照服务的接法建描述的队列
 */
async function setup() {
  const server = await httpEndpoint((call) =>
    answer(call, isCaption(call.body) ? '一张测试图' : '好'),
  );
  const t = await modelService({
    env: { LUOLI_BASE_URL: server.baseURL },
    routes: {},
    endpoint: globalThis.fetch,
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
  return { ...t, server, captions, conversation, append, captionOf };
}

describe('照服务的接法', () => {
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
